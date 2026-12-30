import { fileURLToPath } from "node:url";
import { getApp } from "@k2b/cloud";
import { getCapability } from "../../../packages/cloud/src/_internal/registry";
import { type ExampleAppVersion, exampleAppId } from "./definition";

export type RunningExampleApp = {
  id: string;
  version: ExampleAppVersion;
  baseUrl: string;
  /** Ends the process as an operator does. The app then leaves the directory by itself. */
  stop: () => Promise<void>;
  [Symbol.asyncDispose]: () => Promise<void>;
};

const freePort = async (): Promise<number> => {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = server;
  await server.stop(true);
  if (!port) throw new Error("No free port");
  return port;
};

/**
 * Starts the example app in a process of its own and waits until the directory has it. The test needs a database, NATS and
 * Valkey, and `scripts/fixtures/authorization-preload` when the app shall answer calls. Use `await using`, or call `stop()`.
 * Each app has its own id and its own things, so several can run at the same time.
 */
export const startExampleApp = async (
  version: ExampleAppVersion,
  { id = exampleAppId(), meaning = 1 }: { id?: string; meaning?: number } = {},
): Promise<RunningExampleApp> => {
  const port = await freePort();
  const child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      fileURLToPath(new URL("./server.ts", import.meta.url)),
      JSON.stringify({ id, version, meaning, port }),
    ],
    // The targets of the test, which its preload wrote into the environment after the process had started.
    { env: { ...process.env }, stdout: "pipe", stderr: "pipe" },
  );
  const output = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  let stopped: Promise<void> | undefined;
  const stop = () =>
    (stopped ??= (async () => {
      child.kill("SIGTERM");
      const killed = setTimeout(() => child.kill("SIGKILL"), 20_000);
      const code = await child.exited;
      clearTimeout(killed);
      if (code !== 0) throw new Error(`The example app ${id} did not stop cleanly (${code}):\n${(await output).join("\n")}`);
    })());

  const baseUrl = `http://127.0.0.1:${port}`;
  // The directory has the app a moment before its server answers, and only then it can also stop cleanly.
  const answers = () =>
    fetch(baseUrl).then(
      () => true,
      () => false,
    );
  const deadline = Date.now() + 40_000;
  while (!((await getApp(id)) && (await getCapability(id)) && (await answers()))) {
    if (child.exitCode !== null) throw new Error(`The example app ${id} did not start:\n${(await output).join("\n")}`);
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error(`The example app ${id} did not reach the directory in time:\n${(await output).join("\n")}`);
    }
    await Bun.sleep(50);
  }
  return { id, version, baseUrl, stop, [Symbol.asyncDispose]: stop };
};
