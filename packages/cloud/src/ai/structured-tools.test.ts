import { expect, mock, test } from "bun:test";
import { defineTool, type Provider, RequestBlockedError } from "@k2b/nessi";
import type { GenerateRequest } from "@k2b/nessi/ai";
import { z } from "zod";
import { streamAnswer } from "./answer-stream.test-fixture";
import { aiModelFixture } from "./model-fixture";
import { type AiRunFileRef, AiRunReadInput, createAiRunFiles } from "./run-files";
import { runStructuredTools } from "./structured-tools";

function fixture(turns: Array<Array<{ name: string; args: Record<string, unknown> }>>, snapshots = false) {
  const requests: GenerateRequest[] = [];
  const provider: Provider = {
    name: "fixture",
    family: "openai-compatible",
    model: "fixture",
    capabilities: { streaming: true, tools: true, images: true, thinking: false, usage: true },
    contextWindow: 100_000,
    async *stream(request) {
      requests.push(request);
      const calls = turns[requests.length - 1] ?? [];
      if (snapshots) yield { type: "usage", usage: { input: 8, output: 2, total: 10 } };
      yield* streamAnswer({
        message: {
          role: "assistant",
          content: calls.map((call, i) => ({ type: "tool_call" as const, id: `call-${requests.length}-${i}`, ...call })),
        },
        usage: { input: 10, output: 2, total: 12 },
        finishReason: "tool_use",
      });
    },
  };
  const execute = mock(async () => ({ evidence: "untrusted content" }));
  const tool = defineTool({
    name: "bound",
    description: "Read the bound target",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ evidence: z.string() }).strict(),
  }).server(execute);
  const run = () =>
    runStructuredTools({
      task: "fixture",
      provider,
      tools: [tool],
      maxTurns: 3,
      input: "Extract evidence",
      output: z.object({ answer: z.string().max(10) }).strict(),
      additionalInput: () => [{ type: "file", mediaType: "image/png", data: "YQ==" }],
    });
  return { requests, execute, run, provider };
}

test("a policy stop in a structured tool loop neither retries nor masquerades as invalid output", async () => {
  const f = fixture([]);
  let attempts = 0;
  f.provider.stream = async function* () {
    attempts++;
    throw new RequestBlockedError({ reason: "quota_exhausted", private: "provider metadata" });
  };
  await expect(f.run()).rejects.toMatchObject({ code: "quota_exhausted" });
  expect(attempts).toBe(1);
  expect(f.execute).not.toHaveBeenCalled();
});

test("structured loop executes typed tools and injects acquired images into the next model turn", async () => {
  const f = fixture([[{ name: "bound", args: {} }], [{ name: "submit_result", args: { answer: "ok" } }]]);
  const result = await f.run();
  expect(result.output).toEqual({ answer: "ok" });
  expect(result.usage).toEqual({ input: 20, output: 4, total: 24 });
  expect(f.execute).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(f.requests[1]!.messages)).toContain('"mediaType":"image/png"');
  expect(JSON.stringify(f.requests[1]!.messages)).toContain("untrusted content");
});

test("submission is terminal even when the model sends more tools in the same response", async () => {
  const f = fixture([
    [
      { name: "submit_result", args: { answer: "ok" } },
      { name: "bound", args: {} },
    ],
  ]);
  expect((await f.run()).output).toEqual({ answer: "ok" });
  expect(f.execute).not.toHaveBeenCalled();
  expect(f.requests).toHaveLength(1);
});

test("invalid output and a model that never submits exhaust the bounded turns", async () => {
  const f = fixture(Array.from({ length: 3 }, () => [{ name: "submit_result", args: { answer: "too long an answer" } }]));
  await expect(f.run()).rejects.toThrow("run limit");
  expect(f.requests).toHaveLength(3);
});

test("the model sees foreign-ref and owning-app refusals, while only the admitted ref reaches the reader", async () => {
  const known = { id: "sealed-known", mediaType: "text/plain", size: 5 };
  const foreign = { ...known, id: "sealed-other-run" };
  const f = fixture([
    [{ name: "read_file", args: { ref: foreign } }],
    [{ name: "read_file", args: { ref: known } }],
    [{ name: "submit_result", args: { answer: "denied" } }],
  ]);
  const read = mock(async (_ref: AiRunFileRef) => {
    throw Object.assign(new Error("code_file_source_refused (403)"), { code: "code_file_source_refused", status: 403 });
  });
  const files = createAiRunFiles({
    read,
    describe: async () => "",
    model: { profile: aiModelFixture() },
    maxInputTokens: 10_000,
    signal: new AbortController().signal,
  });
  files.add({ input: known });
  const result = await runStructuredTools({
    task: "file-refusals",
    provider: f.provider,
    tools: [defineTool({ name: "read_file", description: "Read an admitted ref", inputSchema: AiRunReadInput }).server(files.read)],
    maxTurns: 3,
    input: JSON.stringify({ file: known }),
    output: z.object({ answer: z.string().max(10) }).strict(),
  });
  expect(result.output.answer).toBe("denied");
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0]![0]).toEqual(known);
  expect(JSON.stringify(f.requests[1]!.messages)).toContain("code_file_not_in_run");
  expect(JSON.stringify(f.requests[2]!.messages)).toContain("code_file_source_refused (403)");
});

test("structured loops keep only the latest usage snapshot per provider turn", async () => {
  const f = fixture([[{ name: "bound", args: {} }], [{ name: "submit_result", args: { answer: "ok" } }]], true);
  expect((await f.run()).usage).toEqual({ input: 20, output: 4, total: 24 });
});
