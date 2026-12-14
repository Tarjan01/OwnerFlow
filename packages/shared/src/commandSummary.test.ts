import { describe, expect, test } from "vitest";
import { summarizeCommands } from "./commandSummary";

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
      { name: "sed", count: 2 },
      { name: "rg", count: 2 },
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
      { name: "git.exe", count: 1 },
    ]);
  });
});
