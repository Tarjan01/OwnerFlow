import { randomInt } from "node:crypto";

const WORKER_NAME_POOL = [
  "Alice",
  "Amelia",
  "Arthur",
  "Benjamin",
  "Caleb",
  "Charlotte",
  "Chloe",
  "Daniel",
  "Eleanor",
  "Elijah",
  "Ella",
  "Emily",
  "Ethan",
  "Evelyn",
  "Felix",
  "Finn",
  "Grace",
  "Hannah",
  "Henry",
  "Isabella",
  "Jack",
  "James",
  "Liam",
  "Lily",
  "Lucas",
  "Mia",
  "Noah",
  "Oliver",
  "Olivia",
  "Oscar",
  "Ruby",
  "Samuel",
  "Sophia",
  "Theodore",
  "Thomas",
  "Violet",
  "William",
  "Zoe",
] as const;

export function chooseWorkerName(isTaken: (name: string) => boolean): string {
  const available = WORKER_NAME_POOL.filter((name) => !isTaken(name));
  if (available.length === 0) {
    throw new Error("Worker name pool is exhausted for this Owner");
  }
  return available[randomInt(available.length)]!;
}
