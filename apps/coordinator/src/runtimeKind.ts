export type CoordinatorRuntimeKind = "app-server" | "protocol";

export function coordinatorRuntimeKindFromArguments(
  args: readonly string[],
): CoordinatorRuntimeKind {
  return args.includes("--native") ? "protocol" : "app-server";
}
