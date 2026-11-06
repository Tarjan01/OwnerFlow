export * from "./server";

import { createCoordinatorServer } from "./server";

async function main(): Promise<void> {
  const handle = await createCoordinatorServer();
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
