import { expect } from "bun:test";
import { testFor } from "../../../../scripts/fixtures/test-infra";
import { sql } from "../runtime/clients";
import "../../../../scripts/fixtures/authorization-preload";
import { aiModelFixture } from "./model-fixture";
import { createAiTranscriptionProvider, runAiTranscription } from "./transcription";

testFor("database")("transcription failure reaches logs, trace and accounting without provider response content", async () => {
  const task = `transcription-test-${crypto.randomUUID()}`;
  const bytes = new Uint8Array(44);
  bytes.set(new TextEncoder().encode("RIFFxxxxWAVE"));
  let traceId: string | undefined;
  try {
    await expect(
      runAiTranscription({
        task,
        file: new Blob([bytes]),
        filename: "test.wav",
        resolveModel: async () => ({
          model: { id: "diagnostic" },
          profile: {
            modelId: "diagnostic",
            providerId: "diagnostic",
            variantLabel: "Standard",
            description: "",
            icon: { kind: "provider" },
            showInPicker: true,
            id: "diagnostic",
            label: "Diagnostic",
            provider: "openai-compatible",
            model: "test",
            enabled: true,
            capabilities: ["transcription"],
            dataBoundary: "private",
          },
          provider: {
            name: "diagnostic",
            model: "test",
            transcribe: async () => {
              throw new Error("openai-compatible 404: PRIVATE_SOURCE_SENTINEL");
            },
          },
        }),
      }),
    ).rejects.toThrow("Audio provider HTTP 404");
    const [run] = await sql`SELECT trace_id, error_code, error FROM ai.structured_runs WHERE task = ${task}`;
    traceId = run?.trace_id;
    expect(traceId).toBeTruthy();
    expect(run.error_code).toBe("transcription_http_404");
    // The existing logger is asynchronous and stores metadata through its JSON codec.
    const pattern = `%${traceId}%`;
    let entries = await sql`SELECT message, metadata FROM logging.entries WHERE metadata::text LIKE ${pattern}`;
    const deadline = Date.now() + 5_000;
    while (!entries.length && Date.now() < deadline) {
      await Bun.sleep(50);
      entries = await sql`SELECT message, metadata FROM logging.entries WHERE metadata::text LIKE ${pattern}`;
    }
    const spans = await sql<
      { status: string; status_message: string | null }[]
    >`SELECT status, status_message FROM logging.trace_spans WHERE trace_id = ${traceId!}`;
    expect(entries.length).toBe(1);
    expect(spans.some((span) => span.status === "error")).toBe(true);
    expect(JSON.stringify({ run, entries, spans })).not.toContain("PRIVATE_SOURCE_SENTINEL");
  } finally {
    // Recover the trace even when the assertion fails before reading the run.
    if (!traceId) {
      const [run] = await sql<{ trace_id: string | null }[]>`SELECT trace_id FROM ai.structured_runs WHERE task = ${task}`;
      traceId = run?.trace_id ?? undefined;
    }
    if (traceId) {
      await sql`DELETE FROM logging.entries WHERE metadata::text LIKE ${`%${traceId}%`}`;
      await sql`DELETE FROM logging.trace_events WHERE trace_id = ${traceId}`;
      await sql`DELETE FROM logging.trace_spans WHERE trace_id = ${traceId}`;
    }
    await sql`DELETE FROM ai.structured_runs WHERE task = ${task}`;
  }
});

function pcmSample() {
  const data = new Uint8Array(44 + 3200);
  const view = new DataView(data.buffer);
  const tag = (at: number, text: string) => data.set(new TextEncoder().encode(text), at);
  tag(0, "RIFF");
  view.setUint32(4, data.length - 8, true);
  tag(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, 3200, true);
  return new Blob([data]);
}

testFor("database")("file dictation bills real seconds or complete PCM frames once and stops before a blocked upload", async () => {
  const task = "audio-" + crypto.randomUUID();
  let requests = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      await req.arrayBuffer();
      requests++;
      return Response.json({ text: "sample", usage: requests === 1 ? { seconds: 0.25, cost: { amount: 0.003, currency: "USD" } } : {} });
    },
  });
  try {
    const profile = aiModelFixture({
      id: task,
      providerId: task,
      modelId: task,
      provider: "openai-compatible",
      baseURL: `${server.url}v1`,
      model: "speech",
      kind: "transcription",
      capabilities: ["transcription"],
      pricing: { audioPerSecond: 0.02 },
    });
    const run = () =>
      runAiTranscription({
        task,
        file: pcmSample(),
        filename: "sample.wav",
        resolveModel: async () => ({ profile, provider: createAiTranscriptionProvider(profile) }),
      });
    // Other suites can have completed background calls in this database.
    await sql`UPDATE ai.cost_config SET background=jsonb_build_object('enabled',true,'warnAt',null,'stopAt',
      (SELECT round(COALESCE(sum(cost),0),6)+0.006 FROM ai.inference_calls
        WHERE kind='background' AND started_at>=now()-interval '24 hours')),
      background_stopped_at=NULL WHERE singleton`;
    expect((await run()).text).toBe("sample");
    expect((await run()).text).toBe("sample");
    await expect(run()).rejects.toMatchObject({ code: "ai_background_cost_stop", retryable: false });
    expect(requests).toBe(2);
    expect(
      await sql<
        { attempts: number | null; error_code: string }[]
      >`SELECT attempts,error_code FROM ai.structured_runs WHERE task=${task} AND status='failed'`,
    ).toEqual([{ attempts: null, error_code: "ai_background_cost_stop" }]);
    expect(
      await sql<
        { audio_ms: number; estimated: boolean; cost: number; reported_cost: number | null; reported_currency: string | null }[]
      >`SELECT audio_ms,estimated,cost::float8,reported_cost::float8,reported_currency
      FROM ai.inference_calls WHERE task=${task} ORDER BY started_at`,
    ).toEqual([
      { audio_ms: 250, estimated: false, cost: 0.005, reported_cost: 0.003, reported_currency: "USD" },
      { audio_ms: 100, estimated: true, cost: 0.002, reported_cost: null, reported_currency: null },
    ]);
  } finally {
    server.stop(true);
    await sql`UPDATE ai.cost_config SET background=NULL,background_stopped_at=NULL,background_warned=false WHERE singleton`;
    await sql`DELETE FROM ai.inference_calls WHERE task=${task}`;
    await sql`DELETE FROM ai.structured_runs WHERE task=${task}`;
  }
});
