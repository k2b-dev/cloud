import { afterAll, beforeAll, expect, test } from "bun:test";
import { bindConnections, connections, hasConnections } from "./connections";
import { connectionFixture } from "./connections.test-fixture";
import { isUsableRequestId, withAccountMark, withoutAccountMark } from "./request-id";
import { isRunningRequestId, mintRequestId, runningServiceAccount, sentRequestId, setRequestAccount, withRequestSql } from "./request-sql";

// The key of the endings. A unit test starts no platform.
const before = hasConnections() ? connections() : undefined;
beforeAll(() => bindConnections(connectionFixture()));
afterAll(() => bindConnections(before));

const robot = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
type Kind = "person" | "service_account";
const act = (kind: Kind, id: string, options?: { issued?: boolean }) =>
  setRequestAccount({ kind, id, personId: null, signInName: null, names: [] }, options);
/** Runs `work` as one request with this ID. `seen` reads the ID like an application. */
const request = async <T>(id: string | null, work: (seen: () => string | undefined) => T | Promise<T>): Promise<T> => {
  const incoming = new Request("http://app.test/", { headers: id === null ? {} : { "x-request-id": id } });
  let result: { value: T } | undefined;
  await withRequestSql(incoming, async () => {
    result = { value: await work(() => incoming.headers.get("x-request-id") ?? undefined) };
    return new Response(null, { status: 204 });
  });
  return result!.value;
};

test("the mark belongs to one account and one ID, stays the same, and goes away again", () => {
  const marked = withAccountMark("req-1", robot)!;
  expect(marked).toMatch(/^req-1~sa-[\w-]{11}$/);
  expect(marked).not.toContain(robot.slice(0, 8));
  expect(withAccountMark("req-1", robot)).toBe(marked);
  expect(withAccountMark(marked, robot)).toBe(marked);
  expect(withAccountMark("req-1", other)).not.toBe(marked);
  expect(withoutAccountMark(marked)).toBe("req-1");
  // Two requests of one account have nothing in common.
  expect(withAccountMark("req-2", robot)!.slice("req-2".length)).not.toBe(marked.slice("req-1".length));
  expect(withoutAccountMark(`${marked}~sa-AAAAAAAAAAA`)).toBe("req-1");
  // Only a whole mark at the end goes away.
  for (const id of ["req~sa-short", "~sa-AAAAAAAAAAA-more", "a~b"]) expect(withoutAccountMark(id)).toBe(id);
  // Without room for the mark there is none, and nothing is cut.
  expect(withAccountMark("x".repeat(185), robot)).toHaveLength(200);
  expect(withAccountMark("x".repeat(186), robot)).toBeNull();
  for (const id of ["", " ", "a b", "ä", "x".repeat(201)]) {
    expect(isUsableRequestId(id)).toBe(false);
    expect(withAccountMark(id, robot)).toBeNull();
  }
});

test("nobody without the secret of the installation can try out an account that they know", () => {
  const marked = withAccountMark("req-1", robot);
  try {
    bindConnections(connectionFixture({ appSecret: { current: "another installation" } }));
    expect(withAccountMark("req-1", robot)).not.toBe(marked);
    bindConnections(undefined);
    expect(withAccountMark("req-1", robot)).toBeNull();
  } finally {
    bindConnections(connectionFixture());
  }
  expect(withAccountMark("req-1", robot)).toBe(marked);
});

test("only the ID of the running request names the service account that acts in it", async () => {
  await request("req-1", async (seen) => {
    // Before the sign-in nobody acts.
    expect(runningServiceAccount(seen())).toBeNull();
    act("service_account", robot);
    const own = seen()!;
    expect(own).toBe(withAccountMark("req-1", robot)!);
    expect(runningServiceAccount(own)).toBe(robot);
    for (const id of [undefined, "", "req-1", "req-2", withAccountMark("req-1", other)!, withAccountMark("req-2", robot)!])
      expect(runningServiceAccount(id)).toBeNull();
    // Another request inside this process, such as a call to another application, does not change this one.
    await request(own, (inner) => {
      expect(inner()).toBe("req-1");
      act("service_account", other);
      expect(runningServiceAccount(own)).toBeNull();
      expect(runningServiceAccount(inner())).toBe(other);
    });
    expect(runningServiceAccount(own)).toBe(robot);
  });
  expect(runningServiceAccount(withAccountMark("req-1", robot)!)).toBeNull();
});

test("what Cloud keeps has the ID as the caller sent it, also when an application cut it", async () => {
  await request("req-1", (seen) => {
    act("service_account", robot);
    const own = seen()!;
    expect(isRunningRequestId(own)).toBe(true);
    expect(isRunningRequestId("req-1")).toBe(false);
    for (const [id, sent] of [
      [own, "req-1"],
      [own.slice(0, 10), "req-1"],
      ["req", "req"],
      ["another", "another"],
    ] as const)
      expect(sentRequestId(id)).toBe(sent);
  });
  expect(sentRequestId(withAccountMark("req-1", robot)!)).toBe("req-1");
  expect(isRunningRequestId("req-1")).toBe(false);
});

test("a person is never named, and an ID with a mark does not survive the entry", async () => {
  const robots = withAccountMark("req-1", robot)!;
  await request(robots, (seen) => {
    expect(seen()).toBe("req-1");
    act("person", other);
    expect(seen()).toBe("req-1");
    for (const id of ["req-1", robots]) expect(runningServiceAccount(id)).toBeNull();
  });
  await request(robots.slice("req-1".length), (seen) => expect(seen()).toBeUndefined());
});

test("a request without a usable ID names nobody until Cloud gives it one", async () => {
  for (const id of [null, "with space", "x".repeat(200)])
    await request(id, (seen) => {
      act("service_account", robot);
      expect(seen()).toBe(id ?? undefined);
      expect(runningServiceAccount(seen())).toBeNull();
      const minted = mintRequestId();
      expect(runningServiceAccount(minted)).toBe(robot);
      expect(runningServiceAccount(mintRequestId())).toBe(robot);
      expect(runningServiceAccount(minted)).toBeNull();
    });
});

test("an ID that Core made for this call stays as it is", async () => {
  await request("made-by-core", (seen) => {
    act("service_account", robot, { issued: true });
    expect(seen()).toBe("made-by-core");
    expect(runningServiceAccount("made-by-core")).toBe(robot);
  });
});

test("work that outlives its answer names nobody", async () => {
  const go = Promise.withResolvers<void>();
  const work = await request("req-1", (seen) => {
    act("service_account", robot);
    const own = seen();
    expect(runningServiceAccount(own)).toBe(robot);
    return { later: go.promise.then(() => runningServiceAccount(own)) };
  });
  go.resolve();
  expect(await work.later).toBeNull();
});
