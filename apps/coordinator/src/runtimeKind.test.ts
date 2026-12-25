import { expect, test } from "vitest";
import { coordinatorRuntimeKindFromArguments } from "./runtimeKind";

test("the CLI only selects native Protocol mode with the explicit --native flag", () => {
  expect(coordinatorRuntimeKindFromArguments([])).toBe("app-server");
  expect(coordinatorRuntimeKindFromArguments(["--native"])).toBe("protocol");
  expect(coordinatorRuntimeKindFromArguments(["--other"])).toBe("app-server");
});
