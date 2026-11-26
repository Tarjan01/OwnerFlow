import { execFileSync } from "node:child_process";
import { request as requestHttp } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type {
  Agent,
  BrowserState,
  PersistedProjectV1,
  PersistedStateV1,
  Project,
} from "@ownerflow/shared";
import { afterEach, expect, test } from "vitest";
import type { AppServerTransport } from "./coordinator";
import { createCoordinatorServer } from "./server";

class GitWorkflowTransport implements AppServerTransport {
  async initialize(): Promise<unknown> {
    return {};
  }
  async request<T = unknown>(method: string): Promise<T> {
    if (method === "account/read") {
      return { account: { type: "apiKey" }, requiresOpenaiAuth: true } as T;
    }
    if (method === "model/list") return { data: [] } as T;
    if (method === "thread/delete") return {} as T;
    throw new Error("Unexpected app-server request: " + method);
  }
  async notify(): Promise<void> {}
  async respond(): Promise<void> {}
  async reject(): Promise<void> {}
  stop(): void {}
}

let server: Awaited<ReturnType<typeof createCoordinatorServer>> | undefined;
let tempRoot: string;
let repoRoot: string;
let ownerWorktreePath: string;

function git(args: string[], cwd = repoRoot): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function requestJson(
  url: string,
  method: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? "" : JSON.stringify(body);
    const request = requestHttp(url, {
      method,
      headers:
        body === undefined
          ? undefined
          : {
              "content-type": "application/json",
              "content-length": Buffer.byteLength(payload),
            },
    });
    request.on("error", reject);
    request.on("response", (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () =>
        resolve({
          status: response.statusCode ?? 0,
          body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
        }),
      );
    });
    request.end(payload);
  });
}

function installProject(
  runtime: Awaited<ReturnType<typeof createCoordinatorServer>>["runtime"],
  project: Project,
  persistedProject: PersistedProjectV1,
): void {
  const state = runtime as unknown as {
    state: BrowserState;
    persistedState: PersistedStateV1;
  };
  state.state = {
    revision: 1,
    runtime: { status: "ready", message: "Ready" },
    projects: [project],
    activeProjectId: project.id,
    temporarySessions: [],
  };
  state.persistedState = { version: 1, projects: [persistedProject] };
}

afterEach(async () => {
  await server?.close();
  server = undefined;
  await rm(tempRoot, { recursive: true, force: true });
});

test("project Git routes list local branches, persist selection, preview, and merge reviewed HEADs", async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "ownerflow-git-workflow-http-"));
  repoRoot = join(tempRoot, "repo");
  ownerWorktreePath = join(tempRoot, "owner");
  await mkdir(repoRoot);
  git(["init", "-b", "main"]);
  git(["config", "user.name", "OwnerFlow Test"]);
  git(["config", "user.email", "ownerflow-test@example.invalid"]);
  await writeFile(join(repoRoot, "base.txt"), "base\n");
  git(["add", "base.txt"]);
  git(["commit", "-m", "base"]);
  git(["branch", "alternate"]);
  git(["worktree", "add", "-b", "owner/test", ownerWorktreePath, "HEAD"]);
  const gitCommonDir = join(repoRoot, git(["rev-parse", "--git-common-dir"]));

  server = await createCoordinatorServer({
    host: "127.0.0.1",
    port: 0,
    createAppServer: () => new GitWorkflowTransport(),
    persistedStateReader: async () => ({ version: 1, projects: [] }),
    persistedStateWriter: async () => undefined,
  });
  await server.runtime.start();

  const owner: Agent = {
    id: "owner-http",
    kind: "owner",
    name: "HTTP Owner",
    prompt: "prompt",
    status: "Idle",
    origin: "live",
    conversationId: "owner-http-conversation",
    threadId: "thread-http",
    branch: "owner/test",
    worktreePath: ownerWorktreePath,
  };
  const project: Project = {
    id: "project-git-http",
    name: "Git HTTP",
    repoPath: repoRoot,
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [owner],
    ownerRequests: [],
    gitCommonDir,
    defaultBranch: "main",
  };
  const persistedProject: PersistedProjectV1 = {
    id: project.id,
    name: project.name,
    repoRoot,
    gitCommonDir,
    importedAt: "2026-11-23T00:00:00.000Z",
    trust: "trusted",
    owners: [
      {
        id: owner.id,
        clientCreateOwnerId: "create-owner-http",
        name: owner.name,
        prompt: owner.prompt,
        branch: owner.branch!,
        worktreePath: owner.worktreePath!,
        threadId: owner.threadId!,
      },
    ],
    defaultBranch: "main",
  };
  installProject(server.runtime, project, persistedProject);

  const deletionStatus = await requestJson(
    server.url + "/api/owners/" + owner.id + "/delete-status",
    "GET",
  );
  expect(deletionStatus).toMatchObject({
    status: 200,
    body: {
      ownerId: owner.id,
      worktreeStatus: { availability: "available", clean: true },
    },
  });

  const branches = await requestJson(
    server.url + "/api/projects/" + project.id + "/git/branches",
    "GET",
  );
  expect(branches).toMatchObject({
    status: 200,
    body: {
      branches: ["alternate", "main", "owner/test"],
      defaultBranch: "main",
    },
  });

  const selected = await requestJson(
    server.url + "/api/projects/" + project.id + "/git/default-branch",
    "PUT",
    { defaultBranch: "alternate" },
  );
  expect(selected).toMatchObject({
    status: 200,
    body: { defaultBranch: "alternate" },
  });
  expect(git(["branch", "--show-current"])).toBe("alternate");

  await writeFile(join(ownerWorktreePath, "owner.txt"), "reviewed change\n");
  git(["add", "owner.txt"], ownerWorktreePath);
  git(["commit", "-m", "owner change"], ownerWorktreePath);
  const previewResponse = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/diff",
    "GET",
  );
  expect(previewResponse.status).toBe(200);
  expect(previewResponse.body).toMatchObject({
    targetBranch: "alternate",
    sourceClean: true,
    ownerClean: true,
    targetInOwnerHistory: true,
    mergeReady: true,
  });
  expect(typeof previewResponse.body.reviewId).toBe("string");
  expect(previewResponse.body.diff).toContain("reviewed change");
  expect(previewResponse.body.diff).toContain("=== Committed: target ");
  expect(previewResponse.body.diff).not.toContain("=== Staged:");

  await writeFile(join(repoRoot, "source-dirty.txt"), "source dirty\n");
  await writeFile(join(ownerWorktreePath, "owner-dirty.txt"), "owner dirty\n");
  const dirtyPreview = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/diff",
    "GET",
  );
  expect(dirtyPreview.status).toBe(200);
  expect(dirtyPreview.body).toMatchObject({
    sourceClean: false,
    ownerClean: false,
    mergeReady: false,
  });
  expect(dirtyPreview.body.diff).toContain("=== Staged:");
  expect(dirtyPreview.body).not.toHaveProperty("reviewId");
  const dirtyOidPayload = {
    targetBranch: previewResponse.body.targetBranch,
    reviewedTargetHead: previewResponse.body.targetHead,
    reviewedOwnerHead: previewResponse.body.ownerHead,
  };
  const missingReview = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/merge",
    "POST",
    dirtyOidPayload,
  );
  expect(missingReview.status).not.toBe(200);
  const supersededPayload = {
    ...dirtyOidPayload,
    reviewId: previewResponse.body.reviewId,
  };
  const supersededWhileDirty = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/merge",
    "POST",
    supersededPayload,
  );
  expect(supersededWhileDirty.status).not.toBe(200);
  await rm(join(repoRoot, "source-dirty.txt"));
  await rm(join(ownerWorktreePath, "owner-dirty.txt"));
  const supersededAfterCleanup = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/merge",
    "POST",
    supersededPayload,
  );
  expect(supersededAfterCleanup.status).not.toBe(200);
  const freshPreview = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/diff",
    "GET",
  );
  expect(freshPreview.body.reviewId).not.toBe(previewResponse.body.reviewId);

  const mergeResponse = await requestJson(
    server.url +
      "/api/projects/" +
      project.id +
      "/git/owners/" +
      owner.id +
      "/merge",
    "POST",
    {
      reviewId: freshPreview.body.reviewId,
      targetBranch: freshPreview.body.targetBranch,
      reviewedTargetHead: freshPreview.body.targetHead,
      reviewedOwnerHead: freshPreview.body.ownerHead,
    },
  );
  expect(mergeResponse).toMatchObject({
    status: 200,
    body: { targetBranch: "alternate", merged: true },
  });
  expect(git(["rev-parse", "alternate"])).toBe(freshPreview.body.ownerHead);

  await rm(ownerWorktreePath, { recursive: true, force: true });
  const missingStatus = await requestJson(
    server.url + "/api/owners/" + owner.id + "/delete-status",
    "GET",
  );
  expect(missingStatus).toMatchObject({
    status: 200,
    body: {
      ownerId: owner.id,
      worktreeStatus: {
        availability: "missing",
        clean: null,
      },
    },
  });

  const deleteMissingWorktree = await requestJson(
    server.url + "/api/owners/" + owner.id + "/delete",
    "POST",
    {
      clientDeleteOwnerId: "delete-owner-missing-worktree",
      worktreeMode: "remove",
      confirmRemoval: true,
    },
  );
  expect(deleteMissingWorktree).toMatchObject({
    status: 200,
    body: { accepted: true, worktreeRemoved: true },
  });
}, 10_000);
