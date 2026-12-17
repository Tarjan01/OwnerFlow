import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  ApprovalRuleDecision,
  ApprovalRuleKind,
  ApprovalRulesSnapshot,
  CommandExecutionApprovalDecisionName,
  GlobalApprovalRule,
} from "@ownerflow/shared";
import { parseCommandSegments } from "@ownerflow/shared";
import { getOwnerFlowDataDir } from "../storage/persistence";

interface PersistedApprovalRulesV1 {
  version: 1;
  rules: GlobalApprovalRule[];
}

export interface ApprovalRuleMatch {
  rule: GlobalApprovalRule;
}

export interface ApprovalRuleEvaluation {
  match?: ApprovalRuleMatch;
  decision?: "accept" | "decline";
  error?: string;
}

export class ApprovalRulesValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalRulesValidationError";
  }
}

const shellToken = String.raw`(?:[^\s"'\x60$;&|<>]+|"(?:\\.|[^"\\\r\n$;&|<>])*"|'(?:\\.|[^'\\\r\n$;&|<>])*')+`;
const formatAssignmentToken = String.raw`--format=(?:"[^"\r\n]*"|'[^'\r\n]*')`;
const concatenatedQuotedToken = String.raw`(?:["'][^"'\r\n]*["']\S|(?:^|\s)(?!(?:${formatAssignmentToken})(?:\s|$))[^\s"'\x60$;&|<>]+[^\s"'\x60$;&|<>]*["'][^"'\r\n]*["'](?:\s|$))`;
const shellExpansionOutsideQuotes = String.raw`^(?:(?:'[^']*'|"[^"]*")|[^"'])*[{}*?\[\]^#~()]`;
const gitGlobalOptions = String.raw`(?:--no-pager|--no-optional-locks|--no-replace-objects|--no-lazy-fetch|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--bare|--work-tree(?:=${shellToken}|\s+${shellToken})|--git-dir(?:=${shellToken}|\s+${shellToken})|--namespace(?:=${shellToken}|\s+${shellToken})|--html-path|--man-path|--info-path|--super-prefix=${shellToken}|-C(?:\s+${shellToken}|${shellToken}))`;
const gitCommandPrefix = String.raw`^(?!.*[\r\n;&|<>$\x60\x5c])(?!.*${concatenatedQuotedToken})(?!${shellExpansionOutsideQuotes})git(?:\s+${gitGlobalOptions})*\s+`;
const potentiallyMutatingOptions = String.raw`(?:--ext\S*|--out\S*|--textc\S*|--filt\S*|--upload-(?:p|a)\S*|--exec\S*|--pager\S*|--paginate\S*|--op\S*)`;
const potentiallyMutatingArgument = String.raw`(?:(?:["']?${potentiallyMutatingOptions}(?:["']?(?:=|\s|$)))|["']?-[oO](?:\S|["']|\s|$)|["']?-[A-Za-z0-9]*O\S*(?:\s|$))`;

function safeReadOnlyArguments(): string {
  const token = String.raw`(?!(?:${potentiallyMutatingArgument}))${shellToken}`;
  return String.raw`(?:\s+${token})*`;
}

function commandRule(
  id: string,
  suffix: string,
  reason: string,
): GlobalApprovalRule {
  return {
    id,
    kind: "command",
    pattern:
      gitCommandPrefix + suffix + safeReadOnlyArguments() + String.raw`$`,
    decision: "accept",
    reason,
  };
}

function strictCommandRule(
  id: string,
  suffix: string,
  reason: string,
): GlobalApprovalRule {
  return {
    id,
    kind: "command",
    pattern: gitCommandPrefix + suffix + String.raw`$`,
    decision: "accept",
    reason,
  };
}

const branchQuery = String.raw`branch(?:\s+(?:-a|-r|-l|-v|-vv|--(?:all|remotes|list|verbose|no-abbrev|merged|no-merged|contains|no-contains|points-at|sort|format|show-current|column|ignore-case|omit-empty|color)(?:=\S+|\s+\S+)?))*`;
const tagQuery = String.raw`tag(?:\s+(?:-l|-n\d*|-v|--(?:list|column|sort|contains|no-contains|points-at|merged|no-merged|format|color|show-signature)(?:=\S+|\s+\S+)?))*`;
const remoteQuery = String.raw`remote(?:\s+(?:-v|--verbose)|\s+show(?:\s+-n)?\s+${shellToken}|\s+get-url(?:\s+--push)?\s+${shellToken}|\s+get-branches\s+${shellToken})?`;
const configScope = String.raw`(?:--global|--local|--system|--worktree|--file(?:=${shellToken}|\s+${shellToken}))`;
const configListQuery = String.raw`config(?:\s+(?:${configScope}|--list|-l|--show-origin|--show-scope|--name-only|--null|--type(?:=${shellToken})?))*`;
const configDisplayOption = String.raw`(?:--show-origin|--show-scope|--name-only|--null|--type(?:=${shellToken})?)`;
const configValueOption = String.raw`(?:${configScope}|--get(?:-all)?|${configDisplayOption})`;
const configKey = String.raw`(?:[A-Za-z][A-Za-z0-9-]*\.)+[A-Za-z][A-Za-z0-9-]*`;
const configKeyToken = String.raw`(?:${configKey}|"${configKey}"|'${configKey}')`;
const configNonOptionArgument = String.raw`(?:[^-\s"'\x60$;&|<>][^\s"'\x60$;&|<>]*|"(?!-)[^"\r\n]+"|'(?!-)[^'\r\n]+')`;
const configValueQuery = String.raw`config(?:\s+${configValueOption})*\s+(?:${configKeyToken}|--get-regexp(?:\s+(?:${configScope}|${configDisplayOption}))*\s+${configNonOptionArgument})`;
const reflogQuery = String.raw`reflog(?:\s+show)?(?:\s+(?:--all|--date(?:=\S+)?|--format(?:=\S+)?))*`;
const stashListQuery = String.raw`stash\s+list(?:\s+(?:--date(?:=\S+)?|--pretty(?:=\S+)?))*`;
const worktreeListQuery = String.raw`worktree\s+list(?:\s+(?:--porcelain|--verbose|-v))*`;
const submoduleStatusQuery = String.raw`submodule\s+status(?:\s+(?:--cached|--recursive))*`;

export const defaultApprovalRules: GlobalApprovalRule[] = [
  commandRule("git-status", "status", "Read-only git status query"),
  commandRule("git-log", "log", "Read-only git history query"),
  commandRule("git-diff", "diff", "Read-only git diff query"),
  commandRule("git-show", "show", "Read-only git object query"),
  strictCommandRule(
    "git-branch-query",
    branchQuery,
    "Read-only git branch query",
  ),
  strictCommandRule("git-tag-query", tagQuery, "Read-only git tag query"),
  strictCommandRule(
    "git-remote-query",
    remoteQuery,
    "Read-only git remote query",
  ),
  commandRule("git-ls-remote", "ls-remote", "Read-only remote ref query"),
  commandRule("git-rev-parse", "rev-parse", "Read-only git revision query"),
  commandRule("git-ls-files", "ls-files", "Read-only git index query"),
  commandRule("git-grep", "grep", "Read-only git content search"),
  commandRule("git-blame", "blame", "Read-only git blame query"),
  commandRule("git-cat-file", "cat-file", "Read-only git object inspection"),
  commandRule("git-for-each-ref", "for-each-ref", "Read-only git ref query"),
  commandRule("git-describe", "describe", "Read-only git description query"),
  commandRule("git-shortlog", "shortlog", "Read-only git history summary"),
  strictCommandRule(
    "git-reflog-query",
    reflogQuery,
    "Read-only git reflog query",
  ),
  strictCommandRule(
    "git-stash-list",
    stashListQuery,
    "Read-only git stash query",
  ),
  strictCommandRule(
    "git-worktree-list",
    worktreeListQuery,
    "Read-only git worktree query",
  ),
  strictCommandRule(
    "git-submodule-status",
    submoduleStatusQuery,
    "Read-only git submodule query",
  ),
  strictCommandRule(
    "git-config-list",
    configListQuery,
    "Read-only git config query",
  ),
  strictCommandRule(
    "git-config-value",
    configValueQuery,
    "Read-only git config query",
  ),
];

function approvalRulesPath(dataDir = getOwnerFlowDataDir()): string {
  return join(dataDir, "approval-rules.json");
}

function isRuleKind(value: unknown): value is ApprovalRuleKind {
  return value === "command" || value === "file-path";
}

function isDecision(value: unknown): value is ApprovalRuleDecision {
  return value === "accept" || value === "decline" || value === "manual";
}

const commandDecisionNames = new Set<CommandExecutionApprovalDecisionName>([
  "accept",
  "acceptForSession",
  "acceptWithExecpolicyAmendment",
  "applyNetworkPolicyAmendment",
  "decline",
  "cancel",
]);

export function validateApprovalRules(value: unknown): GlobalApprovalRule[] {
  if (!Array.isArray(value)) {
    throw new ApprovalRulesValidationError("Approval rules must be an array");
  }

  const ids = new Set<string>();
  return value.map((entry, index) => {
    if (typeof entry !== "object" || entry === null) {
      throw new ApprovalRulesValidationError(
        "Approval rule " + String(index + 1) + " must be an object",
      );
    }
    const rule = entry as Record<string, unknown>;
    const id = typeof rule.id === "string" ? rule.id.trim() : "";
    const kind = rule.kind;
    const pattern = typeof rule.pattern === "string" ? rule.pattern : "";
    const reason = typeof rule.reason === "string" ? rule.reason.trim() : "";
    if (!id || ids.has(id)) {
      throw new ApprovalRulesValidationError(
        "Approval rule IDs must be non-empty and unique",
      );
    }
    if (!isRuleKind(kind)) {
      throw new ApprovalRulesValidationError(
        "Approval rule " + id + " has an unsupported kind",
      );
    }
    if (!pattern) {
      throw new ApprovalRulesValidationError(
        "Approval rule " + id + " must have a pattern",
      );
    }
    if (!isDecision(rule.decision)) {
      throw new ApprovalRulesValidationError(
        "Approval rule " + id + " has an unsupported decision",
      );
    }
    if (!reason) {
      throw new ApprovalRulesValidationError(
        "Approval rule " + id + " must have a reason",
      );
    }
    try {
      new RegExp(pattern);
    } catch (error) {
      throw new ApprovalRulesValidationError(
        "Approval rule " +
          id +
          " has an invalid regular expression: " +
          (error instanceof Error ? error.message : String(error)),
      );
    }
    ids.add(id);
    return {
      id,
      kind,
      pattern,
      decision: rule.decision,
      reason,
    };
  });
}

export class ApprovalRulesCatalog {
  private mutationChain: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir = getOwnerFlowDataDir()) {}

  async snapshot(): Promise<ApprovalRulesSnapshot> {
    try {
      const rules = await this.readRules();
      return {
        status: rules.length > 0 ? "available" : "empty",
        rules,
      };
    } catch (error) {
      return {
        status: "error",
        rules: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async replace(rules: unknown): Promise<ApprovalRulesSnapshot> {
    const validated = validateApprovalRules(rules);
    const mutation = this.mutationChain.then(async () => {
      await this.writeRules(validated);
    });
    this.mutationChain = mutation.then(
      () => undefined,
      () => undefined,
    );
    await mutation;
    return {
      status: validated.length > 0 ? "available" : "empty",
      rules: validated,
    };
  }

  async evaluateCommand(
    command: string | undefined,
    availableDecisions:
      readonly CommandExecutionApprovalDecisionName[] | undefined,
    globalAcceptEnabled = false,
  ): Promise<ApprovalRuleEvaluation> {
    if (
      !command?.trim() ||
      !Array.isArray(availableDecisions) ||
      availableDecisions.length === 0 ||
      availableDecisions.some((decision) => !commandDecisionNames.has(decision))
    ) {
      return {};
    }
    const snapshot = await this.snapshot();
    if (snapshot.status === "error") {
      return { error: snapshot.error ?? "Approval rules are unavailable" };
    }
    const parsed = parseCommandSegments(command);
    const declineAndManualCandidates = [
      command,
      ...parsed.segments.map(({ text }) => text),
    ];
    const rules = snapshot.rules.filter((rule) => rule.kind === "command");
    const deny = rules.filter((rule) => rule.decision === "decline");
    const matchingDeny = deny.find((rule) =>
      declineAndManualCandidates.some((candidate) =>
        new RegExp(rule.pattern).test(candidate),
      ),
    );
    if (matchingDeny) {
      return availableDecisions.includes("decline")
        ? { match: { rule: matchingDeny } }
        : {};
    }
    const matchingManual = rules
      .filter((rule) => rule.decision === "manual")
      .find((rule) =>
        declineAndManualCandidates.some((candidate) =>
          new RegExp(rule.pattern).test(candidate),
        ),
      );
    if (matchingManual) {
      return {};
    }
    if (!parsed.reliable || parsed.segments.length === 0) {
      return {};
    }
    if (!availableDecisions.includes("accept")) {
      return {};
    }

    const matchingAccept = rules
      .filter((rule) => rule.decision === "accept")
      .find((rule) => new RegExp(rule.pattern).test(command));
    if (matchingAccept) {
      return { decision: "accept", match: { rule: matchingAccept } };
    }
    return globalAcceptEnabled ? { decision: "accept" } : {};
  }

  private async readRules(): Promise<GlobalApprovalRule[]> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(
        await readFile(approvalRulesPath(this.dataDir), "utf8"),
      ) as unknown;
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code?: string }).code === "ENOENT"
      ) {
        return defaultApprovalRules.map((rule) => ({ ...rule }));
      }
      throw error;
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      (parsed as { version?: unknown }).version !== 1
    ) {
      throw new ApprovalRulesValidationError(
        "Approval rules catalog must use version 1",
      );
    }
    return validateApprovalRules((parsed as { rules?: unknown }).rules);
  }

  private async writeRules(rules: GlobalApprovalRule[]): Promise<void> {
    const filePath = approvalRulesPath(this.dataDir);
    const temporaryPath = join(
      dirname(filePath),
      ".approval-rules-" + randomUUID() + ".json",
    );
    await mkdir(dirname(filePath), { recursive: true });
    const catalog: PersistedApprovalRulesV1 = { version: 1, rules };
    await writeFile(temporaryPath, JSON.stringify(catalog, null, 2), "utf8");
    await rename(temporaryPath, filePath);
  }
}
