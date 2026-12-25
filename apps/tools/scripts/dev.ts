import { mkdtempSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { lifecycle } from "./lifecycle";
import { isPageAddress, staticFile } from "./static-files";

const help = `Usage: bun apps/tools/scripts/dev.ts [--host 127.0.0.1] [--port 4300]

Builds the tools site and serves it. After a change in apps/tools/src the next page load builds it again.`;
if (Bun.argv.includes("--help")) {
  console.log(help);
  process.exit(0);
}
const option = (name: string, fallback: string) => {
  const at = Bun.argv.indexOf(`--${name}`);
  if (at < 0) return fallback;
  const value = Bun.argv[at + 1];
  if (!value) throw new Error(`--${name} needs a value`);
  return value;
};
const port = Number(option("port", "4300"));
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("--port needs a number from 0 to 65535");

const source = resolve(import.meta.dir, "../src");
let server: Bun.Server<undefined> | undefined;
const { start, unlessStopping } = lifecycle(async () => {
  await server?.stop(true);
  await rm(work, { recursive: true, force: true });
});
// Nothing can interrupt between the listeners above and this line, so the cleanup always finds the folder.
const work = mkdtempSync(join(tmpdir(), "tools-site-dev-"));
// What a build leaves in its temporary folder, also when it is stopped halfway, goes with this one.
const environment = { ...process.env, TMPDIR: work };
let builds = 0;
let current: { folder: string; changed: number; error?: string } | undefined;
let building: Promise<void> | undefined;

const lastChange = async () => {
  const entries = await readdir(source, { recursive: true });
  const times = await Promise.all(
    ["", ...entries].map((entry) =>
      stat(join(source, entry)).then(
        (found) => found.mtimeMs,
        () => 0,
      ),
    ),
  );
  return Math.max(...times);
};

/** Each build is a process of its own, because a process builds its islands only once. */
const build = async (changed: number) => {
  const folder = join(work, String(++builds));
  const run = await start(() =>
    Bun.spawn([process.execPath, join(import.meta.dir, "build.ts"), "--outdir", folder], {
      env: environment,
      stdio: ["ignore", "ignore", "pipe"],
    }),
  );
  const [code, error] = await Promise.all([run.exited, new Response(run.stderr).text()]);
  // a build that was stopped with the script has not failed
  await unlessStopping();
  if (code !== 0) console.error(error);
  const previous = current;
  current = code === 0 ? { folder, changed } : { folder: previous?.folder ?? folder, changed, error };
  if (code === 0 && previous) await rm(previous.folder, { recursive: true, force: true });
};

const refresh = async () => {
  const changed = await lastChange();
  if (current?.changed === changed) return;
  building ??= build(changed).finally(() => {
    building = undefined;
  });
  await building;
};

await refresh();
server = Bun.serve({
  hostname: option("host", "127.0.0.1"),
  port,
  // A build on a busy machine can take longer than the default ten seconds.
  idleTimeout: 120,
  fetch: async (request) => {
    if (isPageAddress(new URL(request.url).pathname)) await refresh();
    else await building;
    if (!current || current.error !== undefined)
      return new Response(`The build failed:\n\n${current?.error}`, {
        status: 500,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    return staticFile(current.folder, request);
  },
});
console.log(`Tools site: ${server.url} (reload the page after a change)`);
