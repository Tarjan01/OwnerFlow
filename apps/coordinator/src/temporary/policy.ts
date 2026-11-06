import { isAbsolute, resolve } from "node:path";
import type {
  TemporarySessionEffectivePolicy,
  TemporarySessionPermissionProfile,
} from "@ownerflow/shared";

type TemporarySandboxPolicy = TemporarySessionEffectivePolicy["sandboxPolicy"];

export type ResolvedTemporarySessionPolicy = TemporarySessionEffectivePolicy;

const TEMPORARY_LOCAL_READ_UNSUPPORTED_MESSAGE =
  "The installed App Server cannot restrict local read access for temporary sessions; localRead must be enabled and uses the provider default read scope";

function permissionLabel(enabled: boolean): string {
  return enabled ? "on" : "off";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function isPathWithin(root: string, candidate: string): boolean {
  if (!isAbsolute(candidate)) {
    return false;
  }
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  return (
    resolvedCandidate === resolvedRoot ||
    resolvedCandidate.startsWith(resolvedRoot + "/")
  );
}

function createSummary(
  permissions: TemporarySessionPermissionProfile,
  sandboxPolicy: TemporarySandboxPolicy,
): string {
  return (
    "Network/web search: " +
    permissionLabel(permissions.network) +
    "; local read: provider default (restriction unavailable)" +
    "; local write: " +
    permissionLabel(permissions.localWrite) +
    "; sandbox: " +
    sandboxPolicy.type +
    "; writable roots: " +
    (sandboxPolicy.writableRoots?.join(", ") ??
      (sandboxPolicy.type === "workspaceWrite"
        ? "provider did not echo"
        : "none"))
  );
}

function assertLocalReadCapability(
  permissions: TemporarySessionPermissionProfile,
): void {
  if (!permissions.localRead) {
    throw new Error(TEMPORARY_LOCAL_READ_UNSUPPORTED_MESSAGE);
  }
}

function validateRuntimeWorkspace(
  response: Record<string, unknown>,
  scratchPath: string,
): void {
  const resolvedScratchPath = resolve(scratchPath);
  const cwd = response.cwd;
  if (cwd !== undefined) {
    if (typeof cwd !== "string" || resolve(cwd) !== resolvedScratchPath) {
      throw new Error(
        "App Server returned an unexpected temporary session working directory",
      );
    }
  }

  const thread = isRecord(response.thread) ? response.thread : undefined;
  const runtimeRootsValue =
    response.runtimeWorkspaceRoots ?? thread?.runtimeWorkspaceRoots;
  if (runtimeRootsValue === undefined || runtimeRootsValue === null) {
    return;
  }
  if (!Array.isArray(runtimeRootsValue) || runtimeRootsValue.length === 0) {
    throw new Error(
      "App Server returned malformed temporary runtime workspace roots",
    );
  }
  if (
    runtimeRootsValue.some(
      (root) => typeof root !== "string" || !isPathWithin(scratchPath, root),
    )
  ) {
    throw new Error(
      "App Server returned an unsafe temporary runtime workspace root",
    );
  }
}

export function resolveTemporarySessionPolicy(
  permissions: TemporarySessionPermissionProfile,
  scratchPath: string,
): ResolvedTemporarySessionPolicy {
  assertLocalReadCapability(permissions);
  const resolvedScratchPath = resolve(scratchPath);
  const sandbox = permissions.localWrite ? "workspace-write" : "read-only";
  const sandboxPolicy: TemporarySandboxPolicy = permissions.localWrite
    ? {
        type: "workspaceWrite",
        networkAccess: permissions.network,
        writableRoots: [resolvedScratchPath],
      }
    : {
        type: "readOnly",
        networkAccess: permissions.network,
      };

  return {
    sandbox,
    sandboxPolicy,
    summary: createSummary(permissions, sandboxPolicy),
  };
}

export function applyAcceptedTemporarySessionPolicy(
  requested: ResolvedTemporarySessionPolicy,
  permissions: TemporarySessionPermissionProfile,
  response: unknown,
  scratchPath: string,
): ResolvedTemporarySessionPolicy {
  assertLocalReadCapability(permissions);
  const record = isRecord(response) ? response : undefined;
  const accepted = isRecord(record?.sandbox) ? record.sandbox : undefined;
  if (!accepted) {
    throw new Error(
      "App Server did not return an accepted temporary sandbox policy",
    );
  }

  validateRuntimeWorkspace(record ?? {}, scratchPath);

  const type = accepted.type;
  // Legacy thread/start responses may echo the provider default instead of
  // the explicit policy that will be applied to each turn. Keep the request
  // as the authority and validate the explicit turn policy separately.
  const networkAccess = requested.sandboxPolicy.networkAccess;

  if (type === "readOnly") {
    if (requested.sandbox !== "read-only") {
      throw new Error("App Server rejected temporary write policy");
    }
    if (hasOwn(accepted, "writableRoots")) {
      if (
        !Array.isArray(accepted.writableRoots) ||
        accepted.writableRoots.length > 0
      ) {
        throw new Error(
          "App Server returned writable roots for a temporary read-only policy",
        );
      }
    }
    const sandboxPolicy: TemporarySandboxPolicy = {
      type: "readOnly",
      networkAccess,
    };
    return {
      sandbox: "read-only",
      sandboxPolicy,
      summary: createSummary(permissions, sandboxPolicy),
    };
  }

  if (type === "workspaceWrite") {
    if (requested.sandbox !== "workspace-write") {
      throw new Error("App Server granted temporary write access unexpectedly");
    }
    let roots: string[] | undefined;
    if (hasOwn(accepted, "writableRoots")) {
      if (!Array.isArray(accepted.writableRoots)) {
        throw new Error(
          "App Server returned malformed temporary writable roots",
        );
      }
      if (
        accepted.writableRoots.some(
          (root) =>
            typeof root !== "string" || !isPathWithin(scratchPath, root),
        )
      ) {
        throw new Error(
          "App Server returned an unsafe temporary writable root",
        );
      }
      roots =
        accepted.writableRoots.length > 0 ? accepted.writableRoots : undefined;
    }
    const sandboxPolicy: TemporarySandboxPolicy = {
      type: "workspaceWrite",
      networkAccess,
      ...(roots ? { writableRoots: roots } : {}),
    };
    return {
      sandbox: "workspace-write",
      sandboxPolicy,
      summary: createSummary(permissions, sandboxPolicy),
    };
  }

  throw new Error(
    "App Server returned an unsupported temporary sandbox policy",
  );
}
