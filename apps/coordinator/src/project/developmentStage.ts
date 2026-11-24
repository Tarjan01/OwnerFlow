import type { ProjectDevelopmentStage } from "@ownerflow/shared";

export const OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY =
  "ownerflow-project-development-stage";

export type ProjectDevelopmentStageSelection =
  ProjectDevelopmentStage | null | undefined;

export type ProjectDevelopmentStageContextEntry = {
  kind: "application";
  value: string;
};

const stageGuidance: Record<ProjectDevelopmentStage, string> = {
  mvp: [
    "Treat each new feature as a module with a clear responsibility. Reuse existing interfaces and implement the smallest end-to-end flow the user has agreed to. Check whether removing the feature would require edits to unrelated modules.",
    "Limit input validation to what the agreed flow and existing safety and data-integrity requirements need. Confirm extra input restrictions with the user through the Owner before implementing them. Record concrete deferred checks and their impact in MVP_TECH_DEBT.md.",
    "Use the agreed flow and required rejection paths as the acceptance criteria. Stop once they are verified and leave other scenarios for later product stages.",
    "Example: For a project-name filter, verify matching results, an empty result, and restoring the full list when the input is cleared. Defer query length and character restrictions unless the user confirms them for the first release.",
  ].join(" "),
  mmp: "Prioritize the promises made to first users. Complete the checks and documentation needed to support those promises, then stop once the agreed delivery evidence is present.",
  mlp: "Focus on an observed user friction or reliability problem. Validate the change in the affected user flow and tie operations work to that observed problem.",
};

const scopeGuidance =
  "Changes outside the agreed core scope require explicit user agreement through the Owner, including optional fallbacks. Explain the need, the user-visible effect, and the proposed code change before proceeding.";

const neutralGuidance = [
  "Current project development stage: Unset.",
  "This neutral instruction supersedes earlier project-stage guidance and clears stage guidance only. No project development-stage guidance is active; follow the confirmed task scope and current Owner instructions.",
].join(" ");

function stageGuidanceValue(stage: ProjectDevelopmentStage | null): string {
  if (stage === null) return neutralGuidance;
  return [
    "Current project development stage: " + stage.toUpperCase() + ".",
    "This current stage guidance supersedes earlier project-stage guidance for this project.",
    stageGuidance[stage],
    scopeGuidance,
  ].join(" ");
}

function stageUpdateValue(
  stage: ProjectDevelopmentStage | null,
  stageUpdateId: string,
): string {
  return stageGuidanceValue(stage) + " Stage update id: " + stageUpdateId + ".";
}

export function shouldSendProjectDevelopmentStageContext(
  current: ProjectDevelopmentStageSelection,
  lastSent: ProjectDevelopmentStageSelection,
): boolean {
  if (current === undefined) {
    return false;
  }
  return current !== lastSent;
}

export function projectDevelopmentStageContext(
  current: ProjectDevelopmentStageSelection,
  lastSent: ProjectDevelopmentStageSelection,
  stageUpdateId: string,
): Record<string, ProjectDevelopmentStageContextEntry> | undefined {
  if (!shouldSendProjectDevelopmentStageContext(current, lastSent)) {
    return undefined;
  }
  const stage = current as ProjectDevelopmentStage | null;
  return {
    [OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY]: {
      kind: "application",
      value: stageUpdateValue(stage, stageUpdateId),
    },
  };
}

export class ProjectDevelopmentStageDeliveryCache {
  private readonly lastDeliveredByThread = new Map<
    string,
    ProjectDevelopmentStageSelection
  >();
  private readonly generationByThread = new Map<string, number>();

  captureStart(threadId: string): number {
    return this.generationByThread.get(threadId) ?? 0;
  }

  contextForFreshTurnStart(input: {
    threadId: string;
    current: ProjectDevelopmentStageSelection;
    stageUpdateId: string;
  }): Record<string, ProjectDevelopmentStageContextEntry> | undefined {
    return projectDevelopmentStageContext(
      input.current,
      this.lastDeliveredByThread.get(input.threadId),
      input.stageUpdateId,
    );
  }

  recordAcceptedStart(
    threadId: string,
    current: ProjectDevelopmentStageSelection,
    generation = this.captureStart(threadId),
  ): boolean {
    if (generation !== this.captureStart(threadId)) {
      return false;
    }
    if (current === undefined) {
      this.lastDeliveredByThread.delete(threadId);
      return true;
    }
    this.lastDeliveredByThread.set(threadId, current);
    return true;
  }

  invalidateUncertainStart(threadId: string): void {
    this.generationByThread.set(threadId, this.captureStart(threadId) + 1);
    this.lastDeliveredByThread.delete(threadId);
  }
}

export class ProjectDevelopmentStageOrdering {
  private readonly tails = new Map<string, Promise<void>>();

  async acquire(projectId: string): Promise<() => void> {
    const previous = this.tails.get(projectId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tails.set(projectId, current);
    await previous;
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      if (this.tails.get(projectId) === current) {
        this.tails.delete(projectId);
      }
      release();
    };
  }
}
