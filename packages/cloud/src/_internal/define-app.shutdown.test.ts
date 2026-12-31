import { expect, test } from "bun:test";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { HTTP_DRAIN_TIMEOUT_MS } from "./http-drain";

/** Far below the drain limit, with room for a busy machine. */
const SHUTDOWN_BUDGET_MS = HTTP_DRAIN_TIMEOUT_MS / 3;

test("SIGTERM closes every open socket with 1012, lets a running request finish, and exits without the drain limit", async () => {
  const child = Bun.spawn({
    cmd: [process.execPath, "--no-env-file", new URL("./define-app.shutdown.test-fixture.ts", import.meta.url).pathname],
    env: { ...process.env, NODE_ENV: "production" },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const events: { event: string; url?: string; status?: number }[] = [];
  const output = (async () => {
    for await (const line of createInterface({ input: Readable.from(child.stdout) })) {
      if (line.startsWith('{"event":')) events.push(JSON.parse(line));
    }
  })();
  const errors = new Response(child.stderr).text();
  const until = async (name: string, budgetMs = 20_000) => {
    const deadline = performance.now() + budgetMs;
    while (!events.some(({ event }) => event === name)) {
      if (child.exitCode !== null) throw new Error(`The application stopped before "${name}": ${await errors}`);
      if (performance.now() > deadline) throw new Error(`The application did not report "${name}" in ${budgetMs} ms`);
      await Bun.sleep(5);
    }
    return events.find(({ event }) => event === name)!;
  };
  const within = async <T>(work: Promise<T>, failure: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(failure)), SHUTDOWN_BUDGET_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const sockets: WebSocket[] = [];
  let held: Promise<Response> | undefined;
  try {
    const { url } = await until("listening");
    const connect = (path: string) => {
      const socket = new WebSocket(`${url!.replace("http:", "ws:")}api/shutdown/${path}`);
      sockets.push(socket);
      const opened = new Promise<void>((resolve, reject) => {
        socket.addEventListener("open", () => resolve(), { once: true });
        socket.addEventListener("error", () => reject(new Error(`The socket "${path}" did not open`)), { once: true });
      });
      void opened.catch(() => {});
      const closed = new Promise<{ path: string; code: number }>((resolve) =>
        socket.addEventListener("close", ({ code }) => resolve({ path, code }), { once: true }),
      );
      return { opened, closed };
    };
    const open = ["live", "custom", "undeclared"].map(connect);
    await within(Promise.all(open.map(({ opened }) => opened)), "The sockets did not open");
    const late = connect("late");
    await until("late-handshake");
    held = fetch(`${url}api/shutdown/held`);
    void held.catch(() => {});
    await until("in-flight");

    const signaled = performance.now();
    child.kill("SIGTERM");
    const closed = await within(
      Promise.all([...open, late].map((socket) => socket.closed)),
      "Open sockets kept the application from stopping",
    );
    expect(closed).toEqual(["live", "custom", "undeclared", "late"].map((path) => ({ path, code: 1012 })));
    expect((await until("stopping")).status).toBe(503);
    // The accepted request still runs, so nothing it may use has stopped.
    expect(events.some(({ event }) => event === "stop-outbox" || event === "stop-lifecycle")).toBe(false);
    // Only the deletion of accounts has, because an operator stops the application to keep them.
    expect(events.some(({ event }) => event === "stop-ending-accounts")).toBe(true);
    expect(child.exitCode).toBeNull();
    child.stdin.write("finish\n");
    child.stdin.flush();
    expect(await (await held).text()).toBe("finished");
    const exit = await within(child.exited, "The application did not exit after its last request");
    expect({ exit, stderr: exit === 0 ? "" : await errors }).toEqual({ exit: 0, stderr: "" });
    expect(await errors).toContain("could not be stopped");
    expect(performance.now() - signaled).toBeLessThan(SHUTDOWN_BUDGET_MS);

    await output;
    const cleanup = [
      "finish-http",
      "stop-links",
      "stop-outbox",
      "stop-lifecycle",
      "stop-credential",
      "stop-notifications",
      "stop-watcher",
      "leave-membership",
      "stop-heartbeat",
      "stop-sync",
    ];
    expect(events.map(({ event }) => event).filter((event) => cleanup.includes(event))).toEqual(cleanup);
    expect(events.some(({ event }) => event === "stop-follower")).toBe(true);
    const count = (name: string) => events.filter(({ event }) => event === name).length;
    expect(count("start-access-watch")).toBeGreaterThan(0);
    expect(count("stop-access-watch")).toBe(count("start-access-watch"));
    expect(count("stop-ending-accounts")).toBe(2);
  } finally {
    for (const socket of sockets) socket.close();
    if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
    await held?.catch(() => {});
    await output;
    await errors;
  }
}, 60_000);
