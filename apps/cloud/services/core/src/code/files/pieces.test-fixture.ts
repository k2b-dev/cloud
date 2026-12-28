import { sql } from "@k2b/cloud";
import type { CodeFileOpened, CodeFilePieces } from "@k2b/cloud/code";
import { RUNNER_PATHS, type RunnerCallResponse, type RunnerJobLease } from "@k2b/cloud/code/runner";
import type { Hono } from "hono";
import { z } from "zod";
import { claimCodeJob } from "../runner-jobs";

const Opened = z.object({ ok: z.literal(true), data: z.custom<CodeFileOpened>((value) => typeof value === "object") });

/** A running chat job of this person, as the runner holds it. */
export async function startChatJob(owner: string, options: { locale?: string; seconds?: number } = {}): Promise<RunnerJobLease> {
  const input = JSON.stringify({ context: { locale: options.locale ?? "en", timeZone: "UTC", user: null } });
  await sql`INSERT INTO code.jobs(kind,owner_id,conversation_id,turn_id,input,input_bytes,output_bytes,deadline_at,calls_limit,call_bytes)
    VALUES('chat',${owner}::uuid,gen_random_uuid(),gen_random_uuid(),${input},${Buffer.byteLength(input)},1000,
      clock_timestamp()+${options.seconds ?? 60}::int*interval '1 second',200,262144)`;
  const lease = await sql.begin((db) => claimCodeJob(crypto.randomUUID(), db));
  if (!lease) throw new Error("The chat job was not claimed");
  return lease;
}

/** The runner's side of the pieces channel, over the real route. */
export function piecesClient(send: (request: Request) => Response | Promise<Response>, lease: RunnerJobLease) {
  const proof = { jobId: lease.jobId, generation: lease.generation, leaseKey: lease.leaseKey };
  const post = async (step: CodeFilePieces) =>
    send(
      new Request(`http://core.test${RUNNER_PATHS.pieces}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ proof, step }),
      }),
    );
  const step = async (value: CodeFilePieces): Promise<RunnerCallResponse> => (await post(value)).json();
  return {
    post,
    step,
    open: async (name = "a.txt") =>
      Opened.parse(await step({ op: "open", capability: "core.file.text.from-pieces.v1", input: { name, mediaType: "text/plain" } })).data
        .id,
    append: (id: string, piece: number, bytes: Uint8Array | string) =>
      step({ op: "append", id, piece, chunk: Buffer.from(bytes).toString("base64") }),
    finish: (id: string, pieces: number, bytes: number) => step({ op: "finish", id, pieces, bytes }),
    abort: (id: string) => step({ op: "abort", id }),
  };
}
export const requestTo = (router: Pick<Hono, "request">) => (request: Request) => router.request(request);
