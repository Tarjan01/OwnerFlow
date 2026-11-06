import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export interface CodexStateSnapshot {
  configToml?: string;
  authJson?: string;
}

export interface IsolatedCodexEnvironment {
  root: string;
  codexHome: string;
  sqliteHome: string;
  sourceCodexHome: string;
  env: NodeJS.ProcessEnv;
  dispose: (options?: IsolatedCodexDisposeOptions) => Promise<void>;
}

export interface CreateIsolatedCodexEnvironmentOptions {
  sourceCodexHome?: string;
  baseEnv?: NodeJS.ProcessEnv;
  tempParentDir?: string;
  removePath?: (path: string) => Promise<void>;
}

interface IsolatedCodexDisposeOptions {
  deadline?: number;
}

const removalRetryDelayMs = 25;
const retryableRemovalErrorCodes = new Set(["EBUSY", "ENOTEMPTY", "EPERM"]);

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "ENOENT"
  );
}

function isRetryableRemovalError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    retryableRemovalErrorCodes.has(String((error as { code?: unknown }).code))
  );
}

function waitForRemovalRetry(deadline: number): Promise<boolean> {
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) {
    return Promise.resolve(false);
  }

  return new Promise((resolve) => {
    setTimeout(
      () => resolve(Date.now() < deadline),
      Math.min(removalRetryDelayMs, remainingMs),
    );
  });
}

async function removePathWithDeadline(
  path: string,
  deadline: number | undefined,
  removePath: (path: string) => Promise<void>,
): Promise<void> {
  while (true) {
    try {
      await removePath(path);
      return;
    } catch (error) {
      if (
        deadline === undefined ||
        !isRetryableRemovalError(error) ||
        !(await waitForRemovalRetry(deadline))
      ) {
        throw error;
      }
    }
  }
}

async function readOptionalFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNotFound(error)) {
      return undefined;
    }
    throw error;
  }
}

function withIsolatedSqliteHome(config: string, sqliteHome: string): string {
  const tableStart = config.search(/^\s*\[\[?[^\]]+\]\]?\s*(?:#.*)?$/m);
  const rootConfig = tableStart === -1 ? config : config.slice(0, tableStart);
  const tableConfig = tableStart === -1 ? "" : config.slice(tableStart);
  const assignment = "sqlite_home = " + JSON.stringify(sqliteHome) + "\n";
  const sqliteHomeLine = /^\s*sqlite_home\s*=.*(?:\r?\n|$)/m;

  if (sqliteHomeLine.test(rootConfig)) {
    return rootConfig.replace(sqliteHomeLine, assignment) + tableConfig;
  }

  const separator = rootConfig && !rootConfig.endsWith("\n") ? "\n" : "";
  return rootConfig + separator + assignment + tableConfig;
}

function getCodexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME?.trim() || join(homedir(), ".codex");
}

export async function readCodexStateSnapshot(
  codexHome: string,
): Promise<CodexStateSnapshot> {
  const [configToml, authJson] = await Promise.all([
    readOptionalFile(join(codexHome, "config.toml")),
    readOptionalFile(join(codexHome, "auth.json")),
  ]);

  return { configToml, authJson };
}

export async function createIsolatedCodexEnvironment(
  options: CreateIsolatedCodexEnvironmentOptions = {},
): Promise<IsolatedCodexEnvironment> {
  const baseEnv = options.baseEnv ?? process.env;
  const sourceCodexHome = options.sourceCodexHome ?? getCodexHome(baseEnv);
  const sourceState = await readCodexStateSnapshot(sourceCodexHome);
  const root = await mkdtemp(
    join(options.tempParentDir ?? tmpdir(), "ownerflow-codex-smoke-"),
  );
  const codexHome = join(root, "codex-home");
  const sqliteHome = join(root, "sqlite");
  const removePath =
    options.removePath ??
    ((path: string) => rm(path, { recursive: true, force: true }));
  let disposed = false;
  let disposalPromise: Promise<void> | undefined;

  try {
    await Promise.all([
      mkdir(codexHome, { recursive: true }),
      mkdir(sqliteHome, { recursive: true }),
    ]);
    await writeFile(
      join(codexHome, "config.toml"),
      withIsolatedSqliteHome(sourceState.configToml ?? "", sqliteHome),
      "utf8",
    );
    if (sourceState.authJson !== undefined) {
      await writeFile(join(codexHome, "auth.json"), sourceState.authJson, {
        encoding: "utf8",
        mode: 0o600,
      });
    }
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }

  return {
    root,
    codexHome,
    sqliteHome,
    sourceCodexHome,
    env: {
      ...baseEnv,
      CODEX_HOME: codexHome,
      CODEX_SQLITE_HOME: sqliteHome,
    },
    dispose: (disposeOptions = {}) => {
      if (disposed) {
        return Promise.resolve();
      }

      if (disposalPromise) {
        return disposalPromise;
      }

      disposalPromise = removePathWithDeadline(
        root,
        disposeOptions.deadline,
        removePath,
      ).then(
        () => {
          disposed = true;
        },
        (error) => {
          disposalPromise = undefined;
          throw error;
        },
      );
      return disposalPromise;
    },
  };
}
