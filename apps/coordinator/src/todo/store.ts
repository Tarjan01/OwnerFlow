import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  OWNER_TODO_STATUSES,
  type OwnerTodoItem,
  type OwnerTodoOperation,
  type OwnerTodoOperationResult,
  type OwnerTodoStatus,
} from "@ownerflow/shared";
import { TemporaryDocumentStore } from "../storage/temporaryDocuments";

export {
  OWNER_TODO_OPERATIONS,
  OWNER_TODO_STATUSES,
  type OwnerTodoItem,
  type OwnerTodoOperation,
  type OwnerTodoOperationResult,
  type OwnerTodoStatus,
} from "@ownerflow/shared";

export interface OwnerTodoExecutionRequest {
  operation: OwnerTodoOperation;
  projectId: string;
  ownerId: string;
  repoRoot: string;
  worktreePath: string;
  body: Record<string, unknown>;
}

interface PersistedOwnerTodoListV1 {
  version: 1;
  nextId: number;
  items: OwnerTodoItem[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isOwnerTodoStatus(value: unknown): value is OwnerTodoStatus {
  return (
    typeof value === "string" &&
    (OWNER_TODO_STATUSES as readonly string[]).includes(value)
  );
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function isPositiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function failed(
  operation: OwnerTodoOperation,
  message: string,
): OwnerTodoOperationResult {
  return { status: "failed", operation, message };
}

function succeeded(
  operation: OwnerTodoOperation,
  values: Pick<OwnerTodoOperationResult, "id" | "item" | "items">,
): OwnerTodoOperationResult {
  return { status: "succeeded", operation, ...values };
}

function cloneItem(item: OwnerTodoItem): OwnerTodoItem {
  return {
    id: item.id,
    title: item.title,
    status: item.status,
    workers: [...item.workers],
    docs: [...item.docs],
  };
}

function todoItemsEqual(left: OwnerTodoItem, right: OwnerTodoItem): boolean {
  return (
    left.title === right.title &&
    left.status === right.status &&
    left.workers.length === right.workers.length &&
    left.workers.every((worker, index) => worker === right.workers[index]) &&
    left.docs.length === right.docs.length &&
    left.docs.every((doc, index) => doc === right.docs[index])
  );
}

function isWithin(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return (
    path === "" ||
    (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep))
  );
}

function toPosixPath(value: string): string {
  return value.split(sep).join("/");
}

function canonicalDocumentReference(
  value: string,
  input: OwnerTodoExecutionRequest,
  ownerDocumentsPath: string,
): string {
  if (
    value.startsWith("./") ||
    value.startsWith("owner://") ||
    /^@[^/]+\//.test(value)
  ) {
    return value;
  }
  if (!isAbsolute(value)) {
    return value;
  }

  const absolutePath = resolve(value);
  const roots: Array<{ path: string; prefix: string }> = [
    { path: ownerDocumentsPath, prefix: "owner://" },
  ];
  if (resolve(input.worktreePath) !== resolve(input.repoRoot)) {
    const worktreeShortId = input.ownerId.replace(/^owner-/, "");
    roots.push({
      path: input.worktreePath,
      prefix: "@" + worktreeShortId + "/",
    });
  }
  roots.push({ path: input.repoRoot, prefix: "./" });

  for (const root of roots) {
    const absoluteRoot = resolve(root.path);
    if (!isWithin(absoluteRoot, absolutePath)) {
      continue;
    }
    const relativePath = toPosixPath(relative(absoluteRoot, absolutePath));
    return root.prefix + relativePath;
  }

  return value;
}

function parsePersistedTodoList(value: unknown): PersistedOwnerTodoListV1 {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !isPositiveSafeInteger(value.nextId) ||
    !Array.isArray(value.items)
  ) {
    throw new Error("Persisted Owner To-do list is invalid");
  }

  const seenIds = new Set<number>();
  const items: OwnerTodoItem[] = [];
  for (const valueItem of value.items) {
    if (
      !isRecord(valueItem) ||
      !isPositiveSafeInteger(valueItem.id) ||
      typeof valueItem.title !== "string" ||
      !isOwnerTodoStatus(valueItem.status) ||
      !isStringArray(valueItem.workers) ||
      !isStringArray(valueItem.docs) ||
      seenIds.has(valueItem.id)
    ) {
      throw new Error("Persisted Owner To-do item is invalid");
    }
    seenIds.add(valueItem.id);
    items.push({
      id: valueItem.id,
      title: valueItem.title,
      status: valueItem.status,
      workers: [...valueItem.workers],
      docs: [...valueItem.docs],
    });
  }

  const highestId = items.reduce(
    (highest, item) => Math.max(highest, item.id),
    0,
  );
  if (value.nextId <= highestId) {
    throw new Error("Persisted Owner To-do nextId must exceed every item id");
  }

  return { version: 1, nextId: value.nextId, items };
}

export class OwnerTodoStore {
  private readonly pendingByOwner = new Map<string, Promise<void>>();

  constructor(
    private readonly documents: TemporaryDocumentStore = new TemporaryDocumentStore(),
  ) {}

  execute(input: OwnerTodoExecutionRequest): Promise<OwnerTodoOperationResult> {
    const key = JSON.stringify([input.projectId, input.ownerId]);
    return this.withOwnerLock(key, () => this.executeLocked(input));
  }

  private async executeLocked(
    input: OwnerTodoExecutionRequest,
  ): Promise<OwnerTodoOperationResult> {
    try {
      const invalid = this.validateArguments(input.operation, input.body);
      if (invalid) {
        return failed(input.operation, invalid);
      }

      const directory = await this.documents.prepareOwnerDirectory(
        input.projectId,
        input.ownerId,
      );
      const filePath = join(directory, "todo.json");
      const state = await this.read(filePath);
      const body = input.body;

      if (input.operation === "todo_create") {
        if (state.nextId >= Number.MAX_SAFE_INTEGER) {
          return failed(input.operation, "Owner To-do item IDs are exhausted");
        }
        const item: OwnerTodoItem = {
          id: state.nextId,
          title: body.title as string,
          status: (body.status as OwnerTodoStatus | undefined) ?? "pending",
          workers:
            body.workers === undefined ? [] : [...(body.workers as string[])],
          docs: (body.docs === undefined ? [] : (body.docs as string[])).map(
            (path) => canonicalDocumentReference(path, input, directory),
          ),
        };
        state.nextId += 1;
        state.items.push(item);
        await this.write(filePath, directory, state);
        return succeeded(input.operation, { id: item.id });
      }

      if (input.operation === "todo_list") {
        const includeCompleted = body.includeCompleted === true;
        const items = state.items
          .filter((item) => includeCompleted || item.status !== "completed")
          .map(cloneItem);
        return succeeded(input.operation, { items });
      }

      const id = body.id as number;
      const index = state.items.findIndex((item) => item.id === id);
      if (index === -1) {
        return failed(input.operation, "Owner To-do item not found");
      }

      if (input.operation === "todo_read") {
        return succeeded(input.operation, {
          item: cloneItem(state.items[index]!),
        });
      }

      if (input.operation === "todo_delete") {
        state.items.splice(index, 1);
        await this.write(filePath, directory, state);
        return succeeded(input.operation, { id });
      }

      const current = state.items[index]!;
      const updated: OwnerTodoItem = {
        ...current,
        ...(body.title === undefined ? {} : { title: body.title as string }),
        ...(body.status === undefined
          ? {}
          : { status: body.status as OwnerTodoStatus }),
        ...(body.workers === undefined
          ? {}
          : { workers: [...(body.workers as string[])] }),
        ...(body.docs === undefined
          ? {}
          : {
              docs: (body.docs as string[]).map((path) =>
                canonicalDocumentReference(path, input, directory),
              ),
            }),
      };
      if (todoItemsEqual(current, updated)) {
        return failed(
          input.operation,
          "todo_update values are equal to the current item; no changes were written",
        );
      }
      state.items[index] = updated;
      await this.write(filePath, directory, state);
      return succeeded(input.operation, { id });
    } catch (error) {
      return failed(
        input.operation,
        error instanceof Error ? error.message : "Owner To-do operation failed",
      );
    }
  }

  private validateArguments(
    operation: OwnerTodoOperation,
    body: Record<string, unknown>,
  ): string | undefined {
    if (operation === "todo_create") {
      if (typeof body.title !== "string") {
        return "todo_create requires a string title";
      }
      if (body.status !== undefined && !isOwnerTodoStatus(body.status)) {
        return "todo_create status must be pending, in_progress, or completed";
      }
      if (body.workers !== undefined && !isStringArray(body.workers)) {
        return "todo_create workers must be an array of strings";
      }
      if (body.docs !== undefined && !isStringArray(body.docs)) {
        return "todo_create docs must be an array of strings";
      }
      return undefined;
    }
    if (operation === "todo_list") {
      if (
        body.includeCompleted !== undefined &&
        typeof body.includeCompleted !== "boolean"
      ) {
        return "todo_list includeCompleted must be a boolean";
      }
      return undefined;
    }
    if (!isPositiveSafeInteger(body.id)) {
      return operation + " requires a positive integer id";
    }
    if (operation !== "todo_update") {
      return undefined;
    }
    if (
      body.title === undefined &&
      body.status === undefined &&
      body.workers === undefined &&
      body.docs === undefined
    ) {
      return "todo_update requires at least one of title, status, workers, or docs";
    }
    if (body.title !== undefined && typeof body.title !== "string") {
      return "todo_update title must be a string";
    }
    if (body.status !== undefined && !isOwnerTodoStatus(body.status)) {
      return "todo_update status must be pending, in_progress, or completed";
    }
    if (body.workers !== undefined && !isStringArray(body.workers)) {
      return "todo_update workers must be an array of strings";
    }
    if (body.docs !== undefined && !isStringArray(body.docs)) {
      return "todo_update docs must be an array of strings";
    }
    return undefined;
  }

  private async read(filePath: string): Promise<PersistedOwnerTodoListV1> {
    let contents: string;
    try {
      contents = await readFile(filePath, "utf8");
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return { version: 1, nextId: 1, items: [] };
      }
      throw error;
    }
    return parsePersistedTodoList(JSON.parse(contents) as unknown);
  }

  private async write(
    filePath: string,
    directory: string,
    state: PersistedOwnerTodoListV1,
  ): Promise<void> {
    const tempFile = join(directory, ".todo-" + randomUUID() + ".json");
    await writeFile(tempFile, JSON.stringify(state), "utf8");
    await rename(tempFile, filePath);
  }

  private async withOwnerLock<T>(
    key: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = this.pendingByOwner.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolvePromise) => {
      release = resolvePromise;
    });
    this.pendingByOwner.set(key, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.pendingByOwner.get(key) === current) {
        this.pendingByOwner.delete(key);
      }
    }
  }
}
