import { expect, test } from "bun:test";
import { assistantAnswerSeconds } from "./assistant";

// Loads the site as the browser tests do: its assets first, then the server.
const { app: server } = await import("./ui/showcase/site.browser-fixture");

test("the web server waits longer than the longest answer of the assistant", async () => {
  // Without a limit of its own Bun closes after 10 seconds without data, and the answer is lost.
  expect(server.idleTimeout).toBeGreaterThan(assistantAnswerSeconds);
  // Bun refuses to start above 255, so start it with the exported values, as the image does.
  const started = Bun.serve({ ...server, port: 0 });
  try {
    const health = await fetch(`http://127.0.0.1:${started.port}/health`);
    expect(health.status).toBe(200);
  } finally {
    await started.stop(true);
  }
});
