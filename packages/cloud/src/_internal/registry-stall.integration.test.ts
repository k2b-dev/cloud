// biome-ignore assist/source/organizeImports: Resolve test targets before runtime imports.
import {
  connectTestNats,
  natsServers,
  requireDatabaseUrl,
  requireInfraUrl,
  suiteFor,
  testSyncNamespace,
} from "../../../../scripts/fixtures/test-infra";
import { expect, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { createServer, type Socket, connect as tcpConnect } from "node:net";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { createSync } from "@k2b/sync";
import { APP_REGISTRY_CONFIG, CAPABILITY_REGISTRY_CONFIG } from "./registry";

/** Longer than the 5 seconds after which a NATS request fails, so at least one attempt does. */
const STALL_MS = 7_000;
/** Docker kills a container 10 seconds after it asked it to stop. */
const STOP_BUDGET_MS = 5_000;

/** NATS behind a wire that can stop. Nobody reads the sockets meanwhile, as with a broker that hangs. */
const stallableNats = async () => {
  const upstream = new URL(natsServers()[0]!);
  const sockets = new Set<Socket>();
  let held = false;
  let waiting: (() => void)[] = [];
  let holdAt: string | undefined;
  const forward = (run: () => void) => {
    if (held) waiting.push(run);
    else run();
  };
  const hold = () => {
    held = true;
    for (const socket of sockets) socket.pause();
  };
  const server = createServer((client) => {
    const broker = tcpConnect(Number(upstream.port || 4222), upstream.hostname);
    client.on("data", (data) => {
      if (!holdAt || !data.includes(holdAt)) return;
      holdAt = undefined;
      hold();
    });
    for (const [from, to] of [
      [client, broker],
      [broker, client],
    ] as const) {
      sockets.add(from);
      from.on("data", (data) => forward(() => to.write(data)));
      from.on("end", () => forward(() => to.end()));
      from.on("error", () => forward(() => to.end()));
      from.on("close", () => sockets.delete(from));
      if (held) from.pause();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The NATS proxy has no port");
  const drop = () => {
    waiting = [];
    for (const socket of sockets) socket.destroy();
  };
  return {
    url: `nats://127.0.0.1:${address.port}`,
    get held() {
      return held;
    },
    hold,
    get connected() {
      return sockets.size > 0;
    },
    /** Holds from the first client data that contains `text`. */
    holdWhenSending: (text: string) => {
      holdAt = text;
    },
    drop,
    release: () => {
      held = false;
      for (const run of waiting.splice(0)) run();
      for (const socket of sockets) socket.resume();
    },
    close: async () => {
      drop();
      await new Promise((resolve) => server.close(resolve));
    },
  };
};

/**
 * One application process behind its own wire, and a reader of its registry that never stalls. The process starts with
 * its stop signals ignored, which `exec` hands on. As for process 1 of a container, only an application that listens for
 * the signal can then end with status 0.
 */
const startApplication = async (
  id: string,
  prepare?: (nats: Awaited<ReturnType<typeof stallableNats>>) => void,
  { namespace = testSyncNamespace(id), inSetup = false }: { namespace?: string; inSetup?: boolean } = {},
) => {
  const nats = await stallableNats();
  prepare?.(nats);
  // app.start writes a development island build under cwd. Keep it private to the child.
  const directory = mkdtempDisposableSync(new URL("../../node_modules/.registry-stall-", import.meta.url).pathname);
  const child = Bun.spawn({
    cwd: directory.path,
    cmd: [
      ...["sh", "-c", 'trap "" TERM INT; exec "$@"', "sh"],
      ...[process.execPath, "--no-env-file", new URL("./registry-stall.test-fixture.ts", import.meta.url).pathname],
    ],
    env: {
      ...process.env,
      NODE_ENV: "development",
      STALL_APP_ID: id,
      ...(inSetup ? { STALL_IN_SETUP: "1" } : {}),
      DATABASE_URL: requireDatabaseUrl(),
      REDIS_URL: requireInfraUrl("valkey"),
      NATS_SERVERS: nats.url,
      SYNC_NAMESPACE: namespace,
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const lines: string[] = [];
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    for await (const line of createInterface({ input: Readable.from(stream) })) lines.push(line);
  };
  const output = Promise.all([collect(child.stdout), collect(child.stderr)]);
  const connection = await connectTestNats({ ignoreClusterUpdates: true });
  const sync = createSync({ connection, namespace, application: "registry-stall-reader", defaults: { replicas: 1 } });
  const until = async (what: string, met: () => boolean | Promise<boolean>, budgetMs = 30_000) => {
    const deadline = performance.now() + budgetMs;
    while (!(await met())) {
      if (child.exitCode !== null) throw new Error(`The application ended with ${child.exitCode} before "${what}":\n${lines.join("\n")}`);
      if (performance.now() > deadline) throw new Error(`Not within ${budgetMs} ms: "${what}":\n${lines.join("\n")}`);
      await Bun.sleep(20);
    }
  };
  const stop = async () => {
    const signaled = performance.now();
    child.kill("SIGTERM");
    const overdue = setTimeout(() => child.kill("SIGKILL"), STOP_BUDGET_MS);
    const code = await child.exited;
    clearTimeout(overdue);
    await output;
    expect({ code, output: code === 0 ? "" : lines.join("\n") }).toEqual({ code: 0, output: "" });
    expect(performance.now() - signaled).toBeLessThan(STOP_BUDGET_MS);
    const signaledAt = lines.findIndex((line) => line.includes(`Stopping: ${id}`));
    expect(lines.slice(signaledAt)).toEqual([expect.stringContaining(`Stopping: ${id}`)]);
  };
  return {
    nats,
    child,
    lines,
    namespace,
    until,
    stop,
    count: (text: string) => lines.filter((line) => line.includes(text)).length,
    /** Lets the start hook return, so the application registers next. */
    proceed: () => {
      child.stdin.write("\n");
      child.stdin.flush();
    },
    url: () => {
      const listening = lines.find((line) => line.startsWith('{"event":"listening"'));
      return listening && (JSON.parse(listening).url as string);
    },
    keys: async () => {
      const apps = await sync.ephemeral(APP_REGISTRY_CONFIG).snapshot();
      const capabilities = await sync.ephemeral(CAPABILITY_REGISTRY_CONFIG).snapshot();
      return [...apps.entries, ...capabilities.entries].map(({ key }) => key.replace(/^instances\/.*/, "instances/*")).sort();
    },
    async [Symbol.asyncDispose]() {
      if (child.exitCode === null) child.kill("SIGKILL");
      await child.exited;
      await output;
      await nats.close();
      await connection.close();
      directory[Symbol.dispose]();
    },
  };
};

const RETRY = "The app registry did not answer; trying again";
const registered = (id: string) => [`apps/${id}`, `capabilities/${id}`, "instances/*"];
/** The first bytes that only the registry entry of the app, or of its capabilities, has. */
const APP_ENTRY = '"baseUrl":"http';
const CAPABILITY_ENTRY = '"manifest":{';

/** The entries once they are as expected, or after ten seconds. */
const settledKeys = async (app: Awaited<ReturnType<typeof startApplication>>, expected: string[]) => {
  const deadline = performance.now() + 10_000;
  while ((await app.keys()).join() !== expected.join() && performance.now() < deadline) await Bun.sleep(100);
  return app.keys();
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("a registry that does not answer", () => {
  test.concurrent("delays the first registration, keeps the app not ready meanwhile, and does not end the running app", async () => {
    const id = "stall-registration";
    await using app = await startApplication(id);
    await app.until("start hook", () => app.count("before-registration") === 1);
    app.nats.hold();
    app.proceed();
    await Bun.sleep(STALL_MS);
    // Nothing listens yet, so a health check fails, and the gateway knows no route to it.
    expect(app.url()).toBeUndefined();
    expect(await app.keys()).toEqual(["instances/*"]);
    expect(app.count(RETRY)).toBe(1);
    app.nats.release();
    await app.until("listening", () => app.url() !== undefined);
    expect(await app.keys()).toEqual(registered(id));
    expect((await fetch(`${app.url()}_cloud/ready`)).status).toBe(200);

    // The running app loses its watch as well as every answer.
    app.nats.drop();
    app.nats.hold();
    await app.until("failed watch", () => app.count("Registry watcher failed; restarting") > 0);
    expect((await fetch(`${app.url()}_cloud/ready`)).status).toBe(200);
    app.nats.release();
    app.child.kill("SIGTERM");
    expect(await app.child.exited).toBe(0);
    expect(await app.keys()).toEqual([]);
  }, 60_000);

  test.concurrent("delays the first read of the registered apps", async () => {
    const id = "stall-watch";
    await using app = await startApplication(id, (nats) => nats.holdWhenSending("$JS.API.STREAM.INFO.KV_"));
    await app.until("held", () => app.nats.held);
    await app.until("failed attempt", () => app.count(RETRY) === 1);
    expect(app.count("before-registration")).toBe(0);
    app.nats.release();
    await app.until("start hook", () => app.count("before-registration") === 1);
    app.proceed();
    await app.until("listening", () => app.url() !== undefined);
    expect(await app.keys()).toEqual(registered(id));
  }, 60_000);

  test.concurrent("does not keep an app from stopping that has never reached NATS", async () => {
    await using app = await startApplication("stall-connect", (nats) => nats.hold());
    await app.until("first connection", () => app.nats.connected);
    await app.stop();
    app.nats.release();
    expect(await app.keys()).toEqual([]);
  }, 60_000);

  for (const during of ["its setup", "the release of the setup lock"])
    test.concurrent(`does not keep an app from stopping during ${during}`, async () => {
      const lock = during !== "its setup";
      await using app = await startApplication(`stall-setup-${lock ? "lock" : "hook"}`, undefined, { inSetup: true });
      await app.until("setup", () => app.count("in-setup") === 1);
      app.nats.hold();
      if (lock) {
        app.proceed();
        // fixed wait: nothing shows from outside that the request for the lock waits for its answer.
        await Bun.sleep(500);
      }
      await app.stop();
      // Nothing that was left behind in the connection may register the ended process.
      app.nats.release();
      // fixed wait: an absent entry has no event; NATS applies the held requests within milliseconds.
      await Bun.sleep(1_000);
      expect(await app.keys()).toEqual([]);
    }, 60_000);

  test.concurrent("lets an app stop during its start hook while the registry answers", async () => {
    await using app = await startApplication("stall-hook");
    await app.until("start hook", () => app.count("before-registration") === 1);
    await app.stop();
    expect(await settledKeys(app, [])).toEqual([]);
  }, 60_000);

  test.concurrent("does not keep an app from stopping at once, and no entry appears afterwards", async () => {
    await using app = await startApplication("stall-stop");
    await app.until("start hook", () => app.count("before-registration") === 1);
    app.nats.hold();
    app.proceed();
    await app.until("failed attempt", () => app.count(RETRY) === 1);
    await app.stop();
    // The broker continues with what the ended process had sent.
    app.nats.release();
    expect(await settledKeys(app, [])).toEqual([]);
  }, 60_000);

  for (const [what, text] of [
    ["capabilities", CAPABILITY_ENTRY],
    ["app", APP_ENTRY],
  ] as const)
    test.concurrent(`removes the instance of an app that stops without an answer after it has sent its ${what} entry`, async () => {
      const id = `stall-sent-${what}`;
      const sent = what === "app" ? [`apps/${id}`, `capabilities/${id}`] : [`capabilities/${id}`];
      await using app = await startApplication(id, (nats) => nats.holdWhenSending(text));
      await app.until("start hook", () => app.count("before-registration") === 1);
      app.proceed();
      await app.until("held", () => app.nats.held);
      await app.stop();
      app.nats.release();
      expect(app.url()).toBeUndefined();
      // Nobody could say whether another instance needs the shared entries, so their lease ends them.
      expect(await settledKeys(app, sent)).toEqual(sent);
    }, 60_000);

  for (const answers of [false, true])
    test.concurrent(`never takes the entries of an instance that joined later, with the registry ${answers ? "answering again" : "still silent"}`, async () => {
      const id = `stall-replica-${answers ? "answers" : "silent"}`;
      await using waiting = await startApplication(id, (nats) => nats.holdWhenSending(APP_ENTRY));
      await waiting.until("start hook", () => waiting.count("before-registration") === 1);
      waiting.proceed();
      await waiting.until("held", () => waiting.nats.held);
      // The first instance was alone as it joined, and hears nothing of the second one.
      await using healthy = await startApplication(id, undefined, { namespace: waiting.namespace });
      healthy.proceed();
      await healthy.until("listening", () => healthy.url() !== undefined);
      const failed = waiting.count(RETRY);
      await waiting.until("another failed attempt", () => waiting.count(RETRY) > failed);

      if (answers) waiting.nats.release();
      const stopped = waiting.stop().then(() => waiting.nats.release());
      const seen = new Set<string>();
      const until = performance.now() + 8_000;
      while (performance.now() < until) {
        for (const key of [`apps/${id}`, `capabilities/${id}`]) if (!(await healthy.keys()).includes(key)) seen.add(`${key} was gone`);
        await Bun.sleep(50);
      }
      await stopped;
      expect([...seen]).toEqual([]);
      expect(await healthy.keys()).toEqual(registered(id));
    }, 90_000);
});
