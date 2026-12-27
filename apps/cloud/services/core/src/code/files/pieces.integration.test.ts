// biome-ignore assist/source/organizeImports: Resolve test targets before any runtime imports.
import { APP_KEY_FIXTURES } from "../../../../../../../scripts/fixtures/app-key-fixtures";
import { requireInfraUrl, suiteFor, useMigratedDatabase } from "../../../../../../../scripts/fixtures/test-infra";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { redis, sql } from "@k2b/cloud";
import { CODE_FILE_LIMITS, type CodeFilePieces } from "@k2b/cloud/code";
import type { AppKey } from "@k2b/cloud/app-key";
import { signAppProof } from "@k2b/cloud/app-proof";
import { signCodeRunToken } from "@k2b/cloud/code/run-token";
import { RUNNER_PATHS, type RunnerJobLease, type RunnerLeaseProof } from "@k2b/cloud/code/runner";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import { generateKeyPair } from "jose";
import { appKeys } from "@k2b/cloud/services/app-keys";
import { registerSettings, toLegacySettingDefs } from "@k2b/cloud/services/settings/defaults";
import { reconcileCodeJobs, completeCodeJob } from "../runner-jobs";
import { reconcileCodeRuns } from "../scheduling";
import { createCodeRunnerRoutes } from "../runner-routes";
import { openCodeOutput } from "../output";
import { CODE_SETTINGS } from "../settings";
import { runBudgetKey } from "./budget";
import { claimPieces, readGeneratedFile } from "./cache";
import { receiveFilePieces, sweepFilePieces } from "./piece-steps";
import { filePieces } from "./pieces";
import { piecesClient, requestTo, startChatJob } from "./pieces.test-fixture";
import { testIdentity } from "./test-identity";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ADMIN = "33333333-3333-4333-8333-333333333333";
const CHUNK = 64 * 1024;
const key = (owner: string) => `code:generated-pieces:v1:${owner}`;

suiteFor("database", "valkey")("files that a script writes in pieces", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let runner: AppKey;
  const used = new Set<string>();
  const children = new Set<Bun.Subprocess>();
  const router = createCodeRunnerRoutes();
  const start = async (owner = OWNER, options: Parameters<typeof startChatJob>[1] = {}) => {
    const lease = await startChatJob(owner, options);
    used.add(lease.jobId);
    return { lease, ...piecesClient(requestTo(router), lease) };
  };
  const context = (userId: string, workloadRun?: string): CapabilityExecutionContext => {
    const identity = testIdentity(userId);
    return {
      ...identity,
      actor: {
        ...identity.actor,
        ...(workloadRun
          ? {
              delegation: {
                kind: "invocation" as const,
                credentialKind: "mandate" as const,
                callingAppId: "core",
                invocationId: "pieces",
                workloadType: "code",
                workloadId: "c_pieces",
                workloadRun,
              },
            }
          : {}),
      },
      locale: "en",
      requestId: "request",
      origin: "app",
      signal: new AbortController().signal,
    };
  };
  const claim = (lease: Pick<RunnerJobLease, "jobId">, file: string, person = OWNER) =>
    claimPieces(`${lease.jobId}.${file}`, "a.txt", "text/plain", context(person));
  /** Everything the cache still holds for one attempt, without its counters. */
  const stored = async (owner: string) =>
    Object.keys(await redis.hgetall(key(owner)).then((value) => value ?? {})).filter((field) => field.includes(":"));

  beforeAll(async () => {
    database = await useMigratedDatabase("code_file_pieces");
    registerSettings(toLegacySettingDefs(CODE_SETTINGS));
    await sql`INSERT INTO auth.users(id,uid,provider,profile,admin) VALUES(${ADMIN}::uuid,'pieces-admin','local','user',true)`;
    const enrolled = await appKeys.register({
      actor: { id: ADMIN, uid: "pieces-admin", provider: "local", roles: ["admin"] },
      appId: "runner",
      publicKey: APP_KEY_FIXTURES[0]!.publicKey,
    });
    if (!enrolled.ok) throw new Error(enrolled.error.message);
    const { installationId, keyId } = enrolled.data;
    runner = { appId: "runner", seed: APP_KEY_FIXTURES[0]!.seed, installationId, keyId };
  }, 60_000);
  afterEach(async () => {
    for (const child of children) {
      child.kill("SIGKILL");
      await child.exited;
      children.delete(child);
    }
    for (const owner of used) {
      await filePieces.end(owner, Number.MAX_SAFE_INTEGER);
      await redis.del(runBudgetKey(owner));
    }
    used.clear();
    await sql`DELETE FROM code.jobs`;
    await sql`DELETE FROM code.runs`;
  });
  afterAll(async () => {
    await database.drop();
  });

  test("a finished file is one ordinary reference with exactly its bytes, readable once", async () => {
    const run = await start();
    const pieces = [crypto.getRandomValues(new Uint8Array(CHUNK)), Buffer.from("Grüße 😀"), crypto.getRandomValues(new Uint8Array(17))];
    const id = await run.open();
    for (const [index, piece] of pieces.entries()) expect(await run.append(id, index, piece)).toEqual({ ok: true, data: null });
    const size = pieces.reduce((sum, piece) => sum + piece.byteLength, 0);
    // There is no reference before the end, not even with the right ticket.
    await expect(claim(run.lease, id)).rejects.toMatchObject({ code: "CODE_FILE_PIECES_CLOSED" });
    expect(await run.finish(id, 3, size)).toEqual({ ok: true, data: { ticket: `${run.lease.jobId}.${id}` } });
    const ref = await claim(run.lease, id);
    expect(ref).toMatchObject({ name: "a.txt", mediaType: "text/plain", size, direction: "read" });
    expect(Date.parse(ref.expiresAt)).toBeLessThanOrEqual(run.lease.deadlineAt);
    await expect(claim(run.lease, id)).rejects.toMatchObject({ code: "CODE_FILE_PIECES_CLOSED" });
    expect((await readGeneratedFile(ref, context(OTHER))).status).toBe(403);
    const response = await readGeneratedFile(ref, context(OWNER));
    expect(response.headers.get("content-length")).toBe(String(size));
    expect(Buffer.from(await response.arrayBuffer()).equals(Buffer.concat(pieces))).toBe(true);
    expect((await readGeneratedFile(ref, context(OWNER))).status).toBe(410);
    expect(await stored(run.lease.jobId)).toEqual([]);
  });

  test("two readers of one reference cannot both get it", async () => {
    const run = await start();
    const id = await run.open();
    await run.append(id, 0, "once");
    await run.finish(id, 1, 4);
    const ref = await claim(run.lease, id);
    const answers = await Promise.all(Array.from({ length: 5 }, () => readGeneratedFile(ref, context(OWNER))));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 410, 410, 410, 410]);
  });

  test("a piece that comes twice, out of order or after the end is refused and changes nothing", async () => {
    const run = await start();
    const id = await run.open();
    const refused = { ok: false, error: { code: "code_file_pieces_closed", status: 409 } };
    expect(await run.append(id, 1, "b")).toMatchObject(refused);
    expect(await run.append(id, 0, "a")).toMatchObject({ ok: true });
    expect(await run.append(id, 0, "a")).toMatchObject(refused);
    expect(await run.append(id, 2, "c")).toMatchObject(refused);
    // An end that does not know every piece is refused too.
    expect(await run.finish(id, 0, 0)).toMatchObject(refused);
    expect(await run.finish(id, 1, 2)).toMatchObject(refused);
    expect(await run.append(id, 1, "b")).toMatchObject({ ok: true });
    expect(await run.finish(id, 2, 2)).toMatchObject({ ok: true });
    expect(await run.append(id, 2, "c")).toMatchObject(refused);
    expect(await run.finish(id, 2, 2)).toMatchObject(refused);
    const response = await readGeneratedFile(await claim(run.lease, id), context(OWNER));
    expect(await response.text()).toBe("ab");
  });

  test("simultaneous copies of one piece are stored once", async () => {
    const run = await start();
    const id = await run.open();
    const answers = await Promise.all(Array.from({ length: 6 }, () => run.append(id, 0, "same")));
    expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
    expect(await run.finish(id, 1, 4)).toMatchObject({ ok: true });
  });

  test("another run, another person and a wrong key can neither add to a file nor finish, read or remove it", async () => {
    const mine = await start();
    const theirs = await start(OTHER);
    const id = await mine.open();
    await mine.append(id, 0, "mine");
    const refused = { ok: false, error: { code: "code_file_pieces_closed" } };
    // A foreign run names my file with its own credential: it has no such file.
    await theirs.open();
    expect(await theirs.append(id, 1, "x")).toMatchObject(refused);
    expect(await theirs.finish(id, 1, 4)).toMatchObject(refused);
    await theirs.abort(id);
    // My run's name with another key.
    const forged = piecesClient(requestTo(router), { ...mine.lease, leaseKey: "f".repeat(64) });
    expect(await forged.append(id, 1, "x")).toMatchObject(refused);
    expect((await forged.post({ op: "finish", id, pieces: 1, bytes: 4 })).status).toBe(409);
    expect((await forged.post({ op: "open", capability: "core.file.text.from-pieces.v1", input: {} })).status).toBe(409);
    await forged.abort(id);
    expect(await mine.finish(id, 1, 4)).toMatchObject({ ok: true });
    await expect(claim(mine.lease, id, OTHER)).rejects.toMatchObject({ code: "CODE_FILE_PIECES_CLOSED" });
    // Another run of the same person has its own files only.
    await expect(claimPieces(`${mine.lease.jobId}.${id}`, "a.txt", "text/plain", context(OWNER, theirs.lease.jobId))).rejects.toMatchObject(
      { code: "CODE_FILE_PIECES_CLOSED" },
    );
    expect(await (await readGeneratedFile(await claim(mine.lease, id), context(OWNER))).text()).toBe("mine");
  });

  test("the store holds no readable content, and one file's piece cannot stand in for another's", async () => {
    const run = await start();
    const id = await run.open();
    await run.append(id, 0, "a very private sentence");
    await run.append(id, 1, "and a second one");
    await run.finish(id, 2, 39);
    const raw = JSON.stringify(await redis.hgetall(key(run.lease.jobId)));
    for (const text of ["private", Buffer.from("a very private sentence").toString("base64"), run.lease.leaseKey])
      expect(raw).not.toContain(text);
    const ref = await claim(run.lease, id);
    const [first, second] = [`${id}:0`, `${id}:1`];
    const [a, b] = await redis.hmget(key(run.lease.jobId), [first, second]);
    await redis.send("HSET", [key(run.lease.jobId), first, b!, second, a!]);
    const response = await readGeneratedFile(ref, context(OWNER));
    const failure = await response.text().catch((error: unknown) => String(error));
    expect(failure).toContain("code_file_unavailable");
    expect(failure).not.toContain("second");
    expect(await stored(run.lease.jobId)).toEqual([]);
  });

  test("a file above 50 MiB ends with a clear message in the run's language and leaves nothing", async () => {
    const chunk = new Uint8Array(CHUNK).fill(65);
    const full = CODE_FILE_LIMITS.fileBytes / CHUNK;
    for (const [locale, text] of [
      ["en", "The file is larger than 50 MiB, so it was not created."],
      ["de-DE", "Die Datei ist größer als 50 MiB und wurde deshalb nicht erstellt."],
    ] as const) {
      const run = await start(OWNER, { locale });
      const id = await run.open();
      for (let piece = 0; piece < full; piece++) expect((await run.append(id, piece, chunk)).ok).toBe(true);
      const refusal = await run.append(id, full, "x");
      expect(refusal).toMatchObject({ ok: false, error: { code: "code_file_size_limit", status: 413 } });
      expect(!refusal.ok && refusal.error.message).toStartWith(text);
      expect(await stored(run.lease.jobId)).toEqual([]);
      expect(await run.finish(id, full, CODE_FILE_LIMITS.fileBytes)).toMatchObject({ ok: false });
    }
    // Exactly 50 MiB is allowed.
    const run = await start();
    const id = await run.open();
    for (let piece = 0; piece < full; piece++) await run.append(id, piece, chunk);
    expect(await run.finish(id, full, CODE_FILE_LIMITS.fileBytes)).toMatchObject({ ok: true });
  }, 60_000);

  test("files written at the same time share the limits of the run", async () => {
    const run = await start();
    // 250 MiB less two pieces are already spent.
    await redis.send("HSET", [runBudgetKey(run.lease.jobId), "bytes", String(CODE_FILE_LIMITS.totalBytes - 2 * CHUNK)]);
    const files = await Promise.all([run.open(), run.open(), run.open()]);
    const answers = await Promise.all(files.map((id) => run.append(id, 0, new Uint8Array(CHUNK))));
    expect(answers.filter((answer) => answer.ok)).toHaveLength(2);
    expect(answers.find((answer) => !answer.ok)).toMatchObject({ error: { code: "code_file_limit", status: 429 } });
    expect(
      await run.step({ op: "open", capability: "core.file.text.from-pieces.v1", input: { name: "b.txt", mediaType: "text/plain" } }),
    ).toMatchObject({
      ok: false,
      error: { code: "code_file_limit" },
    });
    const many = await start();
    const opened = await Promise.all(
      Array.from({ length: CODE_FILE_LIMITS.files + 4 }, () =>
        many.step({ op: "open", capability: "core.file.text.from-pieces.v1", input: { name: "b.txt", mediaType: "text/plain" } }),
      ),
    );
    expect(opened.filter((answer) => answer.ok)).toHaveLength(CODE_FILE_LIMITS.files);
    expect(opened.find((answer) => !answer.ok)).toMatchObject({ error: { message: expect.stringContaining("64 files") } });
  });

  test("a bad name or type is refused before the generator runs", async () => {
    const run = await start();
    for (const [input, code] of [
      [{ name: "a/b.txt", mediaType: "text/plain" }, "bad_input"],
      [{ name: "a.html", mediaType: "text/html" }, "code_file_media_type"],
    ] as const)
      expect(await run.step({ op: "open", capability: "core.file.text.from-pieces.v1", input })).toMatchObject({
        ok: false,
        error: { code },
      });
    expect(await filePieces.writing(run.lease.jobId)).toBe(false);
    expect((await redis.exists(key(run.lease.jobId))) as unknown).toBeFalsy();
  });

  test("giving up a file, the end of its run and its cancellation remove the pieces", async () => {
    const run = await start();
    const id = await run.open();
    await run.append(id, 0, "x");
    expect(await filePieces.writing(run.lease.jobId)).toBe(true);
    await run.abort(id);
    expect(await stored(run.lease.jobId)).toEqual([]);
    expect(await filePieces.writing(run.lease.jobId)).toBe(false);

    const ended = await start();
    const other = await ended.open();
    await ended.append(other, 0, "x");
    const cancelled = await start();
    await cancelled.append(await cancelled.open(), 0, "x");
    const living = await start();
    const slow = await living.open();
    await living.append(slow, 0, "still ");
    await completeCodeJob(
      { jobId: ended.lease.jobId, generation: ended.lease.generation, leaseKey: ended.lease.leaseKey },
      { kind: "chat", outcome: "succeeded" },
    );
    await sql`UPDATE code.jobs SET state='cancelled',lease_key_hash=NULL WHERE id=${cancelled.lease.jobId}::uuid`;
    await sweepFilePieces();
    for (const gone of [ended, cancelled]) {
      expect(await redis.exists(key(gone.lease.jobId))).toBeFalsy();
      expect((await gone.post({ op: "open", capability: "core.file.text.from-pieces.v1", input: {} })).status).toBe(409);
    }
    // The sweep never touches a file of a running attempt, however old its last piece is.
    await living.append(slow, 1, "here");
    await living.finish(slow, 2, 10);
    expect(await (await readGeneratedFile(await claim(living.lease, slow), context(OWNER))).text()).toBe("still here");
  });

  test("a file of 40 MiB passes Core without being in its memory", async () => {
    const run = await start();
    const total = 40 * 1024 * 1024;
    const chunk = new Uint8Array(CHUNK);
    const written = new Bun.CryptoHasher("sha256");
    const read = new Bun.CryptoHasher("sha256");
    Bun.gc(true);
    const before = process.memoryUsage();
    let heap = 0;
    let resident = 0;
    const measure = () => {
      const now = process.memoryUsage();
      heap = Math.max(heap, now.heapUsed + now.external + now.arrayBuffers - before.heapUsed - before.external - before.arrayBuffers);
      resident = Math.max(resident, now.rss - before.rss);
    };
    const id = await run.open();
    for (let piece = 0; piece < total / CHUNK; piece++) {
      chunk.fill(piece % 251);
      written.update(chunk);
      expect((await run.append(id, piece, chunk)).ok).toBe(true);
      if (piece % 16 === 0) {
        Bun.gc(true);
        measure();
      }
    }
    await run.finish(id, total / CHUNK, total);
    const response = await readGeneratedFile(await claim(run.lease, id), context(OWNER));
    let size = 0;
    let count = 0;
    for await (const part of response.body!) {
      read.update(part);
      size += part.byteLength;
      if (count++ % 16 === 0) {
        Bun.gc(true);
        measure();
      }
    }
    console.log(
      `40 MiB through Core: at most ${(heap / 1048576).toFixed(1)} MiB of live memory, ${(resident / 1048576).toFixed(1)} MiB more resident`,
    );
    expect(size).toBe(total);
    expect(read.digest("hex")).toBe(written.digest("hex"));
    expect(heap).toBeLessThan(16 * 1024 * 1024);
  }, 60_000);

  /** A lasting run whose attempts begin like those of the dispatcher. The complete route and the recovery are the real ones. */
  async function lastingRun() {
    const id = crypto.randomUUID();
    const codeId = `c_${id.slice(0, 8)}`;
    used.add(id);
    await sql`INSERT INTO auth.users(id,uid,provider,profile) VALUES(${OWNER}::uuid,'pieces-owner','local','user') ON CONFLICT DO NOTHING`;
    await sql`INSERT INTO code.codes(id,owner_kind,owner_user_id,title,state) VALUES(${codeId},'person',${OWNER}::uuid,'Pieces','active')`;
    const [version] = await sql<{ id: string }[]>`INSERT INTO code.versions
      (code_id,number,source_files,bundle,source_hash,bundle_hash,source_bytes,bundle_bytes,created_by)
      VALUES(${codeId},1,'{}'::jsonb,'fixture',${"a".repeat(64)},${"b".repeat(64)},2,7,${OWNER}::uuid) RETURNING id`;
    await sql`UPDATE code.codes SET active_version_id=${version!.id}::uuid WHERE id=${codeId}`;
    await sql`INSERT INTO code.runs(id,code_id,version_id,trigger,entrypoint,payload_bytes,calls_limit,state,deadline_at)
      VALUES(${id}::uuid,${codeId},${version!.id}::uuid,'manual','run',32768,200,'queued',clock_timestamp()+interval '1 minute')`;
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const issuer = "https://cloud.example";
    const router = createCodeRunnerRoutes({ token: { issuer, key: async () => publicKey } });
    const attempt = async (generation: number) => {
      const until = Date.now() + 60_000;
      await sql`UPDATE code.runs SET state='running',outcome=NULL,generation=${generation},started_at=clock_timestamp(),
        lease_expires_at=clock_timestamp()+interval '1 minute' WHERE id=${id}::uuid`;
      const token = await signCodeRunToken(
        {
          codeId,
          versionId: version!.id,
          entrypoint: "run",
          runId: id,
          generation,
          mandateId: OTHER,
          mandateRevision: 1,
          bundleHash: "b".repeat(64),
        },
        { issuer, deadlineAt: until, signer: { kid: OTHER, key: privateKey, signUntil: new Date(until) } },
      );
      const proof: RunnerLeaseProof = { runId: id, generation, token };
      await openCodeOutput({ ...proof, codeId, deadlineAt: until, leaseExpiresAt: until }, 32768);
      return {
        step: (step: Parameters<typeof receiveFilePieces>[0]["step"]) => receiveFilePieces({ proof, step }),
        /** The runner reports the end of this attempt. */
        complete: async (outcome: "failed" | "succeeded") => {
          const body = JSON.stringify({ ...proof, outcome });
          const signature = await signAppProof(runner, {
            method: "POST",
            path: RUNNER_PATHS.complete,
            body: new TextEncoder().encode(body),
          });
          const response = await router.request(`http://core.test${RUNNER_PATHS.complete}`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${signature}` },
            body,
          });
          expect(response.status).toBe(204);
        },
      };
    };
    const state = async () =>
      (await sql<{ state: string; outcome: string | null }[]>`SELECT state,outcome FROM code.runs WHERE id=${id}::uuid`)[0]!;
    return { id, attempt, state };
  }
  const budget = async (owner: string) => {
    const [count, bytes] = await redis.hmget(runBudgetKey(owner), ["count", "bytes"]);
    return { files: Number(count ?? 0), bytes: Number(bytes ?? 0) };
  };
  const openFile = async (attempt: Pick<Awaited<ReturnType<Awaited<ReturnType<typeof lastingRun>>["attempt"]>>, "step">) => {
    const answer = await attempt.step({
      op: "open",
      capability: "core.file.text.from-pieces.v1",
      input: { name: "a.txt", mediaType: "text/plain" },
    });
    if (!answer.ok || typeof answer.data !== "object" || !answer.data || !("id" in answer.data)) throw new Error(JSON.stringify(answer));
    return String(answer.data.id);
  };

  /** The recovery of a Core that comes after a crash: the lease of the attempt is over, and nobody reported its end. */
  const crash = (id: string) => sql`UPDATE code.runs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=${id}::uuid`;
  test.each([
    [
      "the runner reports the failure",
      async (_id: string, attempt: { complete: (outcome: "failed") => Promise<void> }) => attempt.complete("failed"),
    ],
    [
      "the recovery finds the lost attempt",
      async (id: string) => {
        await crash(id);
        await reconcileCodeRuns();
        await sweepFilePieces();
      },
    ],
    [
      "the end is reported and swept several times at once",
      async (id: string, attempt: { complete: (outcome: "failed") => Promise<void> }) => {
        await Promise.all([attempt.complete("failed"), sweepFilePieces(), sweepFilePieces()]);
        await Promise.all([sweepFilePieces(), filePieces.end(id, 1), filePieces.end(id, 1)]);
      },
    ],
    // The next attempt opens its first file before the sweep, or after the store has dropped the record on its own.
    [
      "nothing ran in between",
      async (id: string) => {
        await crash(id);
        await reconcileCodeRuns();
      },
    ],
    [
      "the record of the attempt had expired",
      async (id: string) => {
        await crash(id);
        await reconcileCodeRuns();
        await redis.del(key(id));
      },
    ],
  ])("a run that starts again can write the same files each time: %s", async (_name, end) => {
    const { id, attempt, state } = await lastingRun();
    // One file arrived at once. It is no part of an attempt's pieces and keeps counting, as before.
    await redis.send("HSET", [runBudgetKey(id), "count", "1", "bytes", "5"]);
    const files = 40;
    for (const generation of [1, 2, 3]) {
      const current = await attempt(generation);
      for (let index = 0; index < files; index++) {
        const file = await openFile(current);
        expect(await current.step({ op: "append", id: file, piece: 0, chunk: "eHg=" })).toMatchObject({ ok: true });
        // Finished and unfinished files count alike.
        if (index % 2) expect(await current.step({ op: "finish", id: file, pieces: 1, bytes: 2 })).toMatchObject({ ok: true });
      }
      expect(await budget(id)).toEqual({ files: files + 1, bytes: files * 2 + 5 });
      await end(id, current);
      expect((await state()).state).toBe(generation < 3 ? "queued" : "failed");
    }
    await sweepFilePieces();
    expect(await budget(id)).toEqual({ files: 1, bytes: 5 });
    expect(await filePieces.owners()).not.toContain(id);
  });

  test("a cancelled run gives its room back once, and files of a running attempt keep counting", async () => {
    const { id, attempt } = await lastingRun();
    const current = await attempt(1);
    const file = await openFile(current);
    await current.step({ op: "append", id: file, piece: 0, chunk: "eHg=" });
    await current.step({ op: "finish", id: file, pieces: 1, bytes: 2 });
    await sweepFilePieces();
    expect(await budget(id)).toEqual({ files: 1, bytes: 2 });
    await sql`UPDATE code.runs SET state='cancelled',ended_at=clock_timestamp(),lease_expires_at=NULL WHERE id=${id}::uuid`;
    await Promise.all([sweepFilePieces(), sweepFilePieces(), sweepFilePieces()]);
    expect(await budget(id)).toEqual({ files: 0, bytes: 0 });
  });

  test("two files written while the sweep runs reach exactly the limit of 250 MiB", async () => {
    const { id, attempt } = await lastingRun();
    // Files that arrived at once leave room for four pieces, and the first attempt takes three of them.
    await redis.send("HSET", [runBudgetKey(id), "count", "1", "bytes", String(CODE_FILE_LIMITS.totalBytes - 4 * CHUNK)]);
    const chunk = Buffer.alloc(CHUNK).toString("base64");
    const first = await attempt(1);
    const old = await openFile(first);
    for (let piece = 0; piece < 3; piece++) expect((await first.step({ op: "append", id: old, piece, chunk })).ok).toBe(true);
    await crash(id);
    await reconcileCodeRuns();
    const second = await attempt(2);
    let writing = true;
    const sweeping = (async () => {
      while (writing) await sweepFilePieces();
    })();
    const write = async () => {
      const file = await openFile(second);
      for (let piece = 0; ; piece++) if (!(await second.step({ op: "append", id: file, piece, chunk })).ok) return piece;
    };
    const written = await Promise.all([write(), write()]);
    writing = false;
    await sweeping;
    expect(written[0]! + written[1]!).toBe(4);
    expect(await budget(id)).toEqual({ files: 3, bytes: CODE_FILE_LIMITS.totalBytes });
  });

  test("a run that starts again begins with nothing, and its older attempt can no longer write", async () => {
    const { id, attempt } = await lastingRun();
    const open: CodeFilePieces = {
      op: "open",
      capability: "core.file.text.from-pieces.v1",
      input: { name: "a.txt", mediaType: "text/plain" },
    };
    const opened = (answer: Awaited<ReturnType<typeof receiveFilePieces>>) => {
      if (!answer.ok || typeof answer.data !== "object" || !answer.data || !("id" in answer.data)) throw new Error("Not opened");
      return String(answer.data.id);
    };
    const chunk = Buffer.from("x").toString("base64");
    const first = await attempt(1);
    const complete = opened(await first.step(open));
    await first.step({ op: "append", id: complete, piece: 0, chunk });
    expect(await first.step({ op: "finish", id: complete, pieces: 1, bytes: 1 })).toMatchObject({ ok: true });
    const half = opened(await first.step(open));
    await first.step({ op: "append", id: half, piece: 0, chunk });
    // The reference of a lasting run belongs to its run, not to the person alone.
    await expect(claimPieces(`${id}.${complete}`, "a.txt", "text/plain", context(OWNER))).rejects.toMatchObject({
      code: "CODE_FILE_PIECES_CLOSED",
    });

    const second = await attempt(2);
    await sweepFilePieces();
    expect(await redis.exists(key(id))).toBeFalsy();
    const again = opened(await second.step(open));
    await expect(claimPieces(`${id}.${complete}`, "a.txt", "text/plain", context(OWNER, id))).rejects.toMatchObject({
      code: "CODE_FILE_PIECES_CLOSED",
    });
    expect(await first.step({ op: "append", id: half, piece: 1, chunk })).toMatchObject({ ok: false });
    await expect(first.step(open)).rejects.toThrow();
    await second.step({ op: "append", id: again, piece: 0, chunk });
    await second.step({ op: "finish", id: again, pieces: 1, bytes: 1 });
    const ref = await claimPieces(`${id}.${again}`, "a.txt", "text/plain", context(OWNER, id));
    expect(await (await readGeneratedFile(ref, context(OWNER, id))).text()).toBe("x");
    await sql`UPDATE code.runs SET state='succeeded',ended_at=clock_timestamp() WHERE id=${id}::uuid`;
    await sweepFilePieces();
    expect(await filePieces.owners()).not.toContain(id);
  });

  const core = async () => {
    const child = Bun.spawn({
      cmd: [process.execPath, "--no-env-file", new URL("./pieces-core.test-fixture.ts", import.meta.url).pathname],
      env: {
        ...process.env,
        NODE_ENV: "production",
        DATABASE_URL: database.url,
        REDIS_URL: requireInfraUrl("valkey"),
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
    });
    children.add(child);
    const lines = createInterface({ input: Readable.from(child.stdout) })[Symbol.asyncIterator]();
    while (true) {
      const line = await lines.next();
      if (line.done) throw new Error("Core ended before it listened");
      const port = /^port (\d+)$/.exec(line.value)?.[1];
      if (port)
        return {
          child,
          send: (request: Request) => fetch(new Request(`http://127.0.0.1:${port}${new URL(request.url).pathname}`, request)),
        };
    }
  };
  test("after Core was killed in the middle of a file, the next Core removes it and lets a living run finish", async () => {
    const dying = await core();
    const lost = await startChatJob(OWNER);
    const living = await startChatJob(OWNER);
    used.add(lost.jobId).add(living.jobId);
    const [a, b] = [piecesClient(dying.send, lost), piecesClient(dying.send, living)];
    const half = await a.open();
    const kept = await b.open();
    for (let piece = 0; piece < 5; piece++) {
      expect((await a.append(half, piece, new Uint8Array(CHUNK))).ok).toBe(true);
      expect((await b.append(kept, piece, new Uint8Array(CHUNK).fill(piece))).ok).toBe(true);
    }
    // Killed while a piece is on its way: no handler, no cleanup.
    const interrupted = a.post({ op: "append", id: half, piece: 5, chunk: Buffer.alloc(CHUNK).toString("base64") }).catch(() => null);
    dying.child.kill("SIGKILL");
    await dying.child.exited;
    await interrupted;
    expect((await stored(lost.jobId)).length).toBeGreaterThanOrEqual(8);
    // The runner of the lost job is gone too: nobody renews its lease any more.
    await sql`UPDATE code.jobs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=${lost.jobId}::uuid`;

    const next = await core();
    const deadline = Date.now() + 15_000;
    while (await redis.exists(key(lost.jobId))) {
      if (Date.now() > deadline) throw new Error("The pieces of the lost run stayed");
      await Bun.sleep(50);
    }
    expect(await filePieces.owners()).toEqual(expect.not.arrayContaining([lost.jobId]));
    await expect(claim(lost, half)).rejects.toMatchObject({ code: "CODE_FILE_PIECES_CLOSED" });
    // Several recovery passes later the other file is still there, and it ends with exactly its bytes.
    await Bun.sleep(500);
    const resumed = piecesClient(next.send, living);
    expect((await resumed.append(kept, 5, "end")).ok).toBe(true);
    expect((await resumed.finish(kept, 6, 5 * CHUNK + 3)).ok).toBe(true);
    const bytes = new Uint8Array(await (await readGeneratedFile(await claim(living, kept), context(OWNER))).arrayBuffer());
    expect(bytes.byteLength).toBe(5 * CHUNK + 3);
    expect([bytes[0], bytes[CHUNK], bytes[4 * CHUNK], Buffer.from(bytes.subarray(5 * CHUNK)).toString()]).toEqual([0, 1, 4, "end"]);
  }, 60_000);

  test("a chat job whose time is over is ended by the recovery together with its files", async () => {
    const run = await start();
    await run.append(await run.open(), 0, "x");
    await sql`UPDATE code.jobs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=${run.lease.jobId}::uuid`;
    await reconcileCodeJobs();
    await sweepFilePieces();
    expect(await redis.exists(key(run.lease.jobId))).toBeFalsy();
  });
});
