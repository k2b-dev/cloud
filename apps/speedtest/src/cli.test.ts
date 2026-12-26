import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { createSpeedtestHandler } from "./server";

/** The script as a person runs it, with its two streams apart, as a file or a pipe gets them. */
const run = async (...args: string[]) => {
  const child = Bun.spawn(["bun", resolve(import.meta.dir, "cli.ts"), ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code, stdout, stderr };
};

test("the script prints readable lines, JSON only with --json, and its progress stays on stderr", async () => {
  // loopback is faster than the default bandwidth budget, which would end the test
  const handler = createSpeedtestHandler({ maxActive: 10, maxPeers: 4, capacityMbps: 1_000_000 });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => handler(request, "127.0.0.1") });
  try {
    const url = `http://127.0.0.1:${server.port}`;
    // one after the other: a source address measures one test at a time
    const plain = await run("--server", url, "--locale", "de");
    expect({ code: plain.code, stderr: plain.code ? plain.stderr : "" }).toEqual({ code: 0, stderr: "" });
    expect(plain.stdout).toMatch(
      /^Ping: {14}\S+ ms \(Jitter \S+ ms\)\nDownload: {10}\S+ Mbit\/s( \(nicht stabil\))?\nUpload: {12}\S+ Mbit\/s( \(nicht stabil\))?\nLatenz unter Last: (\S+ ms|—)\n$/,
    );
    expect(plain.stderr).toMatch(/noch <\d+ s\n/);
    expect(plain.stderr).not.toContain("\x1b");
    const json = await run("--server", url, "--json");
    expect({ code: json.code, stderr: json.code ? json.stderr : "" }).toEqual({ code: 0, stderr: "" });
    expect(Object.keys(JSON.parse(json.stdout))).toEqual([
      "server",
      "mode",
      "timestamp",
      "duration_ms",
      "ping_ms",
      "jitter_ms",
      "download_mbps",
      "upload_mbps",
      "loaded_latency_ms",
      "download_bytes",
      "upload_bytes",
      "stable",
    ]);
    expect(json.stderr).toMatch(/<\d+s left\n/);
  } finally {
    await server.stop(true);
  }
}, 60_000);

test("a script that cannot measure says why on stderr and prints no result", async () => {
  const failed = await run("--server", "http://127.0.0.1:1");
  expect(failed.code).toBe(1);
  expect(failed.stdout).toBe("");
  expect(failed.stderr).not.toBe("");
});
