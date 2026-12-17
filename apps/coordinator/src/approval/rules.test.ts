import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  ApprovalRulesCatalog,
  ApprovalRulesValidationError,
  defaultApprovalRules,
} from "./rules";

let dataDir = "";
let previousDataDir: string | undefined;

beforeEach(async () => {
  dataDir = await mkdtemp(join("/tmp", "ownerflow-approval-rules-"));
  previousDataDir = process.env.OWNERFLOW_DATA_DIR;
  process.env.OWNERFLOW_DATA_DIR = dataDir;
});

afterEach(async () => {
  if (previousDataDir === undefined) {
    delete process.env.OWNERFLOW_DATA_DIR;
  } else {
    process.env.OWNERFLOW_DATA_DIR = previousDataDir;
  }
  await rm(dataDir, { recursive: true, force: true });
});

describe("ApprovalRulesCatalog", () => {
  test("provides the conservative read-only git catalog when no file exists", async () => {
    const catalog = new ApprovalRulesCatalog();
    const snapshot = await catalog.snapshot();

    expect(snapshot.status).toBe("available");
    expect(snapshot.rules).toEqual(defaultApprovalRules);
    await expect(
      catalog.evaluateCommand(
        "git -C /tmp/repo status --short",
        ["accept"],
        true,
      ),
    ).resolves.toMatchObject({ match: { rule: { id: "git-status" } } });
  });

  test("supports global git options and rejects mutating commands or shell syntax", async () => {
    const catalog = new ApprovalRulesCatalog();

    await expect(
      catalog.evaluateCommand(
        "git --no-pager -C /tmp/repo log --oneline",
        ["accept"],
        true,
      ),
    ).resolves.toMatchObject({ match: { rule: { id: "git-log" } } });
    await expect(
      catalog.evaluateCommand("git -C /tmp/repo status; git reset --hard", [
        "accept",
      ]),
    ).resolves.toEqual({});
    await expect(
      catalog.evaluateCommand("git commit -am change", ["accept"]),
    ).resolves.toEqual({});
    await expect(
      catalog.evaluateCommand("git checkout main", ["accept"]),
    ).resolves.toEqual({});
  });

  test("covers the initial read-only git catalog without broad write-capable options", async () => {
    const catalog = new ApprovalRulesCatalog();
    const readOnlyCommands = [
      "git status --short --branch",
      "git -C/tmp/repo status --short",
      "git --no-pager -C '/tmp/repo with spaces' log --oneline --all",
      "git log --format='format %h'",
      "git log --grep 'release candidate'",
      "git log --grep 'literal {braces} * ? [x] ^ # ~ (group)'",
      "git diff --stat HEAD",
      "git show --format=fuller HEAD",
      "git show 'HEAD^'",
      "git show 'HEAD~1'",
      "git branch --all --verbose",
      "git tag --list 'v*'",
      "git remote --verbose",
      "git remote -v",
      "git remote show origin",
      "git remote get-url origin",
      "git rev-parse --show-toplevel",
      "git ls-files --stage",
      "git grep CODE",
      "git grep -n CODE README.md",
      "git grep -Fn CODE",
      "git grep --line-number --fixed-strings CODE",
      "git blame --line-porcelain README.md",
      "git cat-file -p HEAD",
      "git for-each-ref --format='%(refname)'",
      "git describe --tags --always",
      "git shortlog --summary --numbered",
      "git reflog --all",
      "git stash list --date=local",
      "git worktree list --porcelain",
      "git worktree list --verbose",
      "git submodule status --recursive",
      "git config --global --list",
      "git config user.name",
      "git config --get user.name",
      "git config --global --get user.name",
      "git config --get-regexp 'user.*'",
      "git config --file '/tmp/repo with spaces/.git/config' --get user.name",
    ];

    for (const command of readOnlyCommands) {
      const evaluation = await catalog.evaluateCommand(
        command,
        ["accept", "decline"],
        true,
      );
      expect(evaluation, command).toMatchObject({
        match: { rule: { decision: "accept" } },
      });
    }

    const manualCommands = [
      "git diff --output=/tmp/diff.txt",
      "git log --exec=echo",
      "git cat-file --filters HEAD",
      "git branch create-a-branch",
      "git tag create-a-tag",
      "git remote add origin https://example.test/repo.git",
      "git config --global user.name owner",
      "git remote -v add origin https://example.test/repo.git",
      "git remote --verbose set-url origin https://example.test/repo.git",
      "git remote -v remove origin",
      "git config --edit",
      "git config --global --edit",
      "git config --unset=user.name",
      "git config --unset user.name",
      "git config -e",
      'git config "--edit"',
      "git config '--edit'",
      'git config "--unset=user.name"',
      "git diff --o*",
      "git diff --?utput=report.txt",
      "git diff --[o]utput=report.txt",
      "git diff --{output=/tmp/x,stat}",
      "git grep --o* needle",
      "git diff --{out,out}put=/tmp/x",
      "git diff --{out,}put=/tmp/x",
      "git tag --list v*",
      "git tag --list v?",
      "git grep CODE [src]",
      "git log ^HEAD",
      "git log HEAD~",
      "git log (#q.)",
      "git log *(.)",
      "git grep --open",
      "git grep --op",
      "git grep --op=less",
      "git grep --open-files-in-pager",
      "git grep --open-files-in-pager=less",
      'git grep "--open-files-in-pager=less"',
      "git grep '--open-files-in-pager=less'",
      'git grep "--op=less"',
      "git grep '--op=less'",
      "git grep -O",
      "git grep -O less",
      "git grep -Opager",
      "git grep -Oless",
      "git grep -nOsh CODE",
      "git grep -FnOsh CODE",
      'git grep "-nOsh" CODE',
      "git grep '-FnOsh' CODE",
      'git grep "-Oless"',
      "git grep '-Oless'",
      'git grep "-O" less',
      "git grep '-O' less",
      "git diff -o/tmp/path",
      "git diff -o/tmp/path HEAD",
      "git diff -oFILE",
      'git diff "-o/tmp/path"',
      "git diff '-o/tmp/path'",
      'git diff "--output=/tmp/path"',
      "git diff '--output=/tmp/path'",
      'git diff "--output" /tmp/path',
      "git diff --output /tmp/path",
      'git diff --output="/tmp/path"',
      String.raw`git diff --out\put=/tmp/path`,
      String.raw`git log --format=%H\n`,
      'git diff --out"put=/tmp/path"',
      'git diff "--out"put=/tmp/path',
      "git diff --out'put=/tmp/path'",
      'git diff --out""put=/tmp/path',
      "git show 'HEAD'junk",
      "git diff --ext",
      "git diff --external-diff",
      "git diff --out=/tmp/path",
      "git diff --textc",
      "git diff --pager=less",
      "git grep --open-files-in-pager",
      "git grep --open-files-in-pager=less",
      "git blame --textconv",
      "git blame --textc",
      "git -c core.pager=cat status",
      "git -ccore.pager=cat status",
      "git --config-env=core.pager=PAGER status",
      "git --exec-path=/tmp/helpers status",
      "git --exec-path /tmp/helpers status",
      "git --paginate status",
      "git --no-paginate status",
      "git stash pop",
      "git worktree add ../other",
      "git submodule update --init",
      "git commit -am change",
      "git checkout main",
      "git reset --hard",
      "git restore README.md",
      "git clean -fd",
      "git push origin main",
      "git fetch origin",
      "git status && git clean -fd",
    ];

    for (const command of manualCommands) {
      await expect(
        catalog.evaluateCommand(command, ["accept", "decline"]),
      ).resolves.toEqual({});
    }
  });

  test("prioritizes decline rules and requires the provider decision", async () => {
    const catalog = new ApprovalRulesCatalog();
    await catalog.replace([
      {
        id: "accept-first",
        kind: "command",
        pattern: "^danger$",
        decision: "accept",
        reason: "accept reason",
      },
      {
        id: "decline-second",
        kind: "command",
        pattern: "^danger$",
        decision: "decline",
        reason: "decline reason",
      },
    ]);

    await expect(
      catalog.evaluateCommand("danger", ["accept", "decline"]),
    ).resolves.toMatchObject({ match: { rule: { id: "decline-second" } } });
    await expect(
      catalog.evaluateCommand("danger", ["accept"]),
    ).resolves.toEqual({});
    await expect(catalog.evaluateCommand("danger", [])).resolves.toEqual({});
    await expect(catalog.evaluateCommand("danger", undefined)).resolves.toEqual(
      {},
    );
  });

  test("decline rules outrank Always ask and automatic acceptance", async () => {
    const catalog = new ApprovalRulesCatalog();
    await catalog.replace([
      {
        id: "broad-accept",
        kind: "command",
        pattern: ".*",
        decision: "accept",
        reason: "legacy accept rule",
      },
      {
        id: "manual-rule",
        kind: "command",
        pattern: "^danger$",
        decision: "manual",
        reason: "Always ask for this command",
      },
      {
        id: "deny-rule",
        kind: "command",
        pattern: "^danger$",
        decision: "decline",
        reason: "Deny this command",
      },
    ]);

    await expect(
      catalog.evaluateCommand("danger", ["accept", "decline"], true),
    ).resolves.toMatchObject({ match: { rule: { id: "deny-rule" } } });
    await expect(
      catalog.evaluateCommand("danger", ["accept"], true),
    ).resolves.toEqual({});

    await catalog.replace([
      {
        id: "broad-accept",
        kind: "command",
        pattern: ".*",
        decision: "accept",
        reason: "legacy accept rule",
      },
      {
        id: "manual-rule",
        kind: "command",
        pattern: "^danger$",
        decision: "manual",
        reason: "Always ask for this command",
      },
    ]);
    await expect(
      catalog.evaluateCommand("danger", ["accept"], true),
    ).resolves.toEqual({});
    await expect(
      catalog.evaluateCommand("danger", ["accept"]),
    ).resolves.toEqual({});
  });

  test("matches decline and Always ask rules against quoted shell segments", async () => {
    const catalog = new ApprovalRulesCatalog();
    await catalog.replace([
      {
        id: "manual-danger",
        kind: "command",
        pattern: "^manual$",
        decision: "manual",
        reason: "Always ask for this command",
      },
      {
        id: "decline-danger",
        kind: "command",
        pattern: "^danger$",
        decision: "decline",
        reason: "Decline this command",
      },
    ]);

    await expect(
      catalog.evaluateCommand(
        "/usr/bin/zsh -lc 'pwd && danger'",
        ["accept", "decline"],
        true,
      ),
    ).resolves.toMatchObject({
      match: { rule: { id: "decline-danger" } },
    });
    await expect(
      catalog.evaluateCommand(
        "/usr/bin/zsh -lc 'pwd && danger'",
        ["accept"],
        true,
      ),
    ).resolves.toEqual({});
    await expect(
      catalog.evaluateCommand("/bin/bash -lc 'pwd\nmanual'", ["accept"], true),
    ).resolves.toEqual({});
  });

  test("checks raw rules on unreliable input and blocks automatic acceptance", async () => {
    const catalog = new ApprovalRulesCatalog();
    const command = String.raw`echo $HOME > /tmp/out && danger`;
    await catalog.replace([
      {
        id: "decline-raw-shell",
        kind: "command",
        pattern: String.raw`^echo \$HOME > /tmp/out && danger$`,
        decision: "decline",
        reason: "Decline this raw shell request",
      },
    ]);

    await expect(
      catalog.evaluateCommand(command, ["accept", "decline"], true),
    ).resolves.toMatchObject({
      match: { rule: { id: "decline-raw-shell" } },
    });
    await catalog.replace([]);
    await expect(
      catalog.evaluateCommand(command, ["accept"], true),
    ).resolves.toEqual({});
    await expect(
      catalog.evaluateCommand("bash -ec 'echo unsafe'", ["accept"], true),
    ).resolves.toEqual({});
  });

  test("blocks broad and global auto-approval for opaque env shell launchers", async () => {
    const catalog = new ApprovalRulesCatalog();
    const commands = [
      "env --split-string='bash -lc danger'",
      "env -S 'bash -lc danger'",
      "env -Sbash -lc danger",
      "env -iS 'nice bash -lc echo safe'",
      "env -iSnice bash -lc echo safe",
      "env -iS'nice bash -lc echo safe'",
      "env nice bash -lc 'danger'",
    ];
    await catalog.replace([
      {
        id: "broad-accept",
        kind: "command",
        pattern: ".*",
        decision: "accept",
        reason: "Accept every raw command request",
      },
    ]);

    for (const command of commands) {
      await expect(
        catalog.evaluateCommand(command, ["accept"]),
        command,
      ).resolves.toEqual({});
    }

    await catalog.replace([]);
    for (const command of commands) {
      await expect(
        catalog.evaluateCommand(command, ["accept"], true),
        command,
      ).resolves.toEqual({});
    }
  });

  test("checks safe prefix segments before broad Accept or global approval", async () => {
    const catalog = new ApprovalRulesCatalog();
    const command = "pwd && danger && echo $(later)";
    await catalog.replace([
      {
        id: "broad-accept",
        kind: "command",
        pattern: ".*",
        decision: "accept",
        reason: "Accept every raw command request",
      },
      {
        id: "manual-danger",
        kind: "command",
        pattern: "^danger$",
        decision: "manual",
        reason: "Always ask for danger",
      },
      {
        id: "decline-danger",
        kind: "command",
        pattern: "^danger$",
        decision: "decline",
        reason: "Decline danger",
      },
    ]);

    await expect(
      catalog.evaluateCommand(command, ["accept", "decline"], true),
    ).resolves.toMatchObject({
      match: { rule: { id: "decline-danger" } },
    });

    await catalog.replace([
      {
        id: "broad-accept",
        kind: "command",
        pattern: ".*",
        decision: "accept",
        reason: "Accept every raw command request",
      },
      {
        id: "manual-danger",
        kind: "command",
        pattern: "^danger$",
        decision: "manual",
        reason: "Always ask for danger",
      },
    ]);
    await expect(
      catalog.evaluateCommand(command, ["accept"], true),
    ).resolves.toEqual({});
  });

  test("keeps global and broad raw Accept behavior for reliable command chains", async () => {
    const catalog = new ApprovalRulesCatalog();
    await catalog.replace([
      {
        id: "broad-accept",
        kind: "command",
        pattern: ".*",
        decision: "accept",
        reason: "Accept every raw command request",
      },
    ]);

    await expect(
      catalog.evaluateCommand("echo first && pwd", ["accept"]),
    ).resolves.toMatchObject({
      decision: "accept",
      match: { rule: { id: "broad-accept" } },
    });
    await catalog.replace([]);
    await expect(
      catalog.evaluateCommand("echo first && pwd", ["accept"], true),
    ).resolves.toEqual({ decision: "accept" });
  });

  test("does not apply an accept rule to only one segment of a shell chain", async () => {
    const catalog = new ApprovalRulesCatalog();
    await catalog.replace([
      {
        id: "accept-status",
        kind: "command",
        pattern: "^git status$",
        decision: "accept",
        reason: "Accept git status",
      },
    ]);

    await expect(
      catalog.evaluateCommand("git status && rm -rf /tmp/output", ["accept"]),
    ).resolves.toEqual({});
  });

  test("accepts matching rules with global approval off and unmatched commands with it on", async () => {
    const catalog = new ApprovalRulesCatalog();
    await catalog.replace([
      {
        id: "accept-status",
        kind: "command",
        pattern: "^git status$",
        decision: "accept",
        reason: "Accept git status",
      },
    ]);

    await expect(
      catalog.evaluateCommand("git status", ["accept"]),
    ).resolves.toMatchObject({
      decision: "accept",
      match: { rule: { id: "accept-status" } },
    });
    await expect(
      catalog.evaluateCommand("git status", ["decline"]),
    ).resolves.toEqual({});
    await expect(
      catalog.evaluateCommand("curl https://example.test", ["accept"]),
    ).resolves.toEqual({});
    await expect(
      catalog.evaluateCommand("curl https://example.test", ["accept"], true),
    ).resolves.toEqual({ decision: "accept" });
    await expect(
      catalog.evaluateCommand("curl https://example.test", ["decline"], true),
    ).resolves.toEqual({});
    await expect(
      catalog.evaluateCommand(" ", ["accept"], true),
    ).resolves.toEqual({});
    await expect(
      catalog.evaluateCommand("curl https://example.test", undefined, true),
    ).resolves.toEqual({});
  });

  test("an unreadable rules catalog cannot auto-accept a command", async () => {
    await writeFile(join(dataDir, "approval-rules.json"), "not-json");
    const catalog = new ApprovalRulesCatalog();

    await expect(
      catalog.evaluateCommand("curl https://example.test", ["accept"], true),
    ).resolves.toMatchObject({ error: expect.any(String) });
  });

  test("keeps file rules manual and rejects invalid replacements atomically", async () => {
    const catalog = new ApprovalRulesCatalog();
    const rules = [
      {
        id: "file-rule",
        kind: "file-path" as const,
        pattern: "^/tmp/",
        decision: "accept" as const,
        reason: "file rule is not yet path-aware",
      },
    ];
    await catalog.replace(rules);
    await expect(
      catalog.evaluateCommand("git status", ["accept"]),
    ).resolves.toEqual({});
    await expect(
      catalog.replace([
        {
          id: "broken",
          kind: "command",
          pattern: "[",
          decision: "accept",
          reason: "broken",
        },
      ]),
    ).rejects.toBeInstanceOf(ApprovalRulesValidationError);
    expect((await catalog.snapshot()).rules).toEqual(rules);
    const persisted = JSON.parse(
      await readFile(join(dataDir, "approval-rules.json"), "utf8"),
    ) as { version: number; rules: unknown[] };
    expect(persisted.version).toBe(1);
    expect(persisted.rules).toEqual(rules);
  });
});
