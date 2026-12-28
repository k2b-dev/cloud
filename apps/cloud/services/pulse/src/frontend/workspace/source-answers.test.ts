import { afterEach, expect, jest, test } from "bun:test";
import { WRITE_WAIT_MS } from "../http";
import { createPulseSource, SourceCreateError } from "./source-actions";

const originalFetch = globalThis.fetch;
const answerWith = (answer: (signal: AbortSignal | null | undefined) => Promise<Response>) => {
  globalThis.fetch = Object.assign((_url: string | URL | Request, init?: RequestInit) => answer(init?.signal), {
    preconnect: () => {},
  }) as typeof fetch;
};
afterEach(() => {
  globalThis.fetch = originalFetch;
  jest.useRealTimers();
});

const input = { kind: "metrics", name: "Hall", endpointUrl: "https://node.example/metrics", scrapeIntervalSeconds: 60 } as const;
const failure = () =>
  createPulseSource("base-1", input).then(
    () => "created",
    (error: unknown) => error,
  );

// A refusal is safe to answer with another try; after a lost answer the source may exist.
for (const [status, code, kind] of [
  [400, "BAD_INPUT", "rejected"],
  [401, undefined, "rejected"],
  [413, undefined, "rejected"],
  [429, undefined, "rejected"],
  [503, "maintenance", "rejected"],
  [503, "PULSE_STORE_NOT_CONFIGURED", "rejected"],
  [408, undefined, "uncertain"],
  [500, undefined, "uncertain"],
  [502, undefined, "uncertain"],
  [503, undefined, "uncertain"],
  [503, "app_unavailable", "uncertain"],
  [504, "upstream_timeout", "uncertain"],
] as const)
  test(`an answer with ${status}${code ? ` ${code}` : ""} leaves the new source ${kind}`, async () => {
    answerWith(async () => Response.json({ code }, { status }));
    const error = await failure();
    expect(error).toBeInstanceOf(SourceCreateError);
    expect(error).toMatchObject({ kind, status });
  });

test("a new source stops waiting for an answer that never comes, once the server cannot work on it any more", async () => {
  jest.useFakeTimers();
  let signal: AbortSignal | null | undefined;
  answerWith(
    (given) =>
      new Promise((_, reject) => {
        signal = given;
        given?.addEventListener("abort", () => reject(given.reason));
      }),
  );
  const waiting = failure();
  jest.advanceTimersByTime(WRITE_WAIT_MS - 1);
  expect(signal?.aborted).toBe(false);
  jest.advanceTimersByTime(1);
  expect(signal?.aborted).toBe(true);
  // no `SourceCreateError`, so the dialog treats it as an answer that was lost
  const error = await waiting;
  expect(error).toBeInstanceOf(TypeError);
  expect(error).not.toBeInstanceOf(SourceCreateError);
});
