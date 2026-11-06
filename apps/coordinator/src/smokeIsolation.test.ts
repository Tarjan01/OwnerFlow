import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  createIsolatedCodexEnvironment,
  readCodexStateSnapshot,
  type IsolatedCodexEnvironment,
} from "./smokeIsolation";

const tempRoots: Array<string> = [];

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function createSourceCodexHome(): Promise<{
  root: string;
  sourceCodexHome: string;
  configToml: string;
  authJson: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "ownerflow-smoke-isolation-"));
  tempRoots.push(root);
  const sourceCodexHome = join(root, "source-codex-home");
  const configToml = [
    'model = "gpt-5-codex"',
    'sqlite_home = "/persistent/codex.sqlite"',
    "",
    '[projects."/existing/repo"]',
    'trust_level = "trusted"',
    "",
  ].join("\n");
  const authJson = '{"tokens":{"access_token":"test-token"}}\n';

  await mkdir(sourceCodexHome, { recursive: true });
  await writeFile(join(sourceCodexHome, "config.toml"), configToml, {
    encoding: "utf8",
    mode: 0o600,
  });
  await writeFile(join(sourceCodexHome, "auth.json"), authJson, {
    encoding: "utf8",
    mode: 0o600,
  });

  return { root, sourceCodexHome, configToml, authJson };
}

describe("real smoke Codex isolation", () => {
  afterEach(async () => {
    await Promise.all(
      tempRoots
        .splice(0)
        .map((root) => rm(root, { recursive: true, force: true })),
    );
  });

  test("uses copied Codex state and removes it after a successful smoke run", async () => {
    const source = await createSourceCodexHome();
    const isolation = await createIsolatedCodexEnvironment({
      sourceCodexHome: source.sourceCodexHome,
      tempParentDir: source.root,
      baseEnv: { PATH: process.env.PATH },
    });

    expect(isolation.env.CODEX_HOME).toBe(isolation.codexHome);
    expect(isolation.env.CODEX_SQLITE_HOME).toBe(isolation.sqliteHome);
    expect(await readFile(join(isolation.codexHome, "auth.json"), "utf8")).toBe(
      source.authJson,
    );
    expect(
      await readFile(join(isolation.codexHome, "config.toml"), "utf8"),
    ).toContain("sqlite_home = " + JSON.stringify(isolation.sqliteHome));
    expect(await readCodexStateSnapshot(source.sourceCodexHome)).toEqual({
      configToml: source.configToml,
      authJson: source.authJson,
    });

    await isolation.dispose();
    expect(await pathExists(isolation.root)).toBe(false);
    expect(await readCodexStateSnapshot(source.sourceCodexHome)).toEqual({
      configToml: source.configToml,
      authJson: source.authJson,
    });
  });

  test("retries transient directory removal failures before the deadline", async () => {
    const source = await createSourceCodexHome();
    let attempts = 0;
    const isolation = await createIsolatedCodexEnvironment({
      sourceCodexHome: source.sourceCodexHome,
      tempParentDir: source.root,
      removePath: async (path) => {
        attempts += 1;
        if (attempts === 1) {
          throw Object.assign(new Error("directory is still busy"), {
            code: "ENOTEMPTY",
          });
        }
        await rm(path, { recursive: true, force: true });
      },
    });

    await isolation.dispose({ deadline: Date.now() + 500 });

    expect(attempts).toBe(2);
    expect(await pathExists(isolation.root)).toBe(false);
  });

  test("keeps a transient directory removal failure visible after the deadline", async () => {
    const source = await createSourceCodexHome();
    let attempts = 0;
    const isolation = await createIsolatedCodexEnvironment({
      sourceCodexHome: source.sourceCodexHome,
      tempParentDir: source.root,
      removePath: async () => {
        attempts += 1;
        throw Object.assign(new Error("directory is still busy"), {
          code: "ENOTEMPTY",
        });
      },
    });

    await expect(
      isolation.dispose({ deadline: Date.now() + 5 }),
    ).rejects.toMatchObject({
      code: "ENOTEMPTY",
    });
    expect(attempts).toBeGreaterThan(0);
  });

  test("cleans temporary Codex state from a failing smoke run without changing the source", async () => {
    const source = await createSourceCodexHome();
    let isolation: IsolatedCodexEnvironment | undefined;

    try {
      isolation = await createIsolatedCodexEnvironment({
        sourceCodexHome: source.sourceCodexHome,
        tempParentDir: source.root,
      });
      await writeFile(
        join(isolation.codexHome, "config.toml"),
        '[projects.\"/temporary/smoke-repo\"]\ntrust_level = "trusted"\n',
        "utf8",
      );
      throw new Error("simulated smoke failure");
    } catch (error) {
      expect(error).toEqual(
        expect.objectContaining({ message: "simulated smoke failure" }),
      );
    } finally {
      await isolation?.dispose();
    }

    expect(await pathExists(isolation?.root ?? source.root)).toBe(false);
    expect(await readCodexStateSnapshot(source.sourceCodexHome)).toEqual({
      configToml: source.configToml,
      authJson: source.authJson,
    });
  });
});
