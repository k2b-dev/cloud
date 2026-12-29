import { afterEach, expect, spyOn, test } from "bun:test";
import { download } from "./download";

const TEXT = "a public file";
const sha256 = new Bun.CryptoHasher("sha256").update(TEXT).digest("hex");
const quick = { pause: 0 };
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A server that gives these answers in turn, and the last one from then on. */
const serve = (...answers: (() => Response | Promise<Response>)[]) => {
  const seen = { requests: 0, url: "", log: [] as string[] };
  const server = Bun.serve({ port: 0, fetch: () => answers[Math.min(seen.requests++, answers.length - 1)]!() });
  seen.url = server.url.href;
  const warn = spyOn(console, "warn").mockImplementation((line: string) => void seen.log.push(line));
  cleanups.push(
    () => server.stop(true),
    () => warn.mockRestore(),
  );
  return seen;
};
const file = () => new Response(TEXT);
const status = (code: number) => () => new Response("", { status: code });

test("a server that is busy at first gets another try, and the log says why", async () => {
  const seen = serve(status(503), status(429), file);
  expect(new TextDecoder().decode(await download({ url: seen.url, sha256 }, quick))).toBe(TEXT);
  expect(seen.log).toEqual([`Try 1 of 3 failed: ${seen.url}: 503`, `Try 2 of 3 failed: ${seen.url}: 429`]);
});

test("a server that does not answer in time gets another try", async () => {
  const seen = serve(() => new Promise<Response>(() => {}), file);
  expect(await download({ url: seen.url, sha256 }, { ...quick, timeout: 500 })).toHaveLength(TEXT.length);
  expect(seen.log).toEqual([expect.stringContaining("timed out")]);
});

test("a broken connection fails after three tries", async () => {
  const seen = serve(file);
  await cleanups.shift()!();
  await expect(download({ url: seen.url, sha256 }, quick)).rejects.toThrow("Try 3 of 3 failed");
  expect(seen.log).toHaveLength(2);
});

test("a missing file and a wrong hash fail at once", async () => {
  const missing = serve(status(404), file);
  await expect(download({ url: missing.url, sha256 }, quick)).rejects.toThrow(`Download failed: ${missing.url}: 404`);
  const changed = serve(() => new Response("another file"), file);
  await expect(download({ url: changed.url, sha256 }, quick)).rejects.toThrow("no longer matches the pinned SHA-256");
  expect([missing.requests, changed.requests]).toEqual([1, 1]);
});
