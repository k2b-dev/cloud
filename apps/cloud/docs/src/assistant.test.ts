import { afterAll, afterEach, beforeAll, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFibelApp, type FibelApp } from "@k2b/fibel";
import { providerFromEnv } from "@k2b/fibel/plugins";
import { cloudAssistant } from "./assistant";

// The website's assistant with its real limits, against a model that the test answers for. Timers are frozen, so a
// wait of 30 seconds takes no time.

let root: string;
let app: FibelApp;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "cloud-assistant-"));
  await Bun.write(join(root, "docs", "index.md"), "# Home\n");
});
afterAll(() => rm(root, { recursive: true, force: true }));

beforeEach(async () => {
  app = await createFibelApp({
    title: "Cloud",
    root,
    plugins: [cloudAssistant(providerFromEnv({ FIBEL_AI_PROVIDER: "openai", FIBEL_AI_MODEL: "test", OPENAI_API_KEY: "test" }))],
  });
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

/** Answers each call of the model; `call` counts from 1. */
const model = (answer: (call: number) => Response | Promise<Response>) => {
  let calls = 0;
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => answer(++calls), { preconnect: fetch.preconnect }));
};

const event = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const lastWords = (content: string) => `${event({ content })}${event({}, "stop")}data: [DONE]\n\n`;
const reply = (body: string | ReadableStream<Uint8Array>) => new Response(body, { headers: { "Content-Type": "text/event-stream" } });
const search = (call: number) =>
  reply(
    `${event({ tool_calls: [{ index: 0, id: `call_${call}`, type: "function", function: { name: "search_docs", arguments: JSON.stringify({ query: `backup ${call}` }) } }] })}${event({}, "tool_calls")}data: [DONE]\n\n`,
  );

const ask = () =>
  app.fetch(
    new Request("http://localhost/_fibel/assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "How do I back up Cloud?", locale: "en", page: "/" }),
    }),
  );

test("a model that needs 30 seconds before the first word is answered", async () => {
  const asked = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<Response>();
  model(() => {
    asked.resolve();
    return answer.promise;
  });
  const text = (async () => (await ask()).text())();
  await asked.promise;
  jest.advanceTimersByTime(30_000);
  answer.resolve(reply(lastWords("Back up the database.")));

  expect(await text).toContain("Back up the database.");
  expect(await text).toContain('"type":"done"');
});

test("an answer that pauses for 30 seconds in the middle arrives whole", async () => {
  const encoder = new TextEncoder();
  let provider!: ReadableStreamDefaultController<Uint8Array>;
  model(() =>
    reply(
      new ReadableStream({
        start(controller) {
          provider = controller;
          controller.enqueue(encoder.encode(event({ content: "First half. " })));
        },
      }),
    ),
  );
  const response = await ask();
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (!text.includes("First half.")) text += decoder.decode((await reader.read()).value);
  // Let the assistant start to wait for the next bytes.
  await new Promise((resolve) => setImmediate(resolve));
  jest.advanceTimersByTime(30_000);
  provider.enqueue(encoder.encode(lastWords("Second half.")));
  provider.close();
  for (let part = await reader.read(); !part.done; part = await reader.read()) text += decoder.decode(part.value);

  expect(text).toContain("Second half.");
  expect(text).toContain('"type":"done"');
});

test("two questions that are still waiting do not lock out a third reader", async () => {
  const bothWaiting = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<void>();
  model(async (call) => {
    if (call === 2) bothWaiting.resolve();
    // The first two calls are the readers who left: their model has not answered yet.
    if (call < 3) await answer.promise;
    return reply(lastWords("Back up the database."));
  });
  const waiting = [(async () => (await ask()).text())(), (async () => (await ask()).text())()];
  await bothWaiting.promise;

  const third = await ask();

  expect(third.status).toBe(200);
  expect(await third.text()).toContain('"type":"done"');
  answer.resolve();
  await Promise.all(waiting);
});

test("a long answer has room beyond the 600 tokens of Fibel's default", async () => {
  let asked: unknown;
  spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (_url: unknown, init?: RequestInit) => {
        asked = JSON.parse(String(init?.body));
        return reply(lastWords("Upgrade like this."));
      },
      { preconnect: fetch.preconnect },
    ),
  );

  await (await ask()).text();

  expect(asked).toMatchObject({ max_completion_tokens: 2000 });
});

test("a question that takes five turns of the model is answered", async () => {
  model((call) => (call < 5 ? search(call) : reply(lastWords("Back up the database."))));

  const text = await (await ask()).text();

  expect(text).not.toContain("max_turns");
  expect(text).toContain('"type":"done"');
});

test("the styles of the assistant are ASCII, so the production build keeps the dots that show it is waiting", async () => {
  // Bun writes other characters of a `String.raw` as \u escapes, which CSS shows as letters.
  const styles = await (await app.fetch(new Request("http://localhost/_fibel/assistant.css"))).text();

  expect(styles).toContain(String.raw`content: "\2022\2022\2022"`);
  expect(styles).toMatch(/^[\x00-\x7F]*$/);
});
