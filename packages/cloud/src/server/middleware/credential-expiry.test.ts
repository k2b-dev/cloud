import { afterEach, expect, jest, setSystemTime, test } from "bun:test";
import { type Context, Hono } from "hono";
import { type CredentialDeadline, credentialDeadline, credentialExpiresAt, watchCredentialExpiry } from "./app-access";
import type { AuthContext } from "./auth";

afterEach(() => {
  jest.useRealTimers();
  setSystemTime();
});
test("the known credential deadline closes a socket even with no Core event", () => {
  jest.useFakeTimers();
  const now = new Date("2026-11-12T12:00:00Z");
  setSystemTime(now);
  let expired = 0;
  const stop = watchCredentialExpiry(now.getTime() + 60_000, () => {
    expired++;
  });
  jest.advanceTimersByTime(59_999);
  expect(expired).toBe(0);
  jest.advanceTimersByTime(1);
  expect(expired).toBe(1);
  stop();
});
test("disconnect cancels the deadline", () => {
  jest.useFakeTimers();
  setSystemTime(new Date("2026-11-12T12:00:00Z"));
  let expired = false;
  const stop = watchCredentialExpiry(Date.now() + 60_000, () => {
    expired = true;
  });
  stop();
  jest.advanceTimersByTime(60_001);
  expect(expired).toBe(false);
});

const NOW = new Date("2026-11-12T12:00:00Z");
/** Runs `use` with the context of a sign-in whose credential ends in so many seconds, or never. */
const signedInFor = async (seconds: number | null, use: (c: Context<AuthContext>) => void) => {
  const app = new Hono<AuthContext>().get("/", (c) => {
    c.set("actor", {
      kind: "service_account",
      serviceAccount: {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Backup",
        owner: { kind: "organization" },
        access: "own",
        managedBy: null,
        status: "active",
        appId: null,
        resourceType: null,
        resourceId: null,
        createdBy: null,
        createdAt: NOW.toISOString(),
      },
      delegatedUser: null,
      scopes: [],
      credentialId: "22222222-2222-4222-8222-222222222222",
      credentialExpiresAt: seconds === null ? null : new Date(NOW.getTime() + seconds * 1_000).toISOString(),
    });
    use(c);
    return c.body(null, 204);
  });
  expect((await app.request("/")).status).toBe(204);
};
test.each([
  { name: "set while the connection is open", opened: null, checked: 60, ends: 60 },
  { name: "moved to earlier", opened: 600, checked: 60, ends: 60 },
  { name: "moved to later", opened: 60, checked: 600, ends: 600 },
  { name: "removed", opened: 60, checked: null, ends: null },
  { name: "unchanged", opened: 60, checked: 60, ends: 60 },
])("an open connection follows a deadline that is $name", async ({ opened, checked, ends }) => {
  jest.useFakeTimers();
  setSystemTime(NOW);
  let deadline: CredentialDeadline | undefined;
  let expired = 0;
  await signedInFor(opened, (c) => {
    deadline = credentialDeadline(c);
  });
  deadline?.watch(() => expired++);
  await signedInFor(checked, (c) => deadline?.renew(credentialExpiresAt(c)));
  jest.advanceTimersByTime((ends ?? 86_400) * 1_000 - 1);
  expect(expired).toBe(0);
  jest.advanceTimersByTime(86_400_000);
  expect(expired).toBe(ends === null ? 0 : 1);
});
test("a check that ends after the connection starts no new timer", async () => {
  jest.useFakeTimers();
  setSystemTime(NOW);
  let deadline: CredentialDeadline | undefined;
  let expired = 0;
  await signedInFor(null, (c) => {
    deadline = credentialDeadline(c);
  });
  deadline?.watch(() => expired++)();
  await signedInFor(60, (c) => deadline?.renew(credentialExpiresAt(c)));
  jest.advanceTimersByTime(61_000);
  expect(expired).toBe(0);
});
