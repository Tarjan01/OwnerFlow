import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { getOwnerFlowDataDir } from "../storage/persistence";
import { getArray, getRecord } from "../support/json";
import type { ProjectTrustStore } from "./lifecycle";

export function getNativeTrustStorePath(): string {
  return join(getOwnerFlowDataDir(), "native-trust.json");
}

export class NativeProjectTrustStore implements ProjectTrustStore {
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath = getNativeTrustStorePath()) {}

  async isTrustedRoot(canonicalRoot: string): Promise<boolean> {
    const roots = await this.readRoots();
    return roots.includes(canonicalRoot);
  }

  async trustRoot(canonicalRoot: string): Promise<void> {
    const update = this.writeChain.then(() =>
      this.persistTrustedRoot(canonicalRoot),
    );
    this.writeChain = update.catch(() => undefined);
    await update;
  }

  private async persistTrustedRoot(canonicalRoot: string): Promise<void> {
    const roots = await this.readRoots();
    if (!roots.includes(canonicalRoot)) {
      await this.writeRoots([...roots, canonicalRoot]);
    }
    if (!(await this.isTrustedRoot(canonicalRoot))) {
      throw new Error("Native project trust verification failed");
    }
  }

  private async readRoots(): Promise<string[]> {
    let contents: string;
    try {
      contents = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return [];
      }
      throw error;
    }

    const record = getRecord(JSON.parse(contents) as unknown);
    const roots = getArray(record?.roots);
    if (
      !record ||
      Object.keys(record).length !== 1 ||
      !roots ||
      !roots.every((root) => typeof root === "string")
    ) {
      throw new Error("Native project trust store is invalid");
    }
    return roots as string[];
  }

  private async writeRoots(roots: string[]): Promise<void> {
    const directory = dirname(this.filePath);
    const temporaryPath = join(
      directory,
      "." + basename(this.filePath) + ".ownerflow-" + randomUUID() + ".tmp",
    );
    await mkdir(directory, { recursive: true });
    try {
      await writeFile(temporaryPath, JSON.stringify({ roots }, null, 2), {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporaryPath, this.filePath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }
}
