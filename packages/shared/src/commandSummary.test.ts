import { describe, expect, test } from "vitest";
import { parseCommandSegments, summarizeCommands } from "./commandSummary";

describe("summarizeCommands", () => {
  test("counts normalized leading executables in first-seen order", () => {
    expect(
      summarizeCommands([
        "/usr/bin/sed -n '1,2p' file",
        "rg pattern",
        "./tools/sed -n '3,4p' file",
        "/bin/bash -lc 'MODE=test python3 script.py'",
        "/usr/bin/zsh -lc 'MODE=test rg another-pattern'",
      ]),
    ).toEqual([
      { name: "/usr/bin/sed", count: 1 },
      { name: "rg", count: 2 },
      { name: "./tools/sed", count: 1 },
      { name: "python3", count: 1 },
    ]);
  });

  test("ignores commands without a leading executable", () => {
    expect(
      summarizeCommands(["", "   ", "MODE=test", "=invalid command"]),
    ).toEqual([]);
  });

  test("keeps environment and wrapper behavior compatible", () => {
    expect(
      summarizeCommands([
        "MODE=test python3 script.py",
        "/usr/bin/bash -c 'MODE=test python3 other.py'",
        "env MODE=test python3 script.py",
        "C:\\tools\\git.exe status",
      ]),
    ).toEqual([
      { name: "python3", count: 2 },
      { name: "env", count: 1 },
      { name: "C:\\tools\\git.exe", count: 1 },
    ]);
  });

  test("parses every command in a quoted shell wrapper", () => {
    const command = `/usr/bin/zsh -lc 'pwd
ls /tmp/codex/v35_1218/
cd UniversalAuctionHouse_CLI && git status --short --branch && git diff --stat && git diff -- auction_house/server/avatars.py ... | head -340'`;

    expect(parseCommandSegments(command)).toEqual({
      reliable: true,
      segmentationComplete: true,
      segments: [
        { text: "pwd", name: "pwd" },
        { text: "ls /tmp/codex/v35_1218/", name: "ls" },
        { text: "cd UniversalAuctionHouse_CLI", name: "cd" },
        { text: "git status --short --branch", name: "git" },
        { text: "git diff --stat", name: "git" },
        {
          text: "git diff -- auction_house/server/avatars.py ...",
          name: "git",
        },
        { text: "head -340", name: "head" },
      ],
    });
    expect(summarizeCommands([command])).toEqual([
      { name: "pwd", count: 1 },
      { name: "ls", count: 1 },
      { name: "cd", count: 1 },
      { name: "git", count: 3 },
      { name: "head", count: 1 },
    ]);
  });

  test("does not split operators or newlines inside quoted arguments", () => {
    const command = `printf 'first && ; |
second' && echo "two || ; |
lines"`;

    expect(parseCommandSegments(command)).toEqual({
      reliable: true,
      segmentationComplete: true,
      segments: [
        {
          text: `printf 'first && ; |
second'`,
          name: "printf",
        },
        {
          text: `echo "two || ; |
lines"`,
          name: "echo",
        },
      ],
    });
    expect(summarizeCommands([command])).toEqual([
      { name: "printf", count: 1 },
      { name: "echo", count: 1 },
    ]);
  });

  test("unwraps escaped double-quoted wrapper arguments and rejects control syntax", () => {
    expect(
      parseCommandSegments(
        String.raw`/usr/bin/bash -lc "echo \"a && b\" && danger"`,
      ),
    ).toEqual({
      reliable: true,
      segmentationComplete: true,
      segments: [
        { text: 'echo "a && b"', name: "echo" },
        { text: "danger", name: "danger" },
      ],
    });
    expect(parseCommandSegments("sh -c 'whoami && id'")).toEqual({
      reliable: true,
      segmentationComplete: true,
      segments: [
        { text: "whoami", name: "whoami" },
        { text: "id", name: "id" },
      ],
    });
    expect(parseCommandSegments("if danger; then echo done; fi").reliable).toBe(
      false,
    );
    expect(parseCommandSegments("danger &&").reliable).toBe(false);
  });

  test("keeps safe display segments while marking unsupported syntax unreliable", () => {
    expect(parseCommandSegments("echo text > /tmp/out && danger")).toEqual({
      reliable: false,
      segmentationComplete: true,
      segments: [
        { text: "echo text > /tmp/out", name: "echo" },
        { text: "danger", name: "danger" },
      ],
    });
    expect(parseCommandSegments("cat <<< text && danger")).toEqual({
      reliable: false,
      segmentationComplete: true,
      segments: [
        { text: "cat <<< text", name: "cat" },
        { text: "danger", name: "danger" },
      ],
    });
    expect(parseCommandSegments("pwd & danger")).toEqual({
      reliable: false,
      segmentationComplete: true,
      segments: [
        { text: "pwd", name: "pwd" },
        { text: "danger", name: "danger" },
      ],
    });
    expect(parseCommandSegments("echo $(pwd && danger)")).toEqual({
      reliable: false,
      segmentationComplete: false,
      segments: [],
      fallbackName: "echo",
    });
  });

  test("recognizes comments only at shell word boundaries", () => {
    const escapedSpace = String.raw`echo word\ # literal && danger`;
    expect(parseCommandSegments(escapedSpace)).toMatchObject({
      reliable: true,
      segmentationComplete: true,
      segments: [
        { text: String.raw`echo word\ # literal`, name: "echo" },
        { text: "danger", name: "danger" },
      ],
    });

    expect(
      parseCommandSegments("echo ok;# comment && ignored\ndanger"),
    ).toMatchObject({
      reliable: true,
      segmentationComplete: true,
      segments: [
        { text: "echo ok", name: "echo" },
        { text: "danger", name: "danger" },
      ],
    });
    expect(parseCommandSegments("echo ok && # trailing comment")).toMatchObject(
      {
        reliable: false,
        segmentationComplete: false,
        segments: [{ text: "echo ok", name: "echo" }],
      },
    );
  });

  test("marks unparsed shell wrappers unreliable and keeps complete prefix segments", () => {
    const unsupportedWrappers = [
      "bash -ec 'pwd && danger'",
      String.raw`"bash" -lc 'pwd && danger'`,
      String.raw`"bash -lc 'pwd && danger'"`,
      `pwd && /usr/bin/bash -lc 'danger'`,
      `/usr/bin/zsh -lc 'pwd && bash -c "danger"'`,
      String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -Command "danger"`,
      "env --split-string='bash -lc danger'",
      "env -S 'bash -lc danger'",
      "env -Sbash -lc danger",
      "env -iS 'nice bash -lc echo safe'",
      "env -iSnice bash -lc echo safe",
      "env -iS'nice bash -lc echo safe'",
      "env nice bash -lc 'danger'",
    ];
    for (const command of unsupportedWrappers) {
      const parsed = parseCommandSegments(command);
      expect(parsed.reliable, command).toBe(false);
      expect(parsed.segmentationComplete, command).toBe(false);
    }

    expect(
      parseCommandSegments("env -iS 'nice bash -lc echo safe'"),
    ).toMatchObject({
      reliable: false,
      segmentationComplete: false,
      segments: [
        {
          text: "env -iS 'nice bash -lc echo safe'",
          name: "env",
        },
      ],
    });
    for (const command of [
      "env -iSnice bash -lc echo safe",
      "env -iS'nice bash -lc echo safe'",
    ]) {
      expect(parseCommandSegments(command)).toMatchObject({
        reliable: false,
        segmentationComplete: false,
        segments: [{ text: command, name: "env" }],
      });
    }

    expect(
      parseCommandSegments("pwd && danger && echo $(later)"),
    ).toMatchObject({
      reliable: false,
      segmentationComplete: false,
      segments: [
        { text: "pwd", name: "pwd" },
        { text: "danger", name: "danger" },
      ],
    });
  });

  test("groups heredoc commands by their executable and omits environment prefixes", () => {
    expect(
      parseCommandSegments(
        "PYTHONPATH= ./venv/bin/python - <<'PY'\nprint(1)\nPY",
      ),
    ).toEqual({
      reliable: false,
      segmentationComplete: true,
      segments: [
        {
          text: "PYTHONPATH= ./venv/bin/python - <<'PY'",
          name: "./venv/bin/python",
        },
      ],
    });
    expect(
      summarizeCommands([
        "python3 - <<'PY'\nprint(1)\nPY",
        "cat > /tmp/grid.py <<'PY'\nbody\nPY",
        "python3 - <<'PY'\nprint(2)\nPY",
      ]),
    ).toEqual([
      { name: "python3", count: 2 },
      { name: "cat", count: 1 },
    ]);
  });

  test("parses quoted executable names without merging explicit paths", () => {
    expect(
      parseCommandSegments(
        `"./venv/bin/python" -c "print('x')" && 'python3' script.py`,
      ),
    ).toMatchObject({
      reliable: true,
      segmentationComplete: true,
      segments: [{ name: "./venv/bin/python" }, { name: "python3" }],
    });
  });
});
