import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

type JsonRecord = Record<string, unknown>;

export interface AppServerClientOptions {
  env?: NodeJS.ProcessEnv;
  traceRawProtocol?: boolean;
}

export interface AppServerHandlers {
  onRequest: (message: JsonRecord) => void;
  onNotification: (message: JsonRecord) => void;
  onProtocolError: (detail: string) => void;
  onStderr?: (chunk: string) => void;
  onTrace?: (entry: {
    direction: "incoming" | "outgoing";
    payload: string;
  }) => void;
  onExit: (info: {
    code: number | null;
    signal: NodeJS.Signals | null;
  }) => void;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface AppServerErrorInfo {
  message: string;
  category?: string;
  upstreamStatus?: number;
  appServerCode?: number;
  additionalDetails?: string;
}

export type AppServerRequestOutcome = "rejected" | "uncertain";

export class AppServerRequestError extends Error {
  readonly info: AppServerErrorInfo;
  readonly requestOutcome: AppServerRequestOutcome;

  constructor(
    info: AppServerErrorInfo,
    requestOutcome: AppServerRequestOutcome = "rejected",
  ) {
    const safeInfo = sanitizeAppServerErrorInfo(
      info,
      "App Server request failed",
    );
    super(safeInfo.message);
    this.name = "AppServerRequestError";
    this.info = safeInfo;
    this.requestOutcome = requestOutcome;
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

function toStringId(id: unknown): string {
  return typeof id === "string" || typeof id === "number" ? String(id) : "";
}

function toError(error: unknown, fallback: string): Error {
  return error instanceof Error ? error : new Error(fallback);
}

function withAppServerErrorMessage(
  error: AppServerRequestError,
  message: string,
): AppServerRequestError {
  return new AppServerRequestError({
    ...error.info,
    message: clipErrorText(message),
  });
}

function withRequestOutcome(
  error: AppServerRequestError,
  requestOutcome: AppServerRequestOutcome,
): AppServerRequestError {
  return new AppServerRequestError(error.info, requestOutcome);
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}

function getRecord(value: unknown): JsonRecord | undefined {
  return isRecord(value) ? value : undefined;
}

function getString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function getFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

const MAX_ERROR_TEXT_LENGTH = 240;
const MAX_ERROR_CATEGORY_LENGTH = 48;
const MAX_ERROR_DETAILS_LENGTH = 96;
const SAFE_DETAIL_KEYS = new Set(["reason", "detail", "description"]);
const SENSITIVE_MULTIWORD_LABEL_PATTERN = String.raw`(?:user(?:[_ -]*message)|prompt(?:[_ -]+body|Body)|reasoning(?:[_ -]+content|Content)|command(?:[_ -]*output)|file(?:[_ -]+contents?|Contents?))`;
const SENSITIVE_LABEL_PATTERN = String.raw`(?:${SENSITIVE_MULTIWORD_LABEL_PATTERN}|prompt|reasoning|body|content)`;
const SENSITIVE_VALUE_LABEL_PATTERN = SENSITIVE_LABEL_PATTERN;
const HEADER_LABEL_PATTERN = String.raw`(?:authorization|cookie|set-cookie|proxy[_ -]?authorization)`;
const PREFIXED_CREDENTIAL_LABEL_PATTERN = String.raw`(?:x[_ -]?api[_ -]?key|x[_ -]?access[_ -]?token|x[_ -]?refresh[_ -]?token|client[_ -]?secret|db[_ -]?password|secret[_ -]?key|api[_ -]?secret)`;
const PREFIXED_HEADER_LABEL_PATTERN = String.raw`(?:${HEADER_LABEL_PATTERN}|${PREFIXED_CREDENTIAL_LABEL_PATTERN})`;
const CREDENTIAL_LABEL_PATTERN = String.raw`(?:api[_ -]?key|access[_ -]?token|refresh[_ -]?token|token|password|secret)`;
const QUOTED_VALUE_PATTERN = String.raw`(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')`;
const SENSITIVE_UNQUOTED_VALUE_PREFIX_PATTERN = String.raw`(?<![\w-])(["']?${SENSITIVE_LABEL_PATTERN}["']?\s*[:=]\s*)(?!${QUOTED_VALUE_PATTERN})`;
const CREDENTIAL_UNQUOTED_VALUE_PREFIX_PATTERN = String.raw`(?<![\w-])(["']?${CREDENTIAL_LABEL_PATTERN}["']?\s*[:=]\s*)(?!${QUOTED_VALUE_PATTERN})`;

function redactQuotedValue(
  _match: string,
  prefix: string,
  quotedValue: string,
): string {
  return (
    prefix + quotedValue[0] + "[redacted]" + quotedValue[quotedValue.length - 1]
  );
}

function clipErrorText(
  value: string,
  maxLength = MAX_ERROR_TEXT_LENGTH,
): string {
  if (maxLength <= 0) {
    return "";
  }
  if (value.length <= maxLength) {
    return value;
  }
  if (maxLength <= 3) {
    return value.slice(0, maxLength);
  }
  return value.slice(0, Math.max(0, maxLength - 3)) + "...";
}

function redactErrorText(value: string): string {
  return value
    .replace(
      new RegExp(
        String.raw`(?<![\w-])(["']?${PREFIXED_HEADER_LABEL_PATTERN}["']?\s*[:=]\s*)(${QUOTED_VALUE_PATTERN})`,
        "gi",
      ),
      redactQuotedValue,
    )
    .replace(
      new RegExp(
        String.raw`(?<![\w-])(["']?${PREFIXED_HEADER_LABEL_PATTERN}["']?\s*[:=]\s*)(?!${QUOTED_VALUE_PATTERN})[\s\S]*$`,
        "gi",
      ),
      "$1[redacted]",
    )
    .replace(
      new RegExp(
        String.raw`(?<![\w-])(["']?OWNERFLOW_MCP_TOKEN["']?\s*[:=]\s*)(${QUOTED_VALUE_PATTERN})`,
        "gi",
      ),
      redactQuotedValue,
    )
    .replace(
      /(?<![\w-])(["']?OWNERFLOW_MCP_TOKEN["']?\s*[:=]\s*)(?!["'])[\s\S]*$/gi,
      "$1[redacted]",
    )
    .replace(
      new RegExp(
        String.raw`(?<![\w-])(["']?${SENSITIVE_VALUE_LABEL_PATTERN}["']?\s*[:=]\s*)(${QUOTED_VALUE_PATTERN})`,
        "gi",
      ),
      redactQuotedValue,
    )
    .replace(
      new RegExp(
        String.raw`(?<![\w-])(["']?${CREDENTIAL_LABEL_PATTERN}["']?\s*[:=]\s*)(${QUOTED_VALUE_PATTERN})`,
        "gi",
      ),
      redactQuotedValue,
    )
    .replace(
      new RegExp(
        String.raw`\bbearer\s+(?!\[redacted\])(${QUOTED_VALUE_PATTERN}|[^\s,;)}\]]+)`,
        "gi",
      ),
      (_match: string, value: string) =>
        value[0] === '"' || value[0] === "'"
          ? "Bearer " + value[0] + "[redacted]" + value[value.length - 1]
          : "Bearer [redacted]",
    )
    .replace(
      /\b(?:sk-[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9_-]{8,}|xox[baprs]-[a-z0-9-]{8,}|eyJ[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}\.[a-z0-9_-]{10,})\b/gi,
      "[redacted]",
    )
    .replace(
      new RegExp(
        String.raw`${CREDENTIAL_UNQUOTED_VALUE_PREFIX_PATTERN}[\s\S]*$`,
        "gi",
      ),
      "$1[redacted]",
    )
    .replace(
      new RegExp(
        String.raw`${SENSITIVE_UNQUOTED_VALUE_PREFIX_PATTERN}[\s\S]*$`,
        "gi",
      ),
      "$1[redacted]",
    );
}

export function redactAppServerErrorText(value: string): string {
  return redactErrorText(value);
}

function safeErrorText(
  value: string,
  maxLength = MAX_ERROR_TEXT_LENGTH,
): string {
  return clipErrorText(redactErrorText(value.trim()), maxLength);
}

function safeErrorCategory(value: unknown): string | undefined {
  const category = getString(value);
  if (!category) {
    return undefined;
  }

  const safe = safeErrorText(category, MAX_ERROR_CATEGORY_LENGTH);
  return safe || undefined;
}

function parseSafeAdditionalDetails(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed
      ? safeErrorText(trimmed, MAX_ERROR_DETAILS_LENGTH)
      : undefined;
  }

  if (typeof value === "boolean") {
    return String(value);
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  const record = getRecord(value);
  if (!record) {
    return undefined;
  }

  const parts = Object.entries(record)
    .filter(([key, entry]) => {
      return (
        SAFE_DETAIL_KEYS.has(key) &&
        (typeof entry === "string" ||
          typeof entry === "boolean" ||
          (typeof entry === "number" && Number.isFinite(entry)))
      );
    })
    .slice(0, 3)
    .map(([key, entry]) => key + ": " + String(entry));
  return parts.length > 0
    ? safeErrorText(parts.join("; "), MAX_ERROR_DETAILS_LENGTH)
    : undefined;
}

function sanitizeAppServerErrorInfo(
  info: AppServerErrorInfo,
  fallback: string,
): AppServerErrorInfo {
  const message = safeErrorText(info.message);
  return {
    message: message || safeErrorText(fallback) || "App Server request failed",
    category: safeErrorCategory(info.category),
    upstreamStatus: getFiniteNumber(info.upstreamStatus),
    appServerCode: getFiniteNumber(info.appServerCode),
    additionalDetails: parseSafeAdditionalDetails(info.additionalDetails),
  };
}

function parseCodexErrorInfo(
  value: unknown,
): Pick<AppServerErrorInfo, "category" | "upstreamStatus"> {
  if (typeof value === "string") {
    return { category: safeErrorCategory(value) };
  }

  const info = getRecord(value);
  if (!info) {
    return {};
  }

  const statusCandidates = [
    getFiniteNumber(info.httpStatusCode),
    getFiniteNumber(info.upstreamStatus),
    getFiniteNumber(info.upstreamHttpStatus),
    getFiniteNumber(info.statusCode),
    getFiniteNumber(info.httpStatus),
  ];
  const directStatus = statusCandidates.find(
    (candidate): candidate is number => typeof candidate === "number",
  );
  const directCategory = getString(info.category) ?? getString(info.type);
  if (directCategory) {
    return {
      category: safeErrorCategory(directCategory),
      upstreamStatus: directStatus,
    };
  }

  for (const [category, details] of Object.entries(info)) {
    const variant = getRecord(details);
    if (!variant) {
      continue;
    }

    return {
      category: safeErrorCategory(category),
      upstreamStatus:
        getFiniteNumber(variant.httpStatusCode) ??
        getFiniteNumber(variant.upstreamStatus) ??
        getFiniteNumber(variant.upstreamHttpStatus) ??
        getFiniteNumber(variant.statusCode) ??
        getFiniteNumber(variant.httpStatus) ??
        directStatus ??
        undefined,
    };
  }

  return { upstreamStatus: directStatus };
}

export function normalizeAppServerError(
  value: unknown,
  fallback = "App Server request failed",
): AppServerRequestError {
  if (value instanceof AppServerRequestError) {
    return new AppServerRequestError(
      sanitizeAppServerErrorInfo(value.info, fallback),
    );
  }

  if (typeof value === "string") {
    const message = safeErrorText(value);
    return new AppServerRequestError({
      message: message ? clipErrorText(message) : fallback,
    });
  }

  if (value instanceof Error) {
    const message = safeErrorText(value.message);
    return new AppServerRequestError({
      message: message ? clipErrorText(message) : fallback,
    });
  }

  const envelope = getRecord(value);
  if (!envelope) {
    return new AppServerRequestError({ message: fallback });
  }

  const root = getRecord(envelope.error) ?? envelope;
  const data = getRecord(root.data);
  const nestedError = getRecord(data?.error);
  const nestedData = getRecord(nestedError?.data);
  const source = nestedError ?? root;
  const codexErrorInfo =
    source.codexErrorInfo ??
    nestedData?.codexErrorInfo ??
    data?.codexErrorInfo ??
    root.codexErrorInfo ??
    envelope.codexErrorInfo;
  const message = [getString(source.message), getString(root.message)]
    .map((candidate) => candidate?.trim())
    .find((candidate): candidate is string => Boolean(candidate));
  const additionalDetails =
    parseSafeAdditionalDetails(source.additionalDetails) ??
    parseSafeAdditionalDetails(nestedData?.additionalDetails) ??
    parseSafeAdditionalDetails(data?.additionalDetails) ??
    parseSafeAdditionalDetails(root.additionalDetails) ??
    parseSafeAdditionalDetails(envelope.additionalDetails);
  const errorInfo = parseCodexErrorInfo(codexErrorInfo);
  const directCategory = safeErrorCategory(envelope.category);
  const directStatus =
    getFiniteNumber(envelope.upstreamStatus) ??
    getFiniteNumber(envelope.httpStatusCode) ??
    getFiniteNumber(envelope.statusCode);
  return new AppServerRequestError({
    message: message ? safeErrorText(message) : safeErrorText(fallback),
    category: errorInfo.category ?? directCategory,
    upstreamStatus: errorInfo.upstreamStatus ?? directStatus,
    appServerCode:
      getFiniteNumber(root.code) ??
      getFiniteNumber(source.code) ??
      getFiniteNumber(envelope.code) ??
      undefined,
    additionalDetails,
  });
}

export function formatAppServerErrorInfo(info: AppServerErrorInfo): string {
  const safe = sanitizeAppServerErrorInfo(info, "App Server request failed");
  const tags = [
    safe.category,
    typeof safe.upstreamStatus === "number"
      ? "HTTP " + String(safe.upstreamStatus)
      : undefined,
    typeof safe.appServerCode === "number"
      ? "RPC code " + String(safe.appServerCode)
      : undefined,
  ].filter((value): value is string => Boolean(value));
  const suffix = tags.length > 0 ? " (" + tags.join(", ") + ")" : "";
  const details = safe.additionalDetails
    ? "; Details: " + safe.additionalDetails
    : "";
  const metadata = suffix + details;
  if (!metadata) {
    return clipErrorText(safe.message);
  }

  const messageLength = Math.max(0, MAX_ERROR_TEXT_LENGTH - metadata.length);
  return clipErrorText(safe.message, messageLength) + metadata;
}

export function formatAppServerError(
  value: unknown,
  fallback = "App Server request failed",
): string {
  return formatAppServerErrorInfo(
    normalizeAppServerError(value, fallback).info,
  );
}

export function getAppServerErrorInfo(
  value: unknown,
  fallback = "App Server request failed",
): AppServerErrorInfo {
  return normalizeAppServerError(value, fallback).info;
}

export class AppServerClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly handlers: AppServerHandlers;
  private readonly traceRawProtocol: boolean;
  private readonly pending = new Map<string, PendingRequest>();
  private requestCounter = 1;
  private stdoutBuffer = "";
  private writeChain = Promise.resolve();
  private closed = false;
  private stopped = false;
  private failure: AppServerRequestError | null = null;
  private stoppedError: AppServerRequestError | null = null;
  private childExited = false;
  private readonly childClosePromise: Promise<void>;
  private resolveChildClose!: () => void;

  constructor(
    handlers: AppServerHandlers,
    options: AppServerClientOptions = {},
  ) {
    this.handlers = handlers;
    this.traceRawProtocol = options.traceRawProtocol ?? false;
    this.childClosePromise = new Promise((resolve) => {
      this.resolveChildClose = resolve;
    });
    this.child = spawn(
      "codex",
      ["app-server", "--stdio", "--disable", "multi_agent"],
      {
        env: options.env ?? process.env,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.handleStdout(chunk));
    this.child.stdout.on("error", (error) => {
      this.handleStreamError("stdout", error);
    });
    this.child.stdout.on("end", () => {
      this.scheduleStdoutEndFailure();
    });
    this.child.stdout.on("close", () => {
      this.scheduleStdoutEndFailure();
    });
    this.child.stderr.on("data", (chunk: string) => {
      // Keep stderr out of JSON-RPC parsing. The Coordinator never exposes it
      // directly in user-visible state.
      this.handlers.onStderr?.(chunk);
    });
    this.child.stderr.on("error", (error) => {
      this.handleStderrError(error);
    });
    this.child.on("exit", (code, signal) => {
      this.childExited = true;
      if (this.stopped) {
        this.closed = true;
        return;
      }

      const reason =
        "App Server exited: code=" + String(code) + " signal=" + String(signal);
      const failure = normalizeAppServerError(reason, "App Server exited");
      this.transitionToFailure(failure, () => {
        this.handlers.onExit({ code, signal });
      });
    });
    this.child.on("error", (error) => {
      this.handleTransportError(error);
    });
    this.child.on("close", () => {
      this.resolveChildClose();
    });
    this.child.stdin.on("error", (error) => {
      this.handleTransportError(error);
    });
  }

  async initialize(params: unknown): Promise<unknown> {
    const response = await this.request("initialize", params);
    await this.notify("initialized");
    return response;
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.closed) {
      return Promise.reject(this.getUnavailableError());
    }

    const id = this.requestCounter++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(String(id), {
        resolve: (value) => resolve(value as T),
        reject,
      });
      void this.write({ id, method, params }).catch((error) => {
        this.rejectPending(
          String(id),
          withRequestOutcome(
            normalizeAppServerError(error, "App Server stdin write failed"),
            "uncertain",
          ),
        );
      });
    });
  }

  notify(method: string, params?: unknown): Promise<void> {
    if (this.closed) {
      return Promise.reject(this.getUnavailableError());
    }

    return this.write(params === undefined ? { method } : { method, params });
  }

  respond(id: string | number, result: unknown): Promise<void> {
    return this.write({ id, result });
  }

  reject(
    id: string | number,
    error: { code: number; message: string; data?: unknown },
  ): Promise<void> {
    return this.write({ id, error });
  }

  stop(): void {
    if (this.stopped) {
      return;
    }

    this.closed = true;
    this.stopped = true;
    if (!this.failure) {
      this.stoppedError = normalizeAppServerError(
        "App Server stopped",
        "App Server stopped",
      );
      this.rejectAllPending(withRequestOutcome(this.stoppedError, "uncertain"));
    }
    this.child.kill();
  }

  waitForExit(): Promise<void> {
    return this.childClosePromise;
  }

  private write(message: JsonRecord): Promise<void> {
    const write = this.writeChain.then(() => this.writeToStdin(message));
    this.writeChain = write.catch(() => undefined);
    return write;
  }

  private writeToStdin(message: JsonRecord): Promise<void> {
    if (this.closed) {
      return Promise.reject(this.getUnavailableError());
    }

    const payload = JSON.stringify(message) + "\n";
    if (this.traceRawProtocol) {
      this.handlers.onTrace?.({
        direction: "outgoing",
        payload: payload.trimEnd(),
      });
    }

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let waitingForDrain = false;

      const cleanup = () => {
        this.child.stdin.off("error", onError);
        if (waitingForDrain) {
          this.child.stdin.off("drain", onDrain);
        }
      };
      const done = (error?: Error | null) => {
        if (settled) {
          return;
        }

        settled = true;
        cleanup();
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      };
      const onError = (error: Error) => done(error);
      const onDrain = () => done();
      const waitForDrain = () => {
        if (waitingForDrain || settled) {
          return;
        }

        waitingForDrain = true;
        this.child.stdin.once("drain", onDrain);
      };
      const callback = (error?: Error | null) => done(error);

      this.child.stdin.once("error", onError);

      try {
        const write = this.child.stdin.write as unknown as (
          chunk: string,
          encoding: BufferEncoding,
          callback: (error?: Error | null) => void,
        ) => boolean | PromiseLike<boolean>;
        const result = write.call(this.child.stdin, payload, "utf8", callback);

        if (isPromiseLike(result)) {
          void result.then(
            (accepted) => {
              if (accepted === false) {
                waitForDrain();
              } else {
                done();
              }
            },
            (error) => done(toError(error, "App Server stdin write failed")),
          );
        } else if (!result) {
          waitForDrain();
        }
      } catch (error) {
        done(toError(error, "App Server stdin write failed"));
      }
    });
  }

  private rejectPending(id: string, error: Error): void {
    const pending = this.pending.get(id);
    if (!pending) {
      return;
    }

    this.pending.delete(id);
    pending.reject(error);
  }

  private rejectAllPending(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
  }

  private handleTransportError(error: Error): void {
    if (this.stopped) {
      return;
    }

    const normalized = normalizeAppServerError(
      error,
      "App Server transport failed",
    );
    const detail = formatAppServerErrorInfo(normalized.info);
    const failure = withAppServerErrorMessage(
      normalized,
      "Protocol error: " + detail,
    );
    this.transitionToFailure(failure, () => {
      this.handlers.onProtocolError(detail);
    });
  }

  private handleStreamError(stream: "stdout", error: Error): void {
    if (this.stopped) {
      return;
    }

    const normalized = normalizeAppServerError(
      error,
      "App Server " + stream + " stream failed",
    );
    const detail = formatAppServerErrorInfo({
      ...normalized.info,
      message:
        "App Server " + stream + " stream error: " + normalized.info.message,
    });
    const failure = withAppServerErrorMessage(
      normalized,
      "Protocol error: " + detail,
    );
    this.transitionToFailure(failure, () => {
      this.handlers.onProtocolError(detail);
    });
  }

  private handleStderrError(error: Error): void {
    if (this.stopped) {
      return;
    }

    const normalized = normalizeAppServerError(
      error,
      "App Server stderr stream failed",
    );
    const detail = formatAppServerErrorInfo({
      ...normalized.info,
      message: "App Server stderr stream error: " + normalized.info.message,
    });
    this.handlers.onStderr?.(detail + "\n");
  }

  private scheduleStdoutEndFailure(): void {
    if (this.stopped || this.childExited || this.failure) {
      return;
    }

    setImmediate(() => {
      if (this.stopped || this.childExited || this.failure) {
        return;
      }

      const detail = "App Server stdout ended";
      const failure = normalizeAppServerError(
        "Protocol error: " + detail,
        "App Server stdout ended",
      );
      this.transitionToFailure(failure, () => {
        this.handlers.onProtocolError(detail);
      });
    });
  }

  private handleStdout(chunk: string): void {
    if (this.closed) {
      return;
    }

    this.stdoutBuffer += chunk;

    let newlineIndex = this.stdoutBuffer.indexOf("\n");
    while (newlineIndex !== -1) {
      if (this.closed) {
        break;
      }

      const line = this.stdoutBuffer.slice(0, newlineIndex).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
      newlineIndex = this.stdoutBuffer.indexOf("\n");

      if (!line) {
        continue;
      }

      let message: unknown;
      try {
        if (this.traceRawProtocol) {
          this.handlers.onTrace?.({ direction: "incoming", payload: line });
        }
        message = JSON.parse(line) as unknown;
      } catch {
        this.reportProtocolError("Malformed app-server JSON");
        continue;
      }

      try {
        this.handleMessage(message);
      } catch (error) {
        this.reportProtocolError(
          error instanceof Error
            ? error.message
            : "App Server message handling failed",
        );
      }
    }
  }

  private handleMessage(message: unknown): void {
    if (this.closed) {
      return;
    }

    if (!isRecord(message) || Array.isArray(message)) {
      this.reportProtocolError("Unsupported app-server message shape");
      return;
    }

    if ("id" in message && ("result" in message || "error" in message)) {
      const id = toStringId(message.id);
      if (!id) {
        this.reportProtocolError("App Server response missing id");
        return;
      }

      const pending = this.pending.get(id);
      if (!pending) {
        this.reportProtocolError("Unexpected app-server response id " + id);
        return;
      }

      this.pending.delete(id);

      if ("error" in message) {
        pending.reject(normalizeAppServerError(message.error));
        return;
      }

      pending.resolve(message.result);
      return;
    }

    if (typeof message.method === "string") {
      if ("id" in message) {
        this.handlers.onRequest(message);
        return;
      }

      this.handlers.onNotification(message);
      return;
    }

    this.reportProtocolError("Unsupported app-server message");
  }

  private reportProtocolError(detail: unknown): void {
    if (this.stopped) {
      return;
    }

    const normalized = normalizeAppServerError(
      detail,
      "App Server protocol failed",
    );
    const failure = withAppServerErrorMessage(
      normalized,
      "Protocol error: " + formatAppServerErrorInfo(normalized.info),
    );
    this.transitionToFailure(failure, () => {
      this.handlers.onProtocolError(formatAppServerErrorInfo(normalized.info));
    });
  }

  private transitionToFailure(
    error: AppServerRequestError,
    notify: () => void,
  ): void {
    if (this.failure || this.stopped) {
      return;
    }

    this.failure = error;
    this.closed = true;
    this.rejectAllPending(withRequestOutcome(error, "uncertain"));
    notify();
  }

  private getUnavailableError(): AppServerRequestError {
    return (
      this.failure ??
      this.stoppedError ??
      normalizeAppServerError("App Server is closed", "App Server is closed")
    );
  }
}
