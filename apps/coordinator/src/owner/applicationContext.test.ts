import type { Agent, Project, Worker, WorkerPreset } from "@ownerflow/shared";
import { expect, test } from "vitest";
import {
  buildOwnerApplicationContext,
  MAX_OWNER_APPLICATION_CONTEXT_CHARACTERS,
} from "./applicationContext";

const owner: Agent = {
  id: "owner-a",
  kind: "owner",
  name: "Backend Owner",
  prompt: "Private Owner prompt",
  status: "Active",
  origin: "live",
  conversationId: "owner-a-conversation",
};

function worker(overrides: Partial<Worker> = {}): Worker {
  return {
    id: "worker-a",
    ownerId: owner.id,
    clientCreateWorkerId: "create-a",
    name: "Research Worker",
    task: "Find evidence",
    prompt: "Private Worker prompt",
    presetId: "research-worker",
    model: "model-a",
    threadId: "thread-worker-a",
    workspaceAccess: "read-only",
    status: "Running",
    createdAt: "2026-10-24T10:00:00.000Z",
    ...overrides,
  };
}

function preset(overrides: Partial<WorkerPreset> = {}): WorkerPreset {
  return {
    recordId: "preset-a",
    name: "Research Worker",
    model: "inherit-owner",
    effort: "inherit-owner",
    prompt: "Private preset prompt",
    ownerDescription: "Researches a scoped question and reports evidence.",
    workspaceAccess: "read-only",
    origin: "seed",
    seedId: "research-worker",
    createdAt: "2026-10-24T10:00:00.000Z",
    updatedAt: "2026-10-24T10:00:00.000Z",
    ...overrides,
  };
}

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: "project-a",
    name: "OwnerFlow",
    repoPath: "/work/ownerflow",
    origin: "live",
    badge: "Live",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents: [owner],
    workers: [worker()],
    ownerRequests: [],
    ...overrides,
  };
}

test("builds compact delegation context without leaking full prompts or other Owners' Workers", () => {
  const value = buildOwnerApplicationContext({
    project: project({
      workers: [
        worker(),
        worker({
          id: "worker-other",
          ownerId: "owner-other",
          name: "Other Owner Worker",
          task: "Other Owner task",
        }),
      ],
    }),
    ownerId: owner.id,
    workerPresets: [preset()],
  });

  expect(value).toContain("Project: OwnerFlow");
  expect(value).toContain("Owner: Backend Owner [Active]");
  expect(value).toContain(
    "Research Worker: Researches a scoped question and reports evidence.",
  );
  expect(value).toContain(
    "Research Worker [Running] (Research Worker): Find evidence",
  );
  expect(value).not.toContain("Other Owner Worker");
  expect(value).not.toContain("Private Owner prompt");
  expect(value).not.toContain("Private Worker prompt");
  expect(value).not.toContain("Private preset prompt");
});

test("clips Worker tasks by Unicode code point and limits preset and Memory metadata counts", () => {
  const memory = Array.from({ length: 25 }, (_, index) => ({
    id: `memory-${index}`,
    type: "document" as const,
    name: `memory-${index}.md`,
    title: `Memory ${index}`,
    path: `FlowMemory/${index}.md`,
    markdown: "Private full Memory",
    loadState: "loaded" as const,
    origin: "live" as const,
  }));
  const presets = Array.from({ length: 33 }, (_, index) =>
    preset({
      recordId: `preset-${index}`,
      name: `Preset ${String(index).padStart(2, "0")}`,
      seedId: `preset-${index}`,
      ownerDescription: `Description ${index}`,
    }),
  );
  const value = buildOwnerApplicationContext({
    project: project({
      workers: [worker({ task: "😀".repeat(241) })],
      memory,
    }),
    ownerId: owner.id,
    workerPresets: presets,
  });
  const taskLine = value
    .split("\n")
    .find((line) => line.startsWith("- Research Worker [Running]"));
  const taskText = taskLine?.slice(taskLine.indexOf(": ") + 2);

  expect(taskText).toBeDefined();
  expect(Array.from(taskText ?? "")).toHaveLength(240);
  expect(taskText?.endsWith("…")).toBe(true);
  expect(value).toContain("Preset 31: Description 31");
  expect(value).not.toContain("Preset 32: Description 32");
  expect(value).toContain("FlowMemory/23.md");
  expect(value).not.toContain("FlowMemory/24.md");
  expect(value).not.toContain("Private full Memory");
  expect(value).toContain("loadState=loaded | availability=loaded");
});

test("truncates oversized application context deterministically to 12,000 Unicode characters", () => {
  const presets = Array.from({ length: 32 }, (_, index) =>
    preset({
      recordId: `preset-${index}`,
      name: `Preset ${String(index).padStart(2, "0")}`,
      ownerDescription: "😀".repeat(600),
    }),
  );
  const input = {
    project: project({
      workers: Array.from({ length: 32 }, (_, index) =>
        worker({
          id: `worker-${index}`,
          name: `Worker ${String(index).padStart(2, "0")}`,
          task: "😀".repeat(241),
        }),
      ),
    }),
    ownerId: owner.id,
    workerPresets: presets,
  };
  const first = buildOwnerApplicationContext(input);
  const second = buildOwnerApplicationContext(input);

  expect(Array.from(first)).toHaveLength(
    MAX_OWNER_APPLICATION_CONTEXT_CHARACTERS,
  );
  expect(first.endsWith("[context truncated]")).toBe(true);
  expect(first).toContain("Preset 31: ");
  expect(second).toBe(first);
});
