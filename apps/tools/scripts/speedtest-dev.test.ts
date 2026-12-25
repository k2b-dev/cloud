import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const reserve = (port: number) => Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response() });
const freePort = async () => {
  const reservation = reserve(0);
  const port = reservation.port!;
  await reservation.stop(true);
  return port;
};

const until = async (condition: () => boolean | Promise<boolean>, what: string) => {
  const end = Date.now() + 60_000;
  while (!(await condition())) {
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await Bun.sleep(5);
  }
};

type Run = { printed: () => string; folders: () => Promise<string[]> };

/** Starts the script, presses Ctrl+C once `ready` holds, and checks that no process, port or folder is left. */
const interrupt = async (options: string[], ready: (run: Run) => boolean | Promise<boolean>) => {
  const temporary = await mkdtemp(join(tmpdir(), "speedtest-dev-test-"));
  const ports = [await freePort(), await freePort()];
  // a process group of its own, which Ctrl+C in a terminal reaches as a whole
  const script = Bun.spawn(
    [process.execPath, join(import.meta.dir, "speedtest-dev.ts"), "--port", `${ports[0]}`, "--speedtest-port", `${ports[1]}`, ...options],
    { env: { ...Bun.env, TMPDIR: temporary }, stdout: "pipe", stderr: "inherit", detached: true },
  );
  let printed = "";
  const reading = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of script.stdout) printed += decoder.decode(chunk, { stream: true });
  })();
  const alive = () => {
    try {
      return process.kill(-script.pid, 0);
    } catch {
      return false;
    }
  };
  const folders = async () => (await readdir(temporary, { recursive: true })).filter((path) => /(^|\/)tools-[^/]*$/.test(path));
  try {
    await until(async () => {
      if (!alive()) throw new Error(`The script ended early: ${printed}`);
      return ready({ printed: () => printed, folders });
    }, "the moment to interrupt");
    process.kill(-script.pid, "SIGINT");
    await until(() => !alive(), `processes are left after Ctrl+C: ${printed}`);
    await reading;
    for (const port of ports) await reserve(port).stop(true);
    expect(await folders()).toEqual([]);
    return printed;
  } finally {
    if (alive()) process.kill(-script.pid, "SIGKILL");
    await rm(temporary, { recursive: true, force: true });
  }
};

// folders come and go while the script works, so a listing that fails is tried again
const folder = (start: string) => (run: Run) =>
  run.folders().then(
    (paths) => paths.some((path) => path.split("/").at(-1)!.startsWith(start)),
    () => false,
  );
const printed = (text: string) => (run: Run) => run.printed().includes(text);

test("Ctrl+C on the measurement server alone starts no site", async () => {
  expect(await interrupt(["--server-only"], printed("Measurement server:"))).not.toContain("Tools site:");
}, 120_000);

for (const [moment, ready] of [
  ["while the server is built", folder("tools-speedtest-")],
  ["when the server is ready", printed("Measurement server:")],
  ["while the site is built", folder("tools-site-dev-")],
  ["when the site is ready", printed("Tools site:")],
] as const)
  test(`Ctrl+C ${moment} leaves nothing behind`, async () => {
    await interrupt([], ready);
  }, 120_000);
