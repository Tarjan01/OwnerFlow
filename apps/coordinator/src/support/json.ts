export type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null;
}

export function getString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function getBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function getArray(value: unknown): Array<unknown> | undefined {
  return Array.isArray(value) ? value : undefined;
}

export function getRecord(value: unknown): JsonRecord | undefined {
  return isRecord(value) ? value : undefined;
}

export function sameJsonValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function getNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

export function getRequestIdValue(value: unknown): string | number | undefined {
  return typeof value === "string" || typeof value === "number"
    ? value
    : undefined;
}

export function clipText(value: string, maxLength = 240): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

export function normalizeRequestId(value: unknown): string | undefined {
  const requestId = getRequestIdValue(value);
  return requestId === undefined ? undefined : String(requestId);
}
