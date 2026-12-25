import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ensureUi } from "./build";

const help = `Usage: bun apps/tools/scripts/speedtest-dev.ts [--host 127.0.0.1] [--port 4300] [--speedtest-port 8080] [--server-only]

Starts a measurement server of @k2b/speedtest on this computer and the tools site that measures against it.
Ctrl+C stops both. --server-only starts only the server, for a site that is running already.`;
if (Bun.argv.includes("--help")) {
  console.log(help);
  process.exit(0);
}
const flag = Bun.argv.indexOf("--speedtest-port");
const port = flag < 0 ? 8080 : Number(Bun.argv[flag + 1]);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("--speedtest-port needs a number from 1 to 65535");
const serverOnly = Bun.argv.includes("--server-only");
// Every other option is the site's: `--host` and `--port`.
const siteOptions = Bun.argv
  .slice(2)
  .filter((value, at, all) => !["--speedtest-port", "--server-only"].includes(value) && all[at - 1] !== "--speedtest-port");

const address = `http://127.0.0.1:${port}`;
const work = await mkdtemp(join(tmpdir(), "tools-speedtest-"));
const children: Bun.Subprocess[] = [];
let stopping = false;
const stop = async (code: number) => {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  await Promise.all(children.map((child) => child.exited));
  await rm(work, { recursive: true, force: true });
  process.exit(code);
};
process.on("SIGINT", () => void stop(0));
process.on("SIGTERM", () => void stop(0));

// The server as it is released: built once, with the script that its terminal command downloads.
await ensureUi();
const build = Bun.spawn([process.execPath, resolve(import.meta.dir, "../../speedtest/scripts/build.ts"), "--outdir", work], {
  stdio: ["ignore", "ignore", "inherit"],
});
children.push(build);
if ((await build.exited) !== 0) await stop(1);

const server = Bun.spawn([process.execPath, join(work, "server.js")], {
  env: {
    ...process.env,
    SPEEDTEST_HOST: "127.0.0.1",
    SPEEDTEST_PORT: String(port),
    SPEEDTEST_PUBLIC_URL: address,
    SPEEDTEST_UDP_PORT: "",
    // A browser on the same computer is faster than the budget for a real line allows.
    SPEEDTEST_CAPACITY_MBPS: "1000000",
    SPEEDTEST_TEST_MBPS: "1000000",
  },
  stdio: ["ignore", "pipe", "inherit"],
});
children.push(server);
const output = server.stdout.getReader();
const ready = await output.read();
if (ready.done) {
  console.error(`The measurement server did not start. Is port ${port} free? --speedtest-port takes another one.`);
  await stop(1);
}
console.log(`Measurement server: ${address} (process ${server.pid})`);
void (async () => {
  while (!(await output.read()).done);
})();

if (serverOnly) {
  await server.exited;
  await stop(server.exitCode ?? 0);
}

const site = Bun.spawn([process.execPath, join(import.meta.dir, "dev.ts"), ...siteOptions], {
  env: { ...process.env, TOOLS_SPEEDTEST_SERVER: address },
  stdio: ["ignore", "inherit", "inherit"],
});
children.push(site);
// A stopped server leaves the site running, to see what the page says without one.
void server.exited.then(() => {
  if (!stopping) console.log(`The measurement server stopped. Start it again with --server-only --speedtest-port ${port}.`);
});
await stop(await site.exited);
