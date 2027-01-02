import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { type Msg, type NatsConnection, TimeoutError } from "@nats-io/transport-node";
import { deleteStreams, deleteTestNamespace, type StreamInfo, staleAfterMs, staleTestNamespaces } from "./test-sync";

const now = Date.parse("2026-09-27T12:00:00Z");
const old = new Date(now - staleAfterMs - 1).toISOString();
const recent = new Date(now - staleAfterMs + 60_000).toISOString();

const stream = (name: string, namespace: string | undefined, created: string): StreamInfo => ({
  config: { name, ...(namespace ? { metadata: { "sync.namespace": namespace } } : {}) },
  created,
});

describe("staleTestNamespaces", () => {
  test("selects only test namespaces whose every stream is old", () => {
    const stale = staleTestNamespaces(
      [
        stream("A1", "test-0a1b2c3d", old),
        stream("A2", "test-0a1b2c3d", old),
        stream("B1", "test-0a1b2c3d-spaces-events-12345678", old),
        stream("C1", "test-mail-live", old),
        stream("C2", "test-mail-live", recent),
        stream("D1", "dev", old),
        stream("E1", "prod-test-1", old),
        stream("F1", undefined, old),
      ],
      now,
    );
    expect([...stale]).toEqual([
      ["test-0a1b2c3d", ["A1", "A2"]],
      ["test-0a1b2c3d-spaces-events-12345678", ["B1"]],
    ]);
  });

  test("keeps a stream whose creation time cannot be read", () => {
    expect(staleTestNamespaces([stream("A1", "test-0a1b2c3d", "")], now).size).toBe(0);
  });
});

test("deleteTestNamespace refuses a namespace outside the test prefix", async () => {
  await expect(deleteTestNamespace("dev")).rejects.toThrow('Refusing to delete Sync namespace "dev"');
});

/**
 * A stand-in for the broker that takes `answerAfterMs` for each subject. An answer past the request limit ends as it
 * does in the NATS client, with its TimeoutError, without anybody waiting for the time itself.
 */
const broker = (answerAfterMs: (subject: string) => number, body: (subject: string) => unknown = () => ({ success: true })) => {
  const asked: string[] = [];
  const request: NatsConnection["request"] = async (subject, _payload, options) => {
    asked.push(subject);
    if (answerAfterMs(subject) > (options?.timeout ?? 0)) throw new TimeoutError();
    const reply = JSON.stringify(body(subject));
    return { json: <T>() => JSON.parse(reply) as T } as Msg;
  };
  return { asked, request };
};

const deleteOf = (name: string) => `$JS.API.STREAM.DELETE.${name}`;
const slowDeletes = ["KV_a", "KV_b"].map(deleteOf);
const slow = (subject: string) => (slowDeletes.includes(subject) ? 9_900 : 1);

describe("deleteStreams", () => {
  let warn: ReturnType<typeof spyOn<Console, "warn">>;
  beforeEach(() => {
    warn = spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());
  const logged = () => warn.mock.calls.map((call) => call.join(" ")).join("\n");

  test("names a stream whose delete is answered late and goes on with the next one", async () => {
    const connection = broker(slow);
    expect(await deleteStreams(connection, ["KV_a", "KV_c"])).toBe(1);
    expect(connection.asked).toEqual([deleteOf("KV_a"), "$JS.API.INFO", deleteOf("KV_c")]);
    expect(logged()).toContain("Deleting JetStream stream KV_a got no answer within the 5000 ms request limit");
    expect(logged()).toContain("a later `bun run test` removes it");
  });

  test("goes on when one delete is never answered while the server answers other questions", async () => {
    const connection = broker((subject) => (subject === deleteOf("KV_a") ? Number.POSITIVE_INFINITY : 1));
    expect(await deleteStreams(connection, ["KV_a"])).toBe(0);
    expect(logged()).toContain("KV_a");
  });

  test("leaves the other streams to a later run after the second late delete", async () => {
    const connection = broker(slow);
    expect(await deleteStreams(connection, ["KV_a", "KV_b", "KV_c", "KV_d"])).toBe(0);
    expect(connection.asked).toEqual([deleteOf("KV_a"), "$JS.API.INFO", deleteOf("KV_b"), "$JS.API.INFO"]);
    expect(logged()).toContain("Leaving 2 more stream(s) to a later `bun run test`: KV_c, KV_d");
  });

  test("fails when the server answers nothing any more", async () => {
    const connection = broker(() => Number.POSITIVE_INFINITY);
    await expect(deleteStreams(connection, ["KV_a", "KV_b"])).rejects.toThrow(
      "Deleting JetStream stream KV_a failed with a 5000 ms request limit: timeout",
    );
    expect(connection.asked).toEqual([deleteOf("KV_a"), "$JS.API.INFO"]);
  });

  test("fails when the server answers the one more question with an error", async () => {
    const connection = broker(slow, () => ({ error: { description: "jetstream not enabled" } }));
    await expect(deleteStreams(connection, ["KV_a"])).rejects.toThrow("Deleting JetStream stream KV_a failed with a 5000 ms");
  });

  test("fails at once when the request fails for another reason than time", async () => {
    const asked: string[] = [];
    const closed = {
      request: async (subject: string): Promise<Msg> => {
        asked.push(subject);
        throw new Error("closed connection");
      },
    };
    await expect(deleteStreams(closed, ["KV_a"])).rejects.toThrow("request limit: closed connection");
    expect(asked).toEqual([deleteOf("KV_a")]);
  });

  test("fails when the server refuses a delete", async () => {
    const connection = broker(
      () => 1,
      () => ({ error: { err_code: 10_048, description: "stream is sealed" } }),
    );
    await expect(deleteStreams(connection, ["KV_a"])).rejects.toThrow("Deleting JetStream stream KV_a failed: stream is sealed");
  });

  test("accepts a stream that somebody else deleted first", async () => {
    const connection = broker(
      () => 1,
      () => ({ error: { err_code: 10_059, description: "stream not found" } }),
    );
    expect(await deleteStreams(connection, ["KV_a", "KV_b"])).toBe(2);
    expect(logged()).toBe("");
  });
});
