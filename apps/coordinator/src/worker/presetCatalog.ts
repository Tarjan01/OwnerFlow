import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  PendingWorkerPresetDraft,
  WorkerPreset,
  WorkerPresetFields,
  WorkerWorkspaceAccess,
} from "@ownerflow/shared";
import { getOwnerFlowDataDir } from "../storage/persistence";
import { readWorkerPresetSeeds } from "./presetSeeds";
import {
  isValidProtocolCompactionTokenLimit,
  validateProtocolCompactionTokenLimit,
} from "@ownerflow/agent-protocol";

interface PersistedWorkerPresetCatalogV1 {
  version: 1;
  presets: WorkerPreset[];
  pendingPresets?: PersistedWorkerPresetDraftV1[];
}

interface PersistedWorkerPresetDraftV1 extends PendingWorkerPresetDraft {
  request: {
    task: string;
    message: string;
    modelChoice: string;
    effortChoice: string;
    systemPrompt: string;
    workspaceAccess: WorkerWorkspaceAccess;
    modelContextWindow?: number;
    modelAutoCompactTokenLimit?: number;
  };
}

export class WorkerPresetCatalogConflictError extends Error {
  constructor(message = "Worker preset changed since it was loaded") {
    super(message);
    this.name = "WorkerPresetCatalogConflictError";
  }
}

export class WorkerPresetNotFoundError extends Error {
  constructor(name: string) {
    super("Worker preset not found: " + name);
    this.name = "WorkerPresetNotFoundError";
  }
}

export class WorkerPresetValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkerPresetValidationError";
  }
}

/** Uniqueness uses trim, Unicode NFC, and locale-independent lowercase. */
function normalizeWorkerPresetName(name: string): string {
  return name.trim().normalize("NFC").toLowerCase();
}

function isWorkspaceAccess(value: unknown): value is WorkerWorkspaceAccess {
  return value === "read-only" || value === "workspace-write";
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function normalizeTokenLimit(
  value: unknown,
  field: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isPositiveInteger(value)) {
    throw new WorkerPresetValidationError(
      "Worker preset " + field + " must be a positive integer",
    );
  }
  return value;
}

function normalizeAutoCompactTokenLimit(value: unknown): number | undefined {
  try {
    return validateProtocolCompactionTokenLimit(value);
  } catch (error) {
    throw new WorkerPresetValidationError(
      error instanceof Error
        ? error.message
        : "modelAutoCompactTokenLimit is invalid",
    );
  }
}

function normalizeOwnerDescription(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new WorkerPresetValidationError(
      "Worker preset ownerDescription must be a string",
    );
  }
  const description = value.trim();
  if (Array.from(description).length > 600) {
    throw new WorkerPresetValidationError(
      "Worker preset ownerDescription must be at most 600 characters",
    );
  }
  return description;
}

function normalizeFields(fields: WorkerPresetFields): WorkerPresetFields {
  const name = fields.name.trim().normalize("NFC");
  const model = fields.model.trim();
  const effort = fields.effort.trim();
  const prompt = fields.prompt.trim();
  const ownerDescription = normalizeOwnerDescription(fields.ownerDescription);
  const modelContextWindow = normalizeTokenLimit(
    fields.modelContextWindow,
    "modelContextWindow",
  );
  const modelAutoCompactTokenLimit = normalizeAutoCompactTokenLimit(
    fields.modelAutoCompactTokenLimit,
  );

  if (!name) {
    throw new WorkerPresetValidationError("Worker preset name is required");
  }
  if (!model) {
    throw new WorkerPresetValidationError("Worker preset model is required");
  }
  if (!effort) {
    throw new WorkerPresetValidationError("Worker preset effort is required");
  }
  if (!prompt) {
    throw new WorkerPresetValidationError("Worker preset prompt is required");
  }
  if (!isWorkspaceAccess(fields.workspaceAccess)) {
    throw new WorkerPresetValidationError(
      "Worker preset workspace access is invalid",
    );
  }
  return {
    name,
    model,
    effort,
    prompt,
    ...(ownerDescription === undefined ? {} : { ownerDescription }),
    workspaceAccess: fields.workspaceAccess,
    ...(modelContextWindow === undefined ? {} : { modelContextWindow }),
    ...(modelAutoCompactTokenLimit === undefined
      ? {}
      : { modelAutoCompactTokenLimit }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function validateCatalog(value: unknown): PersistedWorkerPresetCatalogV1 {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !Array.isArray(value.presets)
  ) {
    throw new WorkerPresetValidationError("Worker preset catalog is invalid");
  }

  const presets = value.presets as Array<unknown>;
  const pendingPresets = Array.isArray(value.pendingPresets)
    ? (value.pendingPresets as Array<unknown>)
    : [];
  const normalizedNames = new Set<string>();
  const recordIds = new Set<string>();
  for (const entry of presets) {
    if (
      !isRecord(entry) ||
      typeof entry.recordId !== "string" ||
      typeof entry.name !== "string" ||
      typeof entry.model !== "string" ||
      typeof entry.effort !== "string" ||
      typeof entry.prompt !== "string" ||
      (entry.ownerDescription !== undefined &&
        typeof entry.ownerDescription !== "string") ||
      !isWorkspaceAccess(entry.workspaceAccess) ||
      (entry.origin !== "seed" && entry.origin !== "custom") ||
      typeof entry.createdAt !== "string" ||
      typeof entry.updatedAt !== "string" ||
      (entry.seedId !== undefined && typeof entry.seedId !== "string") ||
      (entry.modelContextWindow !== undefined &&
        !isPositiveInteger(entry.modelContextWindow))
    ) {
      throw new WorkerPresetValidationError("Worker preset catalog is invalid");
    }
    if (
      !isValidProtocolCompactionTokenLimit(entry.modelAutoCompactTokenLimit)
    ) {
      throw new WorkerPresetValidationError(
        "Worker preset catalog has an invalid modelAutoCompactTokenLimit",
      );
    }
    const normalizedDescription = normalizeOwnerDescription(
      entry.ownerDescription,
    );
    if (normalizedDescription === undefined) {
      delete entry.ownerDescription;
    } else {
      entry.ownerDescription = normalizedDescription;
    }
    const normalizedName = normalizeWorkerPresetName(entry.name);
    if (
      !entry.recordId ||
      recordIds.has(entry.recordId) ||
      !normalizedName ||
      normalizedNames.has(normalizedName)
    ) {
      throw new WorkerPresetValidationError(
        "Worker preset catalog contains duplicate identities or names",
      );
    }
    recordIds.add(entry.recordId);
    normalizedNames.add(normalizedName);
  }

  const pendingIds = new Set<string>();
  for (const entry of pendingPresets) {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "string" ||
      typeof entry.name !== "string" ||
      typeof entry.model !== "string" ||
      typeof entry.effort !== "string" ||
      typeof entry.prompt !== "string" ||
      (entry.ownerDescription !== undefined &&
        typeof entry.ownerDescription !== "string") ||
      !isWorkspaceAccess(entry.workspaceAccess) ||
      typeof entry.createdAt !== "string" ||
      typeof entry.updatedAt !== "string" ||
      !isRecord(entry.request) ||
      typeof entry.request.task !== "string" ||
      typeof entry.request.message !== "string" ||
      typeof entry.request.modelChoice !== "string" ||
      typeof entry.request.effortChoice !== "string" ||
      typeof entry.request.systemPrompt !== "string" ||
      !isWorkspaceAccess(entry.request.workspaceAccess) ||
      (entry.modelContextWindow !== undefined &&
        !isPositiveInteger(entry.modelContextWindow)) ||
      (entry.request.modelContextWindow !== undefined &&
        !isPositiveInteger(entry.request.modelContextWindow))
    ) {
      throw new WorkerPresetValidationError(
        "Worker preset draft catalog is invalid",
      );
    }
    if (
      !isValidProtocolCompactionTokenLimit(entry.modelAutoCompactTokenLimit) ||
      !isValidProtocolCompactionTokenLimit(
        entry.request.modelAutoCompactTokenLimit,
      )
    ) {
      throw new WorkerPresetValidationError(
        "Worker preset draft catalog has an invalid modelAutoCompactTokenLimit",
      );
    }
    const normalizedDescription = normalizeOwnerDescription(
      entry.ownerDescription,
    );
    if (normalizedDescription === undefined) {
      delete entry.ownerDescription;
    } else {
      entry.ownerDescription = normalizedDescription;
    }
    const normalizedName = normalizeWorkerPresetName(entry.name);
    if (
      !entry.id ||
      pendingIds.has(entry.id) ||
      !normalizedName ||
      normalizedNames.has(normalizedName)
    ) {
      throw new WorkerPresetValidationError(
        "Worker preset drafts contain duplicate identities or names",
      );
    }
    pendingIds.add(entry.id);
    normalizedNames.add(normalizedName);
  }

  return {
    version: 1,
    presets: presets as WorkerPreset[],
    pendingPresets: pendingPresets as PersistedWorkerPresetDraftV1[],
  };
}

export class WorkerPresetCatalog {
  private readonly filePath = join(
    getOwnerFlowDataDir(),
    "worker-presets.json",
  );
  private initialization?: Promise<void>;
  private mutationChain: Promise<void> = Promise.resolve();
  private lastTimestampMs = 0;

  constructor(private readonly now: () => Date = () => new Date()) {}

  private nextTimestamp(): string {
    const timestampMs = Math.max(
      this.now().getTime(),
      this.lastTimestampMs + 1,
    );
    this.lastTimestampMs = timestampMs;
    return new Date(timestampMs).toISOString();
  }

  async list(): Promise<WorkerPreset[]> {
    const catalog = await this.readCatalog();
    return [...catalog.presets].sort((left, right) =>
      left.name.localeCompare(right.name),
    );
  }

  async get(name: string): Promise<WorkerPreset | undefined> {
    const catalog = await this.readCatalog();
    return catalog.presets.find((preset) => preset.name === name);
  }

  async getPendingDraft(
    id: string,
  ): Promise<PendingWorkerPresetDraft | undefined> {
    const catalog = await this.readCatalog();
    const draft = (catalog.pendingPresets ?? []).find(
      (entry) => entry.id === id,
    );
    if (!draft) {
      return undefined;
    }
    const { request: _request, ...visibleDraft } = draft;
    return visibleDraft;
  }

  async createPendingDraft(input: {
    id: string;
    fields: WorkerPresetFields;
    request: PersistedWorkerPresetDraftV1["request"];
  }): Promise<PendingWorkerPresetDraft> {
    const fields = normalizeFields(input.fields);
    const requestLimit = normalizeAutoCompactTokenLimit(
      input.request.modelAutoCompactTokenLimit,
    );
    if (!input.id.trim()) {
      throw new WorkerPresetValidationError(
        "Worker preset draft request id is required",
      );
    }
    for (const [name, value] of Object.entries(input.request)) {
      if (typeof value === "string" && !value.trim()) {
        throw new WorkerPresetValidationError(
          "Worker preset draft " + name + " is required",
        );
      }
    }
    return this.mutate((catalog) => {
      const pendingPresets = (catalog.pendingPresets ??= []);
      const existing = pendingPresets.find((entry) => entry.id === input.id);
      if (existing) {
        if (
          existing.name !== fields.name ||
          existing.model !== fields.model ||
          existing.effort !== fields.effort ||
          existing.prompt !== fields.prompt ||
          existing.ownerDescription !== fields.ownerDescription ||
          existing.workspaceAccess !== fields.workspaceAccess ||
          existing.request.task !== input.request.task ||
          existing.request.message !== input.request.message ||
          existing.request.modelChoice !== input.request.modelChoice ||
          existing.request.effortChoice !== input.request.effortChoice ||
          existing.request.systemPrompt !== input.request.systemPrompt ||
          existing.request.workspaceAccess !== input.request.workspaceAccess ||
          existing.request.modelContextWindow !==
            input.request.modelContextWindow ||
          existing.request.modelAutoCompactTokenLimit !== requestLimit
        ) {
          throw new WorkerPresetCatalogConflictError(
            "Worker preset draft request id conflicts with an existing draft",
          );
        }
        const { request: _request, ...visibleDraft } = existing;
        return visibleDraft;
      }
      this.assertNameAvailable(catalog.presets, fields.name);
      if (
        pendingPresets.some(
          (entry) =>
            normalizeWorkerPresetName(entry.name) ===
            normalizeWorkerPresetName(fields.name),
        )
      ) {
        throw new WorkerPresetCatalogConflictError(
          "A Worker preset draft with that name already exists",
        );
      }
      const timestamp = this.nextTimestamp();
      const draft: PersistedWorkerPresetDraftV1 = {
        id: input.id,
        ...fields,
        createdAt: timestamp,
        updatedAt: timestamp,
        request: {
          ...input.request,
          ...(requestLimit === undefined
            ? {}
            : { modelAutoCompactTokenLimit: requestLimit }),
        },
      };
      pendingPresets.push(draft);
      const { request: _request, ...visibleDraft } = draft;
      return visibleDraft;
    });
  }

  async confirmPendingDraft(
    id: string,
    expectedUpdatedAt: string,
  ): Promise<WorkerPreset> {
    return this.mutate((catalog) => {
      const pendingPresets = (catalog.pendingPresets ??= []);
      const index = pendingPresets.findIndex((entry) => entry.id === id);
      const draft = pendingPresets[index];
      if (!draft) {
        throw new WorkerPresetNotFoundError(id);
      }
      if (draft.updatedAt !== expectedUpdatedAt) {
        throw new WorkerPresetCatalogConflictError();
      }
      this.assertNameAvailable(catalog.presets, draft.name);
      const preset: WorkerPreset = {
        recordId: randomUUID(),
        name: draft.name,
        model: draft.model,
        effort: draft.effort,
        prompt: draft.prompt,
        ...(draft.ownerDescription === undefined
          ? {}
          : { ownerDescription: draft.ownerDescription }),
        workspaceAccess: draft.workspaceAccess,
        ...(draft.modelContextWindow === undefined
          ? {}
          : { modelContextWindow: draft.modelContextWindow }),
        ...(draft.modelAutoCompactTokenLimit === undefined
          ? {}
          : { modelAutoCompactTokenLimit: draft.modelAutoCompactTokenLimit }),
        origin: "custom",
        createdAt: draft.createdAt,
        updatedAt: this.nextTimestamp(),
      };
      catalog.presets.push(preset);
      pendingPresets.splice(index, 1);
      return preset;
    });
  }

  async snapshot(): Promise<{
    presets: WorkerPreset[];
    pendingPresets: PendingWorkerPresetDraft[];
    seeds: Array<{ seedId: string; name: string; present: boolean }>;
  }> {
    const catalog = await this.readCatalog();
    const seeds = await readWorkerPresetSeeds(this.nextTimestamp());
    return {
      presets: [...catalog.presets].sort((left, right) =>
        left.name.localeCompare(right.name),
      ),
      pendingPresets: (catalog.pendingPresets ?? []).map(
        ({ request: _request, ...draft }) => draft,
      ),
      seeds: seeds.flatMap((seed) =>
        seed.seedId
          ? [
              {
                seedId: seed.seedId,
                name: seed.name,
                present: catalog.presets.some(
                  (preset) => preset.seedId === seed.seedId,
                ),
              },
            ]
          : [],
      ),
    };
  }

  async create(fields: WorkerPresetFields): Promise<WorkerPreset> {
    const normalized = normalizeFields(fields);
    return this.mutate((catalog) => {
      this.assertNameAvailable(catalog.presets, normalized.name);
      if (
        (catalog.pendingPresets ?? []).some(
          (entry) =>
            normalizeWorkerPresetName(entry.name) ===
            normalizeWorkerPresetName(normalized.name),
        )
      ) {
        throw new WorkerPresetCatalogConflictError(
          "A Worker preset draft with that name already exists",
        );
      }
      const timestamp = this.nextTimestamp();
      const preset: WorkerPreset = {
        recordId: randomUUID(),
        ...normalized,
        origin: "custom",
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      catalog.presets.push(preset);
      return preset;
    });
  }

  async update(
    currentName: string,
    expectedUpdatedAt: string,
    fields: WorkerPresetFields,
  ): Promise<WorkerPreset> {
    const normalized = normalizeFields(fields);
    return this.mutate((catalog) => {
      const index = catalog.presets.findIndex(
        (preset) => preset.name === currentName,
      );
      const current = catalog.presets[index];
      if (!current) {
        throw new WorkerPresetNotFoundError(currentName);
      }
      if (current.updatedAt !== expectedUpdatedAt) {
        throw new WorkerPresetCatalogConflictError();
      }
      this.assertNameAvailable(catalog.presets, normalized.name, currentName);
      if (
        (catalog.pendingPresets ?? []).some(
          (entry) =>
            normalizeWorkerPresetName(entry.name) ===
            normalizeWorkerPresetName(normalized.name),
        )
      ) {
        throw new WorkerPresetCatalogConflictError(
          "A Worker preset draft with that name already exists",
        );
      }
      const preset: WorkerPreset = {
        recordId: current.recordId,
        ...normalized,
        origin: current.origin,
        ...(current.seedId ? { seedId: current.seedId } : {}),
        createdAt: current.createdAt,
        updatedAt: this.nextTimestamp(),
      };
      catalog.presets[index] = preset;
      return preset;
    });
  }

  async delete(name: string, expectedUpdatedAt: string): Promise<WorkerPreset> {
    return this.mutate((catalog) => {
      const index = catalog.presets.findIndex((preset) => preset.name === name);
      const current = catalog.presets[index];
      if (!current) {
        throw new WorkerPresetNotFoundError(name);
      }
      if (current.updatedAt !== expectedUpdatedAt) {
        throw new WorkerPresetCatalogConflictError();
      }
      catalog.presets.splice(index, 1);
      return current;
    });
  }

  async reset(
    seedId: string,
    expectedUpdatedAt?: string,
  ): Promise<WorkerPreset> {
    const seeds = await readWorkerPresetSeeds(this.nextTimestamp());
    const seed = seeds.find((entry) => entry.seedId === seedId);
    if (!seed) {
      throw new WorkerPresetNotFoundError(seedId);
    }
    return this.mutate((catalog) => {
      const currentIndex = catalog.presets.findIndex(
        (preset) => preset.seedId === seedId,
      );
      const current = catalog.presets[currentIndex];
      if (
        (current && current.updatedAt !== expectedUpdatedAt) ||
        (!current && expectedUpdatedAt !== undefined)
      ) {
        throw new WorkerPresetCatalogConflictError();
      }
      this.assertNameAvailable(catalog.presets, seed.name, current?.name);
      if (
        (catalog.pendingPresets ?? []).some(
          (entry) =>
            normalizeWorkerPresetName(entry.name) ===
            normalizeWorkerPresetName(seed.name),
        )
      ) {
        throw new WorkerPresetCatalogConflictError(
          "A Worker preset draft with that name already exists",
        );
      }
      const timestamp = this.nextTimestamp();
      const preset: WorkerPreset = {
        ...seed,
        createdAt: current?.createdAt ?? timestamp,
        updatedAt: timestamp,
      };
      if (currentIndex < 0) {
        catalog.presets.push(preset);
      } else {
        catalog.presets[currentIndex] = preset;
      }
      return preset;
    });
  }

  private assertNameAvailable(
    presets: WorkerPreset[],
    name: string,
    exceptName?: string,
  ): void {
    const normalizedName = normalizeWorkerPresetName(name);
    if (
      presets.some(
        (preset) =>
          preset.name !== exceptName &&
          normalizeWorkerPresetName(preset.name) === normalizedName,
      )
    ) {
      throw new WorkerPresetCatalogConflictError(
        "A Worker preset with that name already exists",
      );
    }
  }

  private async readCatalog(): Promise<PersistedWorkerPresetCatalogV1> {
    await this.ensureInitialized();
    const value = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
    const catalog = validateCatalog(value);
    for (const preset of catalog.presets) {
      const updatedAtMs = Date.parse(preset.updatedAt);
      if (Number.isFinite(updatedAtMs)) {
        this.lastTimestampMs = Math.max(this.lastTimestampMs, updatedAtMs);
      }
    }
    return catalog;
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initialization) {
      this.initialization = this.initialize().catch((error) => {
        this.initialization = undefined;
        throw error;
      });
    }
    await this.initialization;
  }

  private async initialize(): Promise<void> {
    try {
      await readFile(this.filePath, "utf8");
      return;
    } catch (error) {
      if (!isRecord(error) || error.code !== "ENOENT") {
        throw error;
      }
    }

    const timestamp = this.nextTimestamp();
    const catalog: PersistedWorkerPresetCatalogV1 = {
      version: 1,
      presets: await readWorkerPresetSeeds(timestamp),
      pendingPresets: [],
    };
    await this.writeCatalog(catalog);
  }

  private async mutate<T>(
    operation: (catalog: PersistedWorkerPresetCatalogV1) => T,
  ): Promise<T> {
    const mutation = this.mutationChain.then(async () => {
      const catalog = await this.readCatalog();
      const result = operation(catalog);
      await this.writeCatalog(catalog);
      return result;
    });
    this.mutationChain = mutation.then(
      () => undefined,
      () => undefined,
    );
    return mutation;
  }

  private async writeCatalog(
    catalog: PersistedWorkerPresetCatalogV1,
  ): Promise<void> {
    const directory = dirname(this.filePath);
    const temporaryPath = join(
      directory,
      ".worker-presets-" + randomUUID() + ".json",
    );
    await mkdir(directory, { recursive: true });
    await writeFile(temporaryPath, JSON.stringify(catalog, null, 2), "utf8");
    await rename(temporaryPath, this.filePath);
  }
}
