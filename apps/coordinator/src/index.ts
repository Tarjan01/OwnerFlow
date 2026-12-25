export * from "./server";

import { createCoordinatorServer } from "./server";
import { coordinatorRuntimeKindFromArguments } from "./runtimeKind";

async function main(): Promise<void> {
  const handle = await createCoordinatorServer({
    runtimeKind: coordinatorRuntimeKindFromArguments(process.argv.slice(2)),
  });
  console.log("OwnerFlow Coordinator listening on " + handle.url);

  const shutdown = async () => {
    await handle.close();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown();
  });

  process.on("SIGTERM", () => {
    void shutdown();
  });
}

void main();
