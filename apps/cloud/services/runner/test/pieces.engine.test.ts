import { test as bunTest, expect } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { CODE_FILE_LIMITS, CODE_FILE_PIECES_OPERATION, type CodeFilePieces } from "@k2b/cloud/code";
import { decodeChatValue, encodeChatValue } from "@k2b/cloud/code/chat-run";
import type { RunnerBridge, RunnerCallResponse, RunnerJobLease } from "@k2b/cloud/code/runner";
import { z } from "zod";
import { executeChatJob } from "../src/chat-job";
import { WorkerdEngine } from "../src/engine";
import { createRunnerPieces } from "../src/pieces";
import { config, lease } from "./fixtures";
import { LARGE_FILE_BYTES, largePieces, piecesSdk } from "./pieces.fixtures";

const test = bunTest.skipIf(process.getuid?.() !== 0);
const MiB = 1024 * 1024;
const FILE = "66666666-6666-4666-8666-666666666666";
const messages = { source: "source", piece: "piece {number}", row: "row {number}", column: "column {number}", columns: "columns" };
// Production values; the default memory of a script is part of the shared fixture.
const limits = { ...config, bundleBytes: 4 * MiB, bridgeBytes: 1 * MiB };

/** Core's side of a file, without keeping it: only its hash, its size and the order of its pieces. */
function receiver() {
  const hash = new Bun.CryptoHasher("sha256");
  const seen = { bytes: 0, pieces: 0, state: "none" as "none" | "writing" | "finished" | "aborted", script: 0, supervisor: 0 };
  const respond = (data: Extract<RunnerCallResponse, { ok: true }>["data"]): RunnerCallResponse => ({ ok: true, data });
  const pieces: NonNullable<RunnerBridge["pieces"]> = async ({ step }: { step: CodeFilePieces }) => {
    if (step.op === "open") {
      seen.state = "writing";
      return respond({ id: FILE, decimal: ",", messages });
    }
    if (step.op === "append") {
      expect(step.piece).toBe(seen.pieces);
      const bytes = Buffer.from(step.chunk, "base64");
      hash.update(bytes);
      seen.pieces++;
      seen.bytes += bytes.byteLength;
      if (seen.pieces % 40 === 0) {
        seen.script = Math.max(seen.script, await workerdPeak());
        seen.supervisor = Math.max(seen.supervisor, process.memoryUsage.rss());
      }
      return respond(null);
    }
    if (step.op === "finish") {
      expect([step.pieces, step.bytes]).toEqual([seen.pieces, seen.bytes]);
      seen.state = "finished";
      return respond({ ticket: `owner.${FILE}` });
    }
    seen.state = "aborted";
    return respond(null);
  };
  return { seen, pieces, digest: () => hash.digest("hex") };
}
/** The highest resident memory that a workerd process ever had, as the kernel counts it. */
async function workerdPeak() {
  let peak = 0;
  for (const pid of await readdir("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
    if (/^Name:\s+workerd$/m.test(status)) peak = Math.max(peak, Number(/VmHWM:\s+(\d+)/.exec(status)?.[1] ?? 0) * 1024);
  }
  return peak;
}
const expected = () => {
  const hash = new Bun.CryptoHasher("sha256");
  const make: () => Generator<string> = new Function(`${largePieces}; return largePieces;`)();
  for (const piece of make()) hash.update(piece);
  return hash.digest("hex");
};
const report = (kind: string, seen: ReturnType<typeof receiver>["seen"], before: number) =>
  console.log(
    `40 MiB in a ${kind}: script process ${Math.round(seen.script / MiB)} MiB at most, runner ${Math.round((seen.supervisor - before) / MiB)} MiB more than before`,
  );

test("a lasting script writes a 40 MiB file with the default memory, byte for byte", async () => {
  const engine = new WorkerdEngine();
  const stop = new AbortController();
  const core = receiver();
  const calls: unknown[] = [];
  const run = lease({ input: null });
  const source = `${piecesSdk("personal").runtime}
${largePieces}
export async function main(input, cloud) {
  __codeSdk.bind(cloud);
  const file = await core.file.text.fromPieces.v1({ name: "large.txt", mediaType: "text/plain", pieces: largePieces() });
  await cloud.call("created", file);
}`;
  const pieces = createRunnerPieces({ pieces: core.pieces }, { runId: run.runId, generation: 1, token: run.token }, stop.signal, 5);
  const file = { id: "opaque", name: "large.txt", mediaType: "text/plain", size: LARGE_FILE_BYTES };
  try {
    const before = process.memoryUsage.rss();
    await engine.load(
      run,
      source,
      limits,
      async (operation, input) => {
        if (operation === CODE_FILE_PIECES_OPERATION) return pieces(input);
        calls.push([operation, input]);
        return operation === "created" ? null : file;
      },
      stop.signal,
    );
    expect(await engine.run(run, stop.signal)).toBe("succeeded");
    expect(core.seen).toMatchObject({ bytes: LARGE_FILE_BYTES, state: "finished" });
    expect(core.digest()).toBe(expected());
    // One call with the ticket, and the script holds the ordinary reference.
    expect(calls).toEqual([
      [
        "core.file.text.from-pieces.v1",
        {
          call: {
            capability: "core.file.text.from-pieces.v1",
            target: null,
            refs: {},
            input: { name: "large.txt", mediaType: "text/plain", pieces: `owner.${FILE}` },
          },
          metadata: {},
        },
      ],
      ["created", file],
    ]);
    report("lasting script", core.seen, before);
    // The process may use 128 MiB. The whole file in it, in any form, would not fit beside its own 60 to 80 MiB.
    expect(core.seen.script).toBeGreaterThan(0);
    expect(core.seen.script).toBeLessThan(config.processMemoryBytes);
  } finally {
    stop.abort();
    await engine.close();
  }
}, 60_000);

/** Runs one of the chat scripts of the image. `answer` is the turn host's reply to the finished file. */
async function runChat(fixture: string, core: ReturnType<typeof receiver>, answer: (args: unknown[]) => { name: string; size: number }) {
  const engine = new WorkerdEngine();
  const stop = new AbortController();
  const now = Date.now();
  const job: RunnerJobLease = {
    kind: "chat",
    jobId: "44444444-4444-4444-8444-444444444444",
    generation: 1,
    leaseKey: "a".repeat(64),
    deadlineAt: now + 50_000,
    leaseExpiresAt: now + 50_000,
    heartbeatMs: 1000,
    inputBytes: 8 * MiB,
    outputBytes: 2 * MiB,
  };
  const output: unknown[] = [];
  let mailbox = 0;
  const jobCall: NonNullable<RunnerBridge["jobCall"]> = async (call) => {
    mailbox += JSON.stringify(call.input).length;
    const message = z
      .object({ type: z.string(), method: z.string().optional(), args: z.array(z.unknown()).optional(), value: z.unknown().optional() })
      .parse(decodeChatValue(call.input));
    if (message.type === "output") output.push(message.value);
    if (message.method !== "capabilities.run") return { ok: true, value: await encodeChatValue(null) };
    return { ok: true, value: await encodeChatValue({ data: { id: "opaque", mediaType: "text/plain", ...answer(message.args ?? []) } }) };
  };
  try {
    const result = await executeChatJob(job, await Bun.file(fixture).text(), limits, engine, { jobCall, pieces: core.pieces }, stop.signal);
    return { result, output, mailbox };
  } finally {
    stop.abort();
    await engine.close();
  }
}

test("a script in a chat writes a 40 MiB file with the default memory, and no piece passes the chat", async () => {
  const core = receiver();
  const before = process.memoryUsage.rss();
  const { mailbox, ...run } = await runChat("/app/chat-pieces-fixture.json", core, (args) => {
    expect(args.slice(0, 2)).toEqual([
      "core.file.text.from-pieces.v1",
      { name: "large.txt", mediaType: "text/plain", pieces: `owner.${FILE}` },
    ]);
    return { name: "large.txt", size: LARGE_FILE_BYTES };
  });
  expect(run).toEqual({ result: { kind: "chat", outcome: "succeeded" }, output: [{ name: "large.txt", size: LARGE_FILE_BYTES }] });
  expect(core.seen).toMatchObject({ bytes: LARGE_FILE_BYTES, state: "finished" });
  expect(core.digest()).toBe(expected());
  expect(mailbox).toBeLessThan(10_000);
  report("chat", core.seen, before);
  expect(core.seen.script).toBeLessThan(config.processMemoryBytes);
}, 60_000);

test("a script in a chat writes 48 MiB of CSV from pages of rows with the default memory", async () => {
  // Every number and text of a row is a small object of its own, and a page lives long enough that V8 keeps it for later.
  // Without the collection in host.js, this script holds one page and needs about 170 MiB.
  const core = receiver();
  const { result } = await runChat("/app/chat-csv-fixture.json", core, () => ({ name: "wide.csv", size: core.seen.bytes }));
  console.log(
    `CSV of ${Math.round(core.seen.bytes / MiB)} MiB in a chat: script process ${Math.round(core.seen.script / MiB)} MiB at most`,
  );
  expect(result).toEqual({ kind: "chat", outcome: "succeeded" });
  expect(core.seen.state).toBe("finished");
  expect(core.seen.bytes).toBeGreaterThan(40 * MiB);
  expect(core.seen.bytes).toBeLessThan(CODE_FILE_LIMITS.fileBytes);
}, 60_000);

test("a script that writes no file needs no more memory than with V8's own settings", async () => {
  // It keeps the last ten pages while it reads on. V8's own settings need about 122 MiB. Settings that helped the large
  // files needed 220 MiB here, so what helps a file must not reach other scripts.
  const engine = new WorkerdEngine();
  const stop = new AbortController();
  const run = lease({ input: null });
  try {
    await engine.load(
      run,
      `export async function main() {
  const keep = [];
  for (let page = 0; page < 600; page++) {
    keep.push(Array.from({ length: 5000 }, (_, i) => ({ i, name: "Person " + i + page, sum: i * 1.1 })));
    if (keep.length > 10) keep.shift();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}`,
      { ...limits, processMemoryBytes: 170 * MiB },
      async () => null,
      stop.signal,
    );
    expect(await engine.run(run, stop.signal)).toBe("succeeded");
  } finally {
    stop.abort();
    await engine.close();
  }
}, 30_000);

test("a script cannot reach the garbage collection of the sandbox", async () => {
  const engine = new WorkerdEngine();
  const stop = new AbortController();
  const run = lease({ input: null });
  const pieces = createRunnerPieces({ pieces: receiver().pieces }, { runId: run.runId, generation: 1, token: run.token }, stop.signal, 5);
  let seen: unknown;
  try {
    await engine.load(
      run,
      `${piecesSdk("personal").runtime}
const early = typeof globalThis.gc;
const attempt = async (get) => { try { return typeof (await get()); } catch (error) { return error.name; } };
export async function main(input, cloud) {
  __codeSdk.bind(cloud);
  const look = async () => ({
    early,
    name: typeof gc,
    global: typeof globalThis.gc,
    self: typeof self.gc,
    property: typeof Object.getOwnPropertyDescriptor(globalThis, "gc")?.value,
    timer: await new Promise((resolve) => setTimeout(function () { resolve(typeof this?.gc); }, 0)),
    evaluated: await attempt(() => (0, eval)("gc")),
    constructed: await attempt(() => Function("return gc")()),
    entry: Object.keys(await import("./entry.js")),
    host: await attempt(() => import("./host.js")),
    cloud: Object.getOwnPropertyNames(cloud),
  });
  const before = await look();
  await core.file.text.fromPieces.v1({ name: "a.txt", mediaType: "text/plain", pieces: ["x"] });
  await cloud.call("seen", [before, await look()]);
}`,
      limits,
      async (operation, input) => {
        if (operation === "seen") seen = input;
        if (operation === CODE_FILE_PIECES_OPERATION) return pieces(input);
        return { id: "opaque", name: "a.txt", mediaType: "text/plain", size: 1 };
      },
      stop.signal,
    );
    expect(await engine.run(run, stop.signal)).toBe("succeeded");
    const nothing = {
      early: "undefined",
      name: "undefined",
      global: "undefined",
      self: "undefined",
      property: "undefined",
      timer: "undefined",
      evaluated: "EvalError",
      constructed: "EvalError",
      entry: ["default"],
      host: "Error",
      cloud: ["call", "logger"],
    };
    expect(seen).toEqual([nothing, nothing]);
  } finally {
    stop.abort();
    await engine.close();
  }
}, 20_000);

test("an attempt that ends in the middle of a file stops its generator", async () => {
  const engine = new WorkerdEngine();
  const stop = new AbortController();
  const core = receiver();
  const run = lease({ input: null });
  const pieces = createRunnerPieces({ pieces: core.pieces }, { runId: run.runId, generation: 1, token: run.token }, stop.signal, 5);
  const source = `${piecesSdk("personal").runtime}
export async function main(input, cloud) {
  __codeSdk.bind(cloud);
  await core.file.sheet.rowsToCsv.v1({ name: "endless.csv", rows: (function* () { for (let row = 0; ; row++) yield { row }; })() });
}`;
  try {
    await engine.load(
      run,
      source,
      limits,
      async (_operation, input) => {
        const answer = await pieces(input);
        if (core.seen.pieces === 3) stop.abort();
        return answer;
      },
      stop.signal,
    );
    const outcome = await engine.run(run, stop.signal).catch(() => "failed");
    expect(outcome).not.toBe("succeeded");
    const written = core.seen.pieces;
    await Bun.sleep(100);
    expect(core.seen.pieces).toBe(written);
    expect(written).toBeLessThanOrEqual(4);
    expect(core.seen.state).toBe("writing");
  } finally {
    stop.abort();
    await engine.close();
  }
}, 20_000);

test("a refusal in the middle ends an endless generator with Core's words, and the script goes on", async () => {
  const engine = new WorkerdEngine();
  const stop = new AbortController();
  const run = lease({ input: null });
  const said: unknown[] = [];
  const steps: string[] = [];
  let ahead = 0;
  let stored = 0;
  const source = `${piecesSdk("personal").runtime}
export async function main(input, cloud) {
  __codeSdk.bind(cloud);
  const write = pieces => core.file.text.fromPieces.v1({ name: "a.txt", mediaType: "text/plain", pieces });
  const endless = async function* () {
    try {
      for (let index = 1; ; index++) {
        if (index % 4 === 0) await cloud.call("produced", index * 65536);
        yield "x".repeat(65536);
      }
    } finally { await cloud.call("closed", null); }
  };
  await write(endless()).catch(error => cloud.call("said", [error.name, error.code, error.status, error.message]));
  // The other files of the script are not affected, also when they are written at the same time and inside each other.
  await Promise.all(["a", "b", "c"].map(letter => write((async function* () {
    yield letter.repeat(100000);
    if (letter === "c") await write(["d"]);
    yield letter;
  })())));
  await write((function* () { yield "x"; throw new Error("source failed"); })()).catch(error => cloud.call("said", error.message));
}`;
  const files = new Map<string, number>();
  let opened = 0;
  let underWay = 0;
  const step = async (input: CodeFilePieces): Promise<RunnerCallResponse> => {
    steps.push(input.op);
    if (input.op === "open") {
      const id = `66666666-6666-4666-8666-${String(++opened).padStart(12, "0")}`;
      files.set(id, 0);
      return { ok: true, data: { id, decimal: ",", messages } };
    }
    if (input.op === "append") {
      const size = Buffer.from(input.chunk, "base64").byteLength;
      if (opened === 1) {
        await Bun.sleep(5);
        stored += size;
        if (stored > 6 * MiB) return { ok: false, error: { code: "code_file_size_limit", status: 413, message: "Die Datei ist zu groß." } };
      }
      files.set(input.id, (files.get(input.id) ?? 0) + size);
    }
    if (input.op === "abort") files.delete(input.id);
    return { ok: true, data: input.op === "finish" ? { ticket: `owner.${input.id}` } : null };
  };
  const pieces = createRunnerPieces(
    {
      pieces: async ({ step: input }) => {
        expect(++underWay).toBe(1);
        try {
          return await step(input);
        } finally {
          underWay--;
        }
      },
    },
    { runId: run.runId, generation: 1, token: run.token },
    stop.signal,
    5,
  );
  try {
    await engine.load(
      run,
      source,
      limits,
      async (operation, input) => {
        if (operation === CODE_FILE_PIECES_OPERATION) return pieces(input);
        if (operation === "produced") ahead = Math.max(ahead, Number(input) - stored);
        else if (operation === "said" || operation === "closed") said.push(operation === "said" ? input : "closed");
        return { id: "opaque", name: "a.txt", mediaType: "text/plain", size: 1 };
      },
      stop.signal,
    );
    expect(await engine.run(run, stop.signal)).toBe("succeeded");
    expect(said).toContainEqual(["CodeError", "code_file_size_limit", 413, "Die Datei ist zu groß."]);
    expect(said).toContain("source failed");
    expect(said).toContain("closed");
    expect([...files.values()].sort((a, b) => a - b)).toEqual([1, 100_001, 100_001, 100_001]);
    expect(steps.filter((op) => op === "abort")).toHaveLength(2);
    console.log(`The generator was at most ${Math.round(ahead / 1024)} KiB ahead of Core`);
    // A part of four chunks leaves together, and the generator reports before it gives the next chunk.
    expect(ahead).toBeLessThanOrEqual(5 * 65_536);
  } finally {
    stop.abort();
    await engine.close();
  }
}, 30_000);
