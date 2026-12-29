import { expect, test } from "bun:test";
import { serversWithoutLimit } from "./server-idle-timeout";

test("a server without idleTimeout is found by its line; one with a limit, or no server, is not", () => {
  const source = [
    "Bun.serve({ port: 0, fetch });",
    "Bun.serve<Data>({ port: 0, idleTimeout: 30, fetch });",
    "Bun.serve(server);",
    "const text = 'Bun.serve({ port: 0 })'; // Bun.serve({})",
    "export default { port: 3000, fetch: app.fetch };",
  ].join("\n");
  expect(serversWithoutLimit("server.ts", source).lines).toEqual([1, 5]);
});

test("a default export that states the limit, or is no server, is not reported", () => {
  for (const source of [
    "export default { port: 3000, idleTimeout: 10, async fetch() {} };",
    "export default { ...result, websocket };",
    "export default { name: 'notes', run };",
  ])
    expect(serversWithoutLimit("server.ts", source).lines).toEqual([]);
});
