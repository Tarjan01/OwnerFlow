import { getString, sameJsonValue, type JsonRecord } from "./json";

import { randomUUID } from "node:crypto";

import {
  type CompactOwnerRequest,
  type CreateOwnerRequest,
  type WorkerWorkspaceAccess,
  type DeleteOwnerRequest,
  type CreateTemporarySessionRequest,
  type UpdateOwnerModelRequest,
  type UserDispatchMode,
  type UserMessageInputKind,
  type MessageImageAttachmentReference,
} from "@ownerflow/shared";

export function nowIso(now: () => Date): string {
  return now().toISOString();
}

export function shortId(): string {
  return randomUUID().replace(/-/g, "").slice(0, 8);
}

export function appServerErrorActivityId(
  method: string,
  params: JsonRecord,
): string {
  const scope = [getString(params.threadId), getString(params.turnId)].filter(
    (value): value is string => Boolean(value),
  );
  const eventIdentity = [
    getString(params.itemId),
    getString(params.eventId),
    getString(params.errorId),
    getString(params.id),
  ].filter((value): value is string => Boolean(value));
  return eventIdentity.length > 0
    ? "app-server-" + method + "-" + [...scope, ...eventIdentity].join("-")
    : method + "-" + shortId();
}

export function sameCreateOwnerRequest(
  left: CreateOwnerRequest,
  right: CreateOwnerRequest,
): boolean {
  return (
    left.clientCreateOwnerId === right.clientCreateOwnerId &&
    left.model === right.model &&
    left.effort === right.effort &&
    left.modelAutoCompactTokenLimit === right.modelAutoCompactTokenLimit &&
    left.presetId === right.presetId &&
    left.name === right.name &&
    left.prompt === right.prompt &&
    left.worktree.kind === right.worktree.kind &&
    (left.worktree.kind === "new" ||
      left.worktree.kind === "source" ||
      (left.worktree.kind === "retained" &&
        right.worktree.kind === "retained" &&
        left.worktree.worktreePath === right.worktree.worktreePath))
  );
}

export function sameCreateWorkerRequest(
  left: EffectiveWorkerCreateRequest,
  right: EffectiveWorkerCreateRequest,
): boolean {
  return (
    left.clientCreateWorkerId === right.clientCreateWorkerId &&
    left.task === right.task &&
    left.message === right.message &&
    left.preset === right.preset &&
    left.custom === right.custom &&
    left.name === right.name &&
    left.model === right.model &&
    left.effort === right.effort &&
    left.systemPrompt === right.systemPrompt &&
    left.workspaceAccess === right.workspaceAccess &&
    left.modelContextWindow === right.modelContextWindow &&
    left.modelAutoCompactTokenLimit === right.modelAutoCompactTokenLimit
  );
}

export interface EffectiveWorkerCreateRequest {
  clientCreateWorkerId: string;
  task: string;
  message: string;
  preset?: string;
  custom?: string;
  name: string;
  model: string;
  effort: string;
  systemPrompt: string;
  workspaceAccess: WorkerWorkspaceAccess;
  modelContextWindow?: number;
  modelAutoCompactTokenLimit?: number;
}

export function sameUpdateOwnerModelRequest(
  left: UpdateOwnerModelRequest,
  right: UpdateOwnerModelRequest,
): boolean {
  return (
    left.clientSetOwnerModelId === right.clientSetOwnerModelId &&
    left.model === right.model &&
    left.effort === right.effort
  );
}

export function sameDeleteOwnerRequest(
  left: DeleteOwnerRequest,
  right: DeleteOwnerRequest,
): boolean {
  return (
    left.clientDeleteOwnerId === right.clientDeleteOwnerId &&
    left.worktreeMode === right.worktreeMode &&
    Boolean(left.confirmRemoval) === Boolean(right.confirmRemoval) &&
    Boolean(left.confirmDiscardChanges) === Boolean(right.confirmDiscardChanges)
  );
}

export function sameCompactionRequest(
  left: CompactOwnerRequest,
  right: CompactOwnerRequest,
): boolean {
  return left.clientCompactionId === right.clientCompactionId;
}

export function sameSendIdentity(
  left: {
    ownerId: string;
    body: string;
    clientUserMessageId: string;
    dispatchMode?: UserDispatchMode;
    inputKind?: UserMessageInputKind;
    inlineImages?: MessageImageAttachmentReference[];
  },
  right: {
    ownerId: string;
    body: string;
    clientUserMessageId: string;
    dispatchMode?: UserDispatchMode;
    inputKind?: UserMessageInputKind;
    inlineImages?: MessageImageAttachmentReference[];
  },
): boolean {
  return (
    left.ownerId === right.ownerId &&
    left.body === right.body &&
    left.clientUserMessageId === right.clientUserMessageId &&
    (left.dispatchMode ?? "queue") === (right.dispatchMode ?? "queue") &&
    left.inputKind === right.inputKind &&
    JSON.stringify(left.inlineImages ?? []) ===
      JSON.stringify(right.inlineImages ?? [])
  );
}

export function sameTemporarySessionRequest(
  left: CreateTemporarySessionRequest,
  right: CreateTemporarySessionRequest,
): boolean {
  return (
    left.clientCreateTemporarySessionId ===
      right.clientCreateTemporarySessionId &&
    left.title === right.title &&
    left.presetKind === right.presetKind &&
    left.presetId === right.presetId &&
    left.model === right.model &&
    left.effort === right.effort &&
    sameJsonValue(left.permissions, right.permissions)
  );
}

export function sameTemporarySendIdentity(
  left: {
    sessionId: string;
    body: string;
    clientUserMessageId: string;
    dispatchMode?: UserDispatchMode;
    inputKind?: UserMessageInputKind;
    inlineImages?: MessageImageAttachmentReference[];
  },
  right: {
    sessionId: string;
    body: string;
    clientUserMessageId: string;
    dispatchMode?: UserDispatchMode;
    inputKind?: UserMessageInputKind;
    inlineImages?: MessageImageAttachmentReference[];
  },
): boolean {
  return (
    left.sessionId === right.sessionId &&
    left.body === right.body &&
    left.clientUserMessageId === right.clientUserMessageId &&
    (left.dispatchMode ?? "queue") === (right.dispatchMode ?? "queue") &&
    left.inputKind === right.inputKind &&
    JSON.stringify(left.inlineImages ?? []) ===
      JSON.stringify(right.inlineImages ?? [])
  );
}
