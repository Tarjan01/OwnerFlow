import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

export interface NativePipelineStage {
  tool: "sed" | "grep";
  script?: string;
  pattern?: string;
}

export class NativeDocumentToolError extends Error {
  constructor(
    message: string,
    readonly stderr?: string,
    readonly exitCode?: number,
    readonly stageIndex?: number,
  ) {
    super(message);
    this.name = "NativeDocumentToolError";
  }
}

function inPlaceSedArgs(script: string, path: string): string[] {
  if (
    process.platform === "darwin" ||
    process.platform === "freebsd" ||
    process.platform === "openbsd" ||
    process.platform === "netbsd"
  ) {
    return ["-i", "", "-e", script, path];
  }
  if (process.platform === "linux" || process.platform === "win32") {
    return ["-i", "-e", script, path];
  }
  throw new NativeDocumentToolError(
    "In-place sed is not supported on this platform",
  );
}

function toolArgs(stage: NativePipelineStage, path: string): string[] {
  if (stage.tool === "sed") {
    return ["-e", stage.script ?? "", path];
  }
  return ["-e", stage.pattern ?? "", path];
}

function runProcess(
  tool: "sed" | "grep",
  args: string[],
  stageIndex?: number,
): Promise<{ output: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(tool, args, { stdio: ["ignore", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer | string) =>
      stdout.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
    );
    child.stderr.on("data", (chunk: Buffer | string) =>
      stderr.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
    );
    child.once("error", (error) => {
      reject(
        new NativeDocumentToolError(
          error.message,
          Buffer.concat(stderr).toString("utf8"),
          undefined,
          stageIndex,
        ),
      );
    });
    child.once("close", (exitCode) => {
      const outputText = Buffer.concat(stdout).toString("utf8");
      const stderrText = Buffer.concat(stderr).toString("utf8");
      if (exitCode === 0 || (tool === "grep" && exitCode === 1)) {
        resolve({ output: outputText, stderr: stderrText, exitCode });
        return;
      }
      reject(
        new NativeDocumentToolError(
          tool + " exited with code " + String(exitCode),
          stderrText,
          exitCode ?? undefined,
          stageIndex,
        ),
      );
    });
  });
}

export async function runNativeDocumentTool(input: {
  mode: "grep" | "sed";
  path: string;
  pattern?: string;
  script?: string;
  inPlace?: boolean;
}): Promise<{ output: string }> {
  const stage: NativePipelineStage =
    input.mode === "sed"
      ? { tool: "sed", script: input.script }
      : { tool: "grep", pattern: input.pattern };
  const args =
    input.mode === "sed" && input.inPlace
      ? inPlaceSedArgs(input.script ?? "", input.path)
      : toolArgs(stage, input.path);
  const result = await runProcess(input.mode, args);
  return { output: result.output };
}

function spawnPipelineStage(
  stage: NativePipelineStage,
  path: string,
): ChildProcessWithoutNullStreams {
  const args =
    stage.tool === "sed"
      ? ["-e", stage.script ?? "", path]
      : ["-e", stage.pattern ?? "", path];
  return spawn(stage.tool, args, { stdio: ["pipe", "pipe", "pipe"] });
}

export async function runNativeDocumentPipeline(
  path: string,
  stages: NativePipelineStage[],
): Promise<{ output: string }> {
  const children: ChildProcessWithoutNullStreams[] = [];
  const stderr: Buffer[][] = stages.map(() => []);
  const stdout: Buffer[] = [];
  const failures: Array<NativeDocumentToolError | undefined> = stages.map(
    () => undefined,
  );

  for (const [index, stage] of stages.entries()) {
    const child = spawnPipelineStage(stage, index === 0 ? path : "-");
    children.push(child);
    child.stderr.on("data", (chunk: Buffer | string) =>
      stderr[index]?.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
    );
    child.once("error", (error) => {
      failures[index] = new NativeDocumentToolError(
        error.message,
        Buffer.concat(stderr[index] ?? []).toString("utf8"),
        undefined,
        index,
      );
      for (const running of children) {
        running.kill();
      }
    });
    if (index > 0) {
      children[index - 1]?.stdout.pipe(child.stdin);
    } else {
      child.stdin.end();
    }
    if (index === stages.length - 1) {
      child.stdout.on("data", (chunk: Buffer | string) =>
        stdout.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
      );
    }
  }

  const exitCodes = await Promise.all(
    children.map(
      (child, index) =>
        new Promise<number | null>((resolve) => {
          child.once("close", (code) => resolve(code));
          child.once("error", () => resolve(null));
          child.once("close", (code) => {
            if (code !== 0 && !(stages[index]?.tool === "grep" && code === 1)) {
              failures[index] = new NativeDocumentToolError(
                stages[index]?.tool + " exited with code " + String(code),
                Buffer.concat(stderr[index] ?? []).toString("utf8"),
                code ?? undefined,
                index,
              );
            }
          });
        }),
    ),
  );
  void exitCodes;
  const failedIndex = failures.findIndex((error) => error !== undefined);
  if (failedIndex >= 0) {
    const failure = failures[failedIndex]!;
    throw failure;
  }
  return { output: Buffer.concat(stdout).toString("utf8") };
}
