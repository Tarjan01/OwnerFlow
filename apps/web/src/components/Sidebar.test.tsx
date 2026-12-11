import { render, screen, within } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import type { Agent, Project } from "../domain";
import { Sidebar } from "./Sidebar";

function makeAgent(
  kind: Agent["kind"],
  id: string,
  name: string,
  status: Agent["status"],
  parentOwnerId?: string,
): Agent {
  return {
    id,
    kind,
    name,
    prompt: "Agent prompt",
    status,
    origin: "fixture",
    conversationId: `conversation-${id}`,
    ...(kind === "worker"
      ? {
          presetId: "Implementation Worker",
          ...(parentOwnerId ? { parentOwnerId } : {}),
        }
      : {}),
  };
}

function projectWithAgents(agents: Agent[]): Project {
  return {
    id: "sidebar-agent-status",
    name: "Sidebar agent status",
    repoPath: "/workspace/sidebar-agent-status",
    origin: "fixture",
    badge: "Demo",
    selection: { kind: "empty" },
    memory: [],
    expandedFolderIds: [],
    conversations: [],
    agents,
    ownerRequests: [],
  };
}

function renderAgentList(agents: Agent[]) {
  render(
    <Sidebar
      project={projectWithAgents(agents)}
      onToggleFolder={() => undefined}
      onSelectDocument={() => undefined}
      onSelectConversation={() => undefined}
      onOpenAddOwner={() => undefined}
      onSelectArtifact={() => undefined}
    />,
  );

  return screen.getByLabelText("Agents");
}

describe("Sidebar agent working status", () => {
  test.each([
    {
      name: "Active Owner",
      accessibleName: "Active Owner Owner · Working",
      metadata: "Owner · Working",
      status: "Active",
      kind: "owner" as const,
    },
    {
      name: "Running Owner",
      accessibleName: "Running Owner Owner · Working",
      metadata: "Owner · Working",
      status: "Running",
      kind: "owner" as const,
    },
    {
      name: "Active Worker",
      accessibleName: "Active Worker · Implementation Worker · Working",
      metadata: "Implementation Worker · Working",
      status: "Active",
      kind: "worker" as const,
    },
    {
      name: "Running Worker",
      accessibleName: "Running Worker · Implementation Worker · Working",
      metadata: "Implementation Worker · Working",
      status: "Running",
      kind: "worker" as const,
    },
  ] as const)(
    "shows $kind $status as Working with shared treatment",
    (item) => {
      const ownerId = `owner-${item.name}`;
      const agent = makeAgent(
        item.kind,
        item.name,
        item.name,
        item.status,
        item.kind === "worker" ? ownerId : undefined,
      );
      const owner = makeAgent("owner", ownerId, ownerId, "Idle");
      const agents = renderAgentList(
        item.kind === "worker" ? [owner, agent] : [agent],
      );
      const row = within(agents).getByRole("button", {
        name: item.accessibleName,
      });

      expect(row.querySelector(".tree-row__meta")).toHaveTextContent(
        item.metadata,
      );
      expect(row.querySelector(".tree-row__meta--working")).toHaveTextContent(
        item.metadata,
      );
      expect(row.querySelector(".status-dot")).toHaveAttribute(
        "data-status",
        item.status,
      );
    },
  );

  test("preserves Worker idle and attention states without working styling", () => {
    const owner = makeAgent("owner", "owner-1", "Status Owner", "Idle");
    const needsOwner = makeAgent(
      "owner",
      "owner-needs-owner",
      "Needs Owner Owner",
      "Needs Owner",
    );
    const idleWorker = makeAgent(
      "worker",
      "worker-idle",
      "Idle Worker",
      "Idle",
      owner.id,
    );
    const attentionWorker = makeAgent(
      "worker",
      "worker-attention",
      "Attention Worker",
      "Action required",
      owner.id,
    );
    const errorWorker = makeAgent(
      "worker",
      "worker-error",
      "Error Worker",
      "Error",
      owner.id,
    );
    const agents = renderAgentList([
      owner,
      needsOwner,
      idleWorker,
      attentionWorker,
      errorWorker,
    ]);

    const needsOwnerRow = within(agents).getByRole("button", {
      name: "Needs Owner Owner Owner · Needs Owner",
    });
    expect(needsOwnerRow.querySelector(".tree-row__meta")).toHaveTextContent(
      "Owner · Needs Owner",
    );
    expect(needsOwnerRow.querySelector(".tree-row__meta--working")).toBeNull();

    const idleRow = within(agents).getByRole("button", {
      name: "Idle Worker · Implementation Worker · Idle",
    });
    expect(idleRow.querySelector(".tree-row__meta")).toHaveTextContent(
      "Implementation Worker · Idle",
    );
    expect(idleRow.querySelector(".tree-row__meta--working")).toBeNull();
    expect(idleRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Idle",
    );

    const attentionRow = within(agents).getByRole("button", {
      name: "Attention Worker · Implementation Worker · Action required",
    });
    expect(attentionRow.querySelector(".tree-row__meta")).toHaveTextContent(
      "Implementation Worker · Action required",
    );
    expect(attentionRow.querySelector(".tree-row__meta--working")).toBeNull();
    expect(attentionRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Needs Owner",
    );

    const errorRow = within(agents).getByRole("button", {
      name: "Error Worker · Implementation Worker · Error",
    });
    expect(errorRow.querySelector(".tree-row__meta")).toHaveTextContent(
      "Implementation Worker · Error",
    );
    expect(errorRow.querySelector(".tree-row__meta--working")).toBeNull();
    expect(errorRow.querySelector(".status-dot")).toHaveAttribute(
      "data-status",
      "Error",
    );
  });
});
