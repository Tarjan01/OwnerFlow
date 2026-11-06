import { getRecord, type JsonRecord } from "../support/json";

export function getConfigProjects(value: unknown): JsonRecord | undefined {
  const config = getRecord(getRecord(value)?.config);
  return getRecord(config?.projects);
}
