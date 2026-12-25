import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { speedtestServer } from "./server";

const server = "https://speedtest.example.org";
let folder: string;

const build = async (name: string, address: string) => {
  const outdir = join(folder, name);
  const run = Bun.spawn([process.execPath, resolve(import.meta.dir, "../../../scripts/build.ts"), "--outdir", outdir], {
    env: { ...process.env, TOOLS_SPEEDTEST_SERVER: address },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const [code, error] = await Promise.all([run.exited, new Response(run.stderr).text()]);
  return { code, error, outdir };
};
/** What the policy of every page lets its scripts contact. */
const connections = async (outdir: string) => {
  const pages: Record<string, string | undefined> = {};
  for (const file of new Bun.Glob("**/*.html").scanSync(outdir))
    pages[file] = /connect-src ([^;"]+)/.exec(await Bun.file(join(outdir, file)).text())?.[1];
  return pages;
};

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "tools-site-speedtest-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

test("the address of the server is an origin, over https or on this computer", () => {
  expect(speedtestServer(undefined)).toBeUndefined();
  expect(speedtestServer("  ")).toBeUndefined();
  expect(speedtestServer("https://speedtest.example.org/")).toBe(server);
  expect(speedtestServer("http://127.0.0.1:8080")).toBe("http://127.0.0.1:8080");
  for (const address of [
    "speedtest.example.org",
    "http://speedtest.example.org",
    "https://speedtest.example.org/measure",
    "https://user:password@speedtest.example.org",
    "https://speedtest.example.org?a=b",
    "https://*.example.org",
    "https://a;b.example.org",
    "http://[::1]:8080",
  ])
    expect(() => speedtestServer(address), address).toThrow("TOOLS_SPEEDTEST_SERVER");
});

test("only the page of the speed test may contact the server, and every other page nobody", async () => {
  const { code, error, outdir } = await build("with", server);
  expect(code, error).toBe(0);
  const pages = await connections(outdir);
  expect(Object.keys(pages).length).toBeGreaterThan(8);
  for (const [file, allowed] of Object.entries(pages)) expect(allowed, file).toBe(/^(?:de|en)\/speedtest\//.test(file) ? server : "'none'");
}, 60_000);

test("without a server the site builds and no page may contact one", async () => {
  const { code, error, outdir } = await build("without", "");
  expect(code, error).toBe(0);
  for (const [file, allowed] of Object.entries(await connections(outdir))) expect(allowed, file).toBe("'none'");
}, 60_000);

test("a wrong address stops the build and says why", async () => {
  const { code, error } = await build("wrong", "https://speedtest.example.org/measure");
  expect(code).not.toBe(0);
  expect(error).toContain("TOOLS_SPEEDTEST_SERVER must be an origin");
}, 60_000);
