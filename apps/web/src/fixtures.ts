import { getPresetById } from "./agentCatalog";
import type {
  Agent,
  Conversation,
  DeliveryStatus,
  MemoryDocument,
  MemoryFolder,
  MemoryNode,
  Message,
  OwnerRequest,
  Project,
} from "./domain";

function markdown(lines: string[]): string {
  return lines.join("\n");
}

function folder(
  id: string,
  name: string,
  children: MemoryNode[],
  defaultOpen = false,
): MemoryFolder {
  return { id, type: "folder", name, children, defaultOpen };
}

function document(
  id: string,
  name: string,
  title: string,
  markdownText: string,
): MemoryDocument {
  return {
    id,
    type: "document",
    name,
    title,
    markdown: markdownText,
    origin: "fixture",
  };
}

function message(
  id: string,
  authorKind: Message["authorKind"],
  authorLabel: string,
  body: string,
  kind: Message["kind"] = "message",
  deliveryStatus: DeliveryStatus = "sample",
): Message {
  return {
    id,
    authorKind,
    authorLabel,
    body,
    kind,
    createdAt: "Demo timeline",
    deliveryStatus,
  };
}

function conversation(data: Omit<Conversation, "origin">): Conversation {
  return { ...data, origin: "fixture" };
}

function agent(data: Omit<Agent, "origin">): Agent {
  return { ...data, origin: "fixture" };
}

function ownerRequest(data: OwnerRequest): OwnerRequest {
  return data;
}

function buildOwnerPresetAgent(
  presetId: string,
  overrides: Partial<
    Pick<
      Agent,
      "id" | "status" | "conversationId" | "parentOwnerId" | "name" | "prompt"
    >
  >,
): Agent {
  const preset = getPresetById("owner", presetId);

  if (!preset) {
    throw new Error("Missing owner preset: " + presetId);
  }

  return agent({
    id: overrides.id ?? presetId + "-owner",
    kind: "owner",
    name: overrides.name ?? preset.name,
    prompt: overrides.prompt ?? preset.prompt,
    presetId: preset.id,
    status: overrides.status ?? "Idle",
    conversationId: overrides.conversationId ?? presetId + "-conversation",
    parentOwnerId: overrides.parentOwnerId,
  });
}

function buildWorkerPresetAgent(
  presetId: string,
  ownerId: string,
  conversationId: string,
  status: Agent["status"],
): Agent {
  const preset = getPresetById("worker", presetId);

  if (!preset) {
    throw new Error("Missing worker preset: " + presetId);
  }

  return agent({
    id: presetId + "-agent",
    kind: "worker",
    name: preset.name,
    prompt: preset.prompt,
    presetId: preset.id,
    status,
    conversationId,
    parentOwnerId: ownerId,
  });
}

function acmeProject(): Project {
  const frontendOwner = buildOwnerPresetAgent("frontend-owner", {
    id: "agent-frontend-owner",
    conversationId: "conversation-frontend-owner",
    status: "Active",
  });
  const backendOwner = buildOwnerPresetAgent("backend-owner", {
    id: "agent-backend-owner",
    conversationId: "conversation-backend-owner",
    status: "Idle",
  });
  const reviewWorker = buildWorkerPresetAgent(
    "review-worker",
    frontendOwner.id,
    "conversation-review-worker",
    "Waiting for Owner",
  );
  const researchWorker = buildWorkerPresetAgent(
    "research-worker",
    frontendOwner.id,
    "conversation-research-worker",
    "Waiting for Owner",
  );
  const experimentWorker = buildWorkerPresetAgent(
    "experiment-worker",
    frontendOwner.id,
    "conversation-experiment-worker",
    "Waiting for Owner",
  );

  return {
    id: "project-acme-console",
    name: "Acme Console",
    repoPath: "/demo/repositories/acme-console",
    origin: "fixture",
    badge: "Demo",
    selection: { kind: "document", documentId: "doc-workspace-model" },
    memory: [
      folder(
        "folder-architecture",
        "architecture",
        [
          document(
            "doc-workspace-model",
            "workspace-model.md",
            "Workspace model",
            markdown([
              "# Workspace model",
              "",
              "One project maps to one future repository tab.",
              "",
              "- Project Memory stays read-only in this shell.",
              "- Group chat is limited to the user and Owners.",
              "- Workers keep their own direct conversations.",
            ]),
          ),
          document(
            "doc-api-contract",
            "api-contract.md",
            "API contract notes",
            markdown([
              "# API contract notes",
              "",
              "The future Coordinator will validate the repository path, create Owner worktrees,",
              "and attach Worker conversations. None of that exists in this fixture-backed shell.",
            ]),
          ),
        ],
        true,
      ),
      folder("folder-research", "research", [
        document(
          "doc-routing-notes",
          "routing.md",
          "Routing notes",
          markdown([
            "# Routing notes",
            "",
            "- Unmentioned decisions are future backend work.",
            "- The shell only proves navigation, sample-data markers, request queues, and interruption state.",
          ]),
        ),
      ]),
    ],
    expandedFolderIds: ["folder-architecture"],
    conversations: [
      conversation({
        id: "conversation-acme-group",
        kind: "group",
        title: "Owner + User",
        participantLabels: ["User", "Frontend Owner", "Backend Owner"],
        messages: [
          message(
            "message-group-1",
            "user",
            "User",
            "Keep the review focused on navigation clarity and obvious demo boundaries.",
          ),
          message(
            "message-group-2",
            "owner",
            "Frontend Owner",
            "I will keep Project Memory compact and make direct conversations easy to scan.",
          ),
          message(
            "message-group-3",
            "owner",
            "Backend Owner",
            "The shell must not imply that any repository path or Agent process is real.",
          ),
        ],
      }),
      conversation({
        id: "conversation-frontend-owner",
        kind: "owner",
        title: "Frontend Owner",
        agentId: frontendOwner.id,
        messages: [
          message(
            "message-frontend-1",
            "user",
            "User",
            "Show the navigation model without inventing backend behavior.",
          ),
          message(
            "message-frontend-2",
            "owner",
            "Frontend Owner",
            "Understood. I will keep everything in-memory and visibly marked as sample data.",
          ),
        ],
      }),
      conversation({
        id: "conversation-backend-owner",
        kind: "owner",
        title: "Backend Owner",
        agentId: backendOwner.id,
        messages: [
          message(
            "message-backend-1",
            "user",
            "User",
            "Only expose repository and Owner concepts that the future Coordinator will own.",
          ),
          message(
            "message-backend-2",
            "owner",
            "Backend Owner",
            "I will keep path entry as a preview-only form and avoid filesystem claims.",
          ),
        ],
      }),
      conversation({
        id: "conversation-review-worker",
        kind: "worker",
        title: "Review Worker",
        agentId: reviewWorker.id,
        messages: [
          message(
            "message-review-1",
            "user",
            "User",
            "Check the queue status wording before the next pass.",
          ),
          message(
            "message-review-2",
            "worker",
            "Review Worker",
            "I need the Owner to decide whether stale requests stay visible.",
          ),
        ],
      }),
      conversation({
        id: "conversation-research-worker",
        kind: "worker",
        title: "Research Worker",
        agentId: researchWorker.id,
        messages: [
          message(
            "message-research-1",
            "user",
            "User",
            "Check whether the back button remains visible on narrow screens.",
          ),
          message(
            "message-research-2",
            "worker",
            "Research Worker",
            "I am waiting for the Owner to confirm the mobile threshold.",
          ),
        ],
      }),
      conversation({
        id: "conversation-experiment-worker",
        kind: "worker",
        title: "Experiment Worker",
        agentId: experimentWorker.id,
        messages: [
          message(
            "message-experiment-1",
            "user",
            "User",
            "Validate the fixture delivery labels one more time.",
          ),
          message(
            "message-experiment-2",
            "worker",
            "Experiment Worker",
            "I am waiting for the Owner to verify the preview state wording.",
          ),
        ],
      }),
    ],
    agents: [
      frontendOwner,
      backendOwner,
      reviewWorker,
      researchWorker,
      experimentWorker,
    ],
    ownerRequests: [
      ownerRequest({
        id: "request-review-worker",
        ownerId: frontendOwner.id,
        workerId: reviewWorker.id,
        summary: "Queue wording check",
        question: "Should stale requests remain visible in the queue?",
        status: "processing",
        origin: "fixture",
      }),
      ownerRequest({
        id: "request-research-worker",
        ownerId: frontendOwner.id,
        workerId: researchWorker.id,
        summary: "Responsive threshold check",
        question: "Should the back button stay visible at 900px?",
        status: "queued",
        origin: "fixture",
      }),
      ownerRequest({
        id: "request-experiment-worker",
        ownerId: frontendOwner.id,
        workerId: experimentWorker.id,
        summary: "Delivery label check",
        question: "Should preview messages stay local-only?",
        status: "queued",
        origin: "fixture",
      }),
    ],
  };
}

function beaconProject(): Project {
  const mobileOwner = agent({
    id: "agent-mobile-owner",
    kind: "owner",
    name: "Mobile Owner",
    prompt:
      "Keep the content screen readable on narrow viewports and focus on small release-facing checks.",
    status: "Idle",
    conversationId: "conversation-mobile-owner",
  });

  return {
    id: "project-beacon-mobile",
    name: "Beacon Mobile",
    repoPath: "/demo/repositories/beacon-mobile",
    origin: "fixture",
    badge: "Demo",
    selection: {
      kind: "conversation",
      conversationId: "conversation-beacon-group",
    },
    memory: [
      folder(
        "folder-notes",
        "notes",
        [
          document(
            "doc-handoff",
            "handoff.md",
            "Release handoff",
            markdown([
              "# Release handoff",
              "",
              "The second seeded project exists to verify tab-scoped selection state.",
              "",
              "- Keep the tab open.",
              "- Switch back to confirm the original selection is preserved.",
            ]),
          ),
        ],
        true,
      ),
    ],
    expandedFolderIds: ["folder-notes"],
    conversations: [
      conversation({
        id: "conversation-beacon-group",
        kind: "group",
        title: "Owner + User",
        participantLabels: ["User", "Mobile Owner"],
        messages: [
          message(
            "message-beacon-group-1",
            "user",
            "User",
            "This project only needs enough data to confirm tab state preservation.",
          ),
          message(
            "message-beacon-group-2",
            "owner",
            "Mobile Owner",
            "The shell can stay sparse as long as the selection model is clear.",
          ),
        ],
      }),
      conversation({
        id: "conversation-mobile-owner",
        kind: "owner",
        title: "Mobile Owner",
        agentId: mobileOwner.id,
        messages: [
          message(
            "message-mobile-owner-1",
            "user",
            "User",
            "Keep the content screen readable on narrow viewports.",
          ),
        ],
      }),
    ],
    agents: [mobileOwner],
    ownerRequests: [],
  };
}

export function createSeedProjects(): Project[] {
  return [acmeProject(), beaconProject()];
}
