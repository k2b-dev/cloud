import { afterEach, expect, spyOn, test } from "bun:test";
import { app } from "../config";

const spies: { mockRestore: () => void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

// A settings read that fails once, for example while the database restarts, must not answer every later query in the
// process with the same failure: the snapshot keeps only a read that succeeded.
test("a failed settings read is read again on the next call, a successful one is kept", async () => {
  const { getQuerySettings } = await import(`./query-settings.ts?retry-${crypto.randomUUID()}`);
  const values = {
    "grids.base_bytes": 0,
    "grids.retained_bytes": 0,
    "grids.max_file_size_mb": 0,
    "grids.query_pool_size": 8,
    "grids.query_concurrency": 0,
    "grids.query_queue_limit": 50,
    "grids.query_queue_timeout_ms": 2_000,
  };
  let failures = 1;
  const get = spyOn(app.settings, "get").mockImplementation(async <K extends keyof typeof values>(key: K) => {
    if (failures > 0) {
      failures -= 1;
      throw new Error("database unavailable");
    }
    return values[key];
  });
  spies.push(get);

  await expect(getQuerySettings()).rejects.toThrow("database unavailable");
  const settings = { poolSize: 8, concurrency: 8, queueLimit: 50, queueTimeoutMs: 2_000 };
  expect(await getQuerySettings()).toEqual(settings);
  const reads = get.mock.calls.length;
  expect(await getQuerySettings()).toEqual(settings);
  expect(get.mock.calls.length).toBe(reads);
});
