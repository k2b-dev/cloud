import { afterEach, describe, expect, test } from "bun:test";
import { AiStreamError, aiSseConversationStreamTransport, parseAiSse, subscribeAiStream } from "./transport";

const originalSetTimeout = globalThis.setTimeout;
const originalClearTimeout = globalThis.clearTimeout;
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.setTimeout = originalSetTimeout;
  globalThis.clearTimeout = originalClearTimeout;
  globalThis.fetch = originalFetch;
});

/** Records every timer instead of running it, so a scheduled reconnect is observable. */
const captureTimers = () => {
  const timers: Array<{ callback: () => void; delay: number } | null> = [];
  globalThis.setTimeout = ((callback: () => void, delay = 0) => {
    timers.push({ callback, delay });
    return timers.length;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id: number) => {
    timers[id - 1] = null;
  }) as typeof clearTimeout;
  return timers;
};

const settle = async () => {
  for (let i = 0; i < 10; i++) await originalSetTimeout(() => undefined, 0);
};

describe("AI stream transport lifecycle", () => {
  test("the page names the view level it draws, so a newer Core sends other blocks as text", () => {
    captureTimers();
    let sent: Headers | undefined;
    const stream = subscribeAiStream({
      url: "/stream",
      fetch: (_url, init) => {
        sent = new Headers(init.headers);
        return new Promise(() => {});
      },
      onEvent: () => undefined,
    });
    stream.close();
    expect(sent?.get("Accept")).toBe("text/event-stream");
    expect(sent?.get("x-cloud-view-level")).toBe("3");
  });

  test("abort cancels a reader even when the server sends no more chunks", async () => {
    const abort = new AbortController();
    let cancelled = false;
    const stream = parseAiSse(
      new Response(
        new ReadableStream({
          cancel() {
            cancelled = true;
          },
        }),
      ),
      abort.signal,
    );
    const pending = stream.next();
    abort.abort();
    expect(await pending).toEqual({ done: true, value: undefined });
    expect(cancelled).toBe(true);
  });
  test("parses split SSE chunks and ignores heartbeat comments", async () => {
    const encoder = new TextEncoder();
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(': heartbeat\n\nevent: turn_started\ndata: {"v":1,"type":"turn_started","con'));
          controller.enqueue(
            encoder.encode(
              'versationId":"Chat01","turnId":"Turn01","attempt":1,"seq":1,"modelId":"m","providerModel":"p"}\n\nevent: turn_finished\ndata: {"v":1,"type":"turn_finished","conversationId":"Chat01","turnId":"Turn01","attempt":1,"seq":2,"status":"completed","error":null}\n\n',
            ),
          );
          controller.close();
        },
      }),
    );
    const events = [];

    for await (const event of parseAiSse(response, new AbortController().signal)) events.push(event);

    expect(events.map((event) => event.type)).toEqual(["turn_started", "turn_finished"]);
  });

  test("emits nothing after close when an in-flight connection resolves late", async () => {
    let resolveFetch!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const statuses: string[] = [];
    const events: unknown[] = [];

    const stream = subscribeAiStream({
      url: "/stream",
      fetch: () => response,
      onStatus: (status) => statuses.push(status),
      onEvent: (event) => events.push(event),
    });

    expect(statuses).toEqual(["connecting"]);
    stream.close();
    resolveFetch(new Response(new ReadableStream(), { status: 200 }));
    await Promise.resolve();
    await Promise.resolve();

    expect(statuses).toEqual(["connecting"]);
    expect(events).toEqual([]);
  });

  test("abandons a stuck connection attempt and continues reconnecting", async () => {
    const timers: Array<{ callback: () => void; delay: number } | null> = [];
    globalThis.setTimeout = ((callback: () => void, delay = 0) => {
      timers.push({ callback, delay });
      return timers.length;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id: number) => {
      timers[id - 1] = null;
    }) as typeof clearTimeout;

    const attempts: AbortSignal[] = [];
    const statuses: string[] = [];
    const stream = subscribeAiStream({
      url: "/stream",
      fetch: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init.signal!;
          attempts.push(signal);
          signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
        }),
      onStatus: (status) => statuses.push(status),
      onEvent: () => undefined,
    });

    expect(attempts).toHaveLength(1);
    expect(timers[0]?.delay).toBe(10_000);
    timers[0]?.callback();
    await Promise.resolve();
    await Promise.resolve();

    const reconnectTimer = timers.find((timer) => timer?.delay === 500);
    expect(reconnectTimer).toBeDefined();
    reconnectTimer?.callback();
    await Promise.resolve();

    expect(attempts).toHaveLength(2);
    expect(statuses).toEqual(["connecting", "reconnecting"]);
    stream.close();
  });

  for (const [status, code] of [
    [401, "login_required"],
    [403, "access_denied"],
    [404, "not_found"],
  ] as const) {
    test(`stops and reports ${code} instead of reconnecting after HTTP ${status}`, async () => {
      const timers = captureTimers();
      let attempts = 0;
      const statuses: string[] = [];
      const errors: unknown[] = [];

      const stream = subscribeAiStream({
        url: "/stream",
        fetch: async () => {
          attempts++;
          return Response.json({ message: "Server-owned reason" }, { status });
        },
        onStatus: (next) => statuses.push(next),
        onEvent: () => undefined,
        onError: (error) => errors.push(error),
      });
      await settle();

      expect(attempts).toBe(1);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toBeInstanceOf(AiStreamError);
      expect(errors[0]).toMatchObject({ code, message: "Server-owned reason" });
      expect(timers.filter((timer) => timer !== null && timer.delay !== 10_000)).toEqual([]);
      expect(statuses).toEqual(["connecting"]);
      stream.close();
    });
  }

  test("a live app-access denial stops the stream and reports a visible terminal error", async () => {
    const timers = captureTimers();
    const events: unknown[] = [];
    const errors: AiStreamError[] = [];
    let attempts = 0;
    const stream = subscribeAiStream({
      url: "/stream",
      fetch: async () => {
        attempts++;
        return new Response('event: error\ndata: {"code":"app_access_denied","app":"assistant","message":"Ask an access manager."}\n\n');
      },
      onEvent: (event) => events.push(event),
      onError: (error) => errors.push(error),
    });
    await settle();
    expect(events).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ code: "access_denied", message: "Ask an access manager." });
    expect(attempts).toBe(1);
    expect(timers.filter((timer) => timer !== null)).toEqual([]);
    stream.close();
  });

  test("falls back to a stable message when the error body is not JSON", async () => {
    captureTimers();
    const errors: AiStreamError[] = [];
    subscribeAiStream({
      url: "/stream",
      fetch: async () => new Response("<html>gateway</html>", { status: 403 }),
      onEvent: () => undefined,
      onError: (error) => errors.push(error),
    });
    await settle();

    expect(errors.map((error) => [error.code, error.message])).toEqual([["access_denied", "AI stream failed: 403"]]);
  });

  test("keeps reconnecting after a transient server failure", async () => {
    const timers = captureTimers();
    const errors: unknown[] = [];
    subscribeAiStream({
      url: "/stream",
      fetch: async () => new Response(null, { status: 503 }),
      onEvent: () => undefined,
      onError: (error) => errors.push(error),
    });
    await settle();

    expect(errors).toEqual([]);
    expect(timers.some((timer) => timer?.delay === 500)).toBe(true);
  });

  test("the default conversation transport forwards terminal errors to its subscriber", async () => {
    captureTimers();
    globalThis.fetch = (async () => Response.json({ message: "Conversation not found" }, { status: 404 })) as unknown as typeof fetch;
    const errors: AiStreamError[] = [];

    const stream = aiSseConversationStreamTransport.subscribe({
      conversationId: "Chat01",
      url: "/stream",
      onEvent: () => undefined,
      onError: (error) => errors.push(error as AiStreamError),
    });
    await settle();

    expect(errors.map((error) => [error.code, error.message])).toEqual([["not_found", "Conversation not found"]]);
    stream.close();
  });
});
