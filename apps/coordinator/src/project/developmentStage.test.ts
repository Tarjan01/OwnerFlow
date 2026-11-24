import { describe, expect, test } from "vitest";
import {
  OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY,
  ProjectDevelopmentStageDeliveryCache,
  ProjectDevelopmentStageOrdering,
  projectDevelopmentStageContext,
  shouldSendProjectDevelopmentStageContext,
} from "./developmentStage";

describe("project development stage context", () => {
  test("keeps never-configured projects silent while explicit clear is visible", () => {
    expect(
      projectDevelopmentStageContext(undefined, undefined, "stage-update-0"),
    ).toBeUndefined();
    expect(
      projectDevelopmentStageContext(null, undefined, "stage-update-clear"),
    ).toBeDefined();
    expect(shouldSendProjectDevelopmentStageContext(undefined, "mvp")).toBe(
      false,
    );
  });

  test("creates one stable application entry per selected stage", () => {
    const context = projectDevelopmentStageContext(
      "mvp",
      undefined,
      "stage-update-mvp",
    );
    expect(Object.keys(context ?? {})).toEqual([
      OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY,
    ]);
    expect(context).toMatchObject({
      [OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY]: {
        kind: "application",
        value: expect.stringContaining(
          "Current project development stage: MVP.",
        ),
      },
    });
    expect(
      context?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
    ).toContain("explicit user agreement through the Owner");
    expect(
      context?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
    ).toContain(
      "removing the feature would require edits to unrelated modules",
    );
    expect(
      context?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
    ).toContain(
      "Confirm extra input restrictions with the user through the Owner before implementing them.",
    );
    expect(
      context?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
    ).toContain(
      "Record concrete deferred checks and their impact in MVP_TECH_DEBT.md.",
    );
    expect(
      context?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
    ).toContain("Stage update id: stage-update-mvp.");
    expect(
      projectDevelopmentStageContext("mvp", "mvp", "stage-update-unchanged"),
    ).toBeUndefined();
  });

  test("changes stage and emits an explicit neutral clear fragment", () => {
    const changed = projectDevelopmentStageContext(
      "mmp",
      "mvp",
      "stage-update-mmp",
    );
    expect(
      changed?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
    ).toContain("Current project development stage: MMP.");
    expect(
      changed?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
    ).toContain("supersedes earlier project-stage guidance");

    const cleared = projectDevelopmentStageContext(
      null,
      "mmp",
      "stage-update-clear",
    );
    expect(
      cleared?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
    ).toBe(
      "Current project development stage: Unset. This neutral instruction supersedes earlier project-stage guidance and clears stage guidance only. No project development-stage guidance is active; follow the confirmed task scope and current Owner instructions. Stage update id: stage-update-clear.",
    );
  });

  test("updates the per-thread cache only after accepted fresh starts", () => {
    const cache = new ProjectDevelopmentStageDeliveryCache();
    expect(
      cache.contextForFreshTurnStart({
        threadId: "thread-a",
        current: "mvp",
        stageUpdateId: "coordinator-stage-update-mvp",
      }),
    ).toBeDefined();
    cache.recordAcceptedStart("thread-a", "mvp");
    expect(
      cache.contextForFreshTurnStart({
        threadId: "thread-a",
        current: "mvp",
        stageUpdateId: "caller-id-must-not-be-used",
      }),
    ).toBeUndefined();

    cache.invalidateUncertainStart("thread-a");
    expect(
      cache.contextForFreshTurnStart({
        threadId: "thread-a",
        current: "mvp",
        stageUpdateId: "coordinator-stage-update-retry",
      }),
    ).toBeDefined();
  });

  test("supports a fresh retry stage update and keeps threads isolated", () => {
    const cache = new ProjectDevelopmentStageDeliveryCache();
    cache.recordAcceptedStart("thread-a", "mvp");
    expect(
      cache.contextForFreshTurnStart({
        threadId: "thread-a",
        current: "mmp",
        stageUpdateId: "coordinator-stage-update-retry-payload",
      }),
    ).toBeDefined();
    expect(
      cache.contextForFreshTurnStart({
        threadId: "thread-b",
        current: "mmp",
        stageUpdateId: "coordinator-stage-update-worker",
      }),
    ).toBeDefined();
  });

  test("sends neutral clear only after a configured stage", () => {
    const cache = new ProjectDevelopmentStageDeliveryCache();
    expect(
      cache.contextForFreshTurnStart({
        threadId: "thread-a",
        current: null,
        stageUpdateId: "coordinator-stage-update-clear-first",
      }),
    ).toBeDefined();
    cache.recordAcceptedStart("thread-a", "mmp");
    const cleared = cache.contextForFreshTurnStart({
      threadId: "thread-a",
      current: null,
      stageUpdateId: "coordinator-stage-update-clear-after-stage",
    });
    expect(
      cleared?.[OWNERFLOW_PROJECT_DEVELOPMENT_STAGE_CONTEXT_KEY].value,
    ).toContain("Current project development stage: Unset.");
  });

  test("does not let a late accepted start restore stage after invalidation", () => {
    const cache = new ProjectDevelopmentStageDeliveryCache();
    const generation = cache.captureStart("thread-a");
    cache.invalidateUncertainStart("thread-a");
    expect(cache.recordAcceptedStart("thread-a", "mvp", generation)).toBe(
      false,
    );
    expect(
      cache.contextForFreshTurnStart({
        threadId: "thread-a",
        current: "mvp",
        stageUpdateId: "coordinator-stage-update-after-late-ack",
      }),
    ).toBeDefined();
  });

  test("serializes one project's stage save and releases after preparation", async () => {
    const ordering = new ProjectDevelopmentStageOrdering();
    const first = await ordering.acquire("project-a");
    let secondAcquired = false;
    const secondPromise = ordering.acquire("project-a").then((release) => {
      secondAcquired = true;
      return release;
    });
    await Promise.resolve();
    expect(secondAcquired).toBe(false);
    first();
    const second = await secondPromise;
    expect(secondAcquired).toBe(true);
    second();
    const independent = await ordering.acquire("project-b");
    independent();
  });

  test("cleans ownership when preparation fails before submission", async () => {
    const ordering = new ProjectDevelopmentStageOrdering();
    const release = await ordering.acquire("project-a");
    release();
    const next = await ordering.acquire("project-a");
    next();
  });
});
