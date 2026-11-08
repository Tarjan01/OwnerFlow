import type { Agent } from "@ownerflow/shared";
import { expect, test } from "vitest";
import { ownerTurnSandboxPolicy } from "./state";

test("adds only the Owner temporary document directory to its sandbox roots", () => {
  const owner = {
    id: "owner-a",
    kind: "owner",
    name: "Owner",
    prompt: "",
    status: "Idle",
    origin: "live",
    conversationId: "owner-a-conversation",
    worktreePath: "/repo/worktree",
  } as Agent;

  expect(
    ownerTurnSandboxPolicy(owner, "/data/temporary/owners/owner-a/owner"),
  ).toEqual({
    type: "workspaceWrite",
    writableRoots: ["/repo/worktree", "/data/temporary/owners/owner-a/owner"],
  });
});
