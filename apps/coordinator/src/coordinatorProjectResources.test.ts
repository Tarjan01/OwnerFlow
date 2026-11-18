import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { BrowserState, Project } from "@ownerflow/shared";
import { afterEach, expect, test } from "vitest";
import {
  Coordinator,
  ProjectResourceProjectNotFoundError,
} from "./coordinator";

let root: string | undefined;

afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true });
    root = undefined;
  }
});

function installProject(coordinator: Coordinator, project: Project): void {
  const runtime = coordinator as unknown as { state: BrowserState };
  runtime.state = {
    revision: 1,
    runtime: { status: "ready", message: "Ready" },
    projects: [project],
    activeProjectId: project.id,
    temporarySessions: [],
  };
}

test("resolves resource reads from the live project's repoPath only", async () => {
  root = await mkdtemp(join(tmpdir(), "ownerflow-coordinator-resources-"));
  await writeFile(join(root, "README.md"), "# Source\n");
  const coordinator = new Coordinator();
  const project: Project = {
    id: "project-source",
    name: "Source",
    repoPath: root,
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [],
    ownerRequests: [],
  };
  installProject(coordinator, project);

  await expect(
    coordinator.listProjectResources("project-source", ""),
  ).resolves.toMatchObject({
    path: "",
    entries: [{ name: "README.md", path: "README.md" }],
  });
  const content = await coordinator.readProjectResource("project-source", {
    path: "README.md",
  });
  expect(content.kind).toBe("content");
  if (content.kind === "content") {
    expect(content.bytes.toString("utf8")).toBe("# Source\n");
  }

  await expect(
    coordinator.listProjectResources("missing-project", ""),
  ).rejects.toBeInstanceOf(ProjectResourceProjectNotFoundError);
  installProject(coordinator, { ...project, open: false });
  await expect(
    coordinator.listProjectResources("project-source", ""),
  ).rejects.toBeInstanceOf(ProjectResourceProjectNotFoundError);
  installProject(coordinator, { ...project, origin: "fixture", badge: "Demo" });
  await expect(
    coordinator.listProjectResources("project-source", ""),
  ).rejects.toBeInstanceOf(ProjectResourceProjectNotFoundError);
});
