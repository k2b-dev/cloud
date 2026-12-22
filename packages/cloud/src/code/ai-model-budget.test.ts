import { expect, mock, test } from "bun:test";
import type { Provider } from "@k2b/nessi";
import type { AiResolvedModel } from "../ai";
import { streamAnswer } from "../ai/answer-stream.test-fixture";
import { AiAutomationBudgetError } from "../ai/automation-budget";
import { aiModelFixture } from "../ai/model-fixture";
import { aiRequestFailure, inferenceProvider } from "../ai/quota-provider";

const consume = async (provider: Provider) => {
  for await (const _event of provider.stream({ messages: [], maxOutputTokens: 10 })) {
    /* drain */
  }
};
test("every model attempt reauthorizes before provider work and accounts only its measured usage", async () => {
  const invoked = mock(() => {}),
    check = mock(async () => ({ codeId: "article", ownerKey: "person", timeZone: "UTC", ownerLimit: 1, codeLimit: 1 }));
  const model: AiResolvedModel = {
    model: { id: "chat" },
    profile: aiModelFixture({ contextWindow: 10, pricing: { inputPerMillion: 1000, outputPerMillion: 1000 } }),
    provider: {
      name: "fixture",
      family: "openai-compatible",
      model: "chat",
      capabilities: { streaming: true, tools: true, images: false, usage: true, thinking: false },
      async *stream() {
        invoked();
        yield* streamAnswer({
          message: { role: "assistant", content: [] },
          usage: { input: 1, output: 1, total: 2 },
          finishReason: "stop",
        });
      },
    },
  };
  const finish = mock(async () => {});
  const guarded = inferenceProvider(
    model.provider,
    model.profile,
    { kind: "background", task: "article", beforeInference: check },
    {
      begin: async (_, context, _input, maxOutputTokens) => {
        expect(context.automation).toMatchObject({ codeId: "article" });
        if (invoked.mock.calls.length) throw new AiAutomationBudgetError("code_ai_budget_limit");
        return { id: crypto.randomUUID(), maxOutputTokens };
      },
      finish,
      heartbeat: async () => {},
    },
  );
  await consume(guarded);
  expect(finish).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ cost: { currency: "EUR", amount: 0.002 } }),
    "ok",
    expect.anything(),
  );
  await expect(
    consume(guarded).catch((error) => {
      throw aiRequestFailure(error);
    }),
  ).rejects.toMatchObject({ limit: "code_ai_budget_limit" });
  expect(check).toHaveBeenCalledTimes(2);
  expect(invoked).toHaveBeenCalledTimes(1);
  check.mockRejectedValue(new Error("Approval revoked"));
  await expect(consume(guarded)).rejects.toThrow();
  expect(finish).toHaveBeenCalledTimes(1);
  expect(invoked).toHaveBeenCalledTimes(1);
});
