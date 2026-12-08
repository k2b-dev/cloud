import { expect, test } from "bun:test";
import type { SourcePreview } from "@k2b/cloud/contracts";
import type { SourceSwitch } from "./backend/accounts/switch";
import { previewLines, switchLines } from "./source-cli";

const preview = (accounts: number, budgetMs: number, pendingRequests = 0): SourcePreview => ({
  accounts: { compared: accounts, created: [], removed: [], profile: [], status: [], expiry: [] },
  coreEmailSignIn: { ends: [] },
  groups: { created: [], deleted: [], managed: [] },
  access: [],
  codePolicy: [],
  codePolicyFingerprint: "c".repeat(64),
  admins: { granted: [], revoked: [], usableCoreAdmins: 1 },
  conflicts: [],
  fingerprint: `0123456789ab${"f".repeat(52)}`,
  takeover: { accounts, groups: 40, budgetMs, maxBudgetMs: 30_000 },
  pendingRequests,
});

const failed = (overrides: Partial<SourceSwitch>): SourceSwitch => ({
  id: "s",
  state: "failed",
  attempt: 1,
  reason: null,
  lastReason: null,
  message: null,
  report: null,
  syncError: null,
  createdAt: "2030-01-01T00:00:00Z",
  ...overrides,
});

test("the preview names the size and the limit, and the confirmation link only when one attempt can carry it", () => {
  expect(previewLines(preview(290, 8_400), "http://cloud.test/admin/sources/freeipa/confirm?fp=x")).toEqual([
    "Accounts: 290. Groups: 40. One attempt needs 9 s of at most 30 s.",
    "Removed accounts: 0. New accounts: 0.",
    "Deleted groups: 0. Code policy changes: 0.",
    "Open account requests in Core: 0.",
    "Access changes: 0. Administrator changes: 0.",
    "Fingerprint: 0123456789ab",
    "Confirm in Core: http://cloud.test/admin/sources/freeipa/confirm?fp=x",
  ]);
  const tooLarge = previewLines(preview(1500, 40_400), "http://cloud.test/confirm");
  expect(tooLarge.at(-1)).toBe(
    "The takeover cannot run: one attempt would hold Core's administrator lock longer than it may, for this many accounts and groups.",
  );
  expect(tooLarge.join("\n")).not.toContain("Confirm in Core");
});

test("open account requests in Core are named first: the takeover refuses while any are open", () => {
  const lines = previewLines(preview(290, 8_400, 2), "http://cloud.test/confirm");
  expect(lines).toContain("Open account requests in Core: 2.");
  expect(lines.at(-3)).toBe("Accept or deny the open account requests in Core first: the takeover refuses while any are open.");
  expect(switchLines(failed({ reason: "pending_requests" })).at(-1)).toBe(
    "Accept or deny the open account requests in Core, then start again with the same ticket while it lasts.",
  );
});

test("a size refusal says why in words and never offers a retry", () => {
  const message =
    "The snapshot has 1500 accounts and 40 groups; one takeover attempt would need 41 s and may hold Core's administrator lock at most 30 s.";
  const lines = switchLines(failed({ reason: "too_large_for_one_attempt", message }));
  expect(lines).toContain(message);
  expect(lines.at(-1)).toBe("Do not retry: the directory is too large for one takeover attempt.");
  expect(lines.join("\n")).not.toMatch(/start again/);
});

test("a takeover whose first sync did not start says how to finish it", () => {
  expect(switchLines(failed({ state: "switched", syncError: "NATS is unavailable" }))).toEqual([
    "Takeover s is done: FreeIPA manages the accounts.",
    "The first sync did not start: NATS is unavailable",
    "Start the takeover again without a ticket (cld freeipa source switch --yes); it starts the first sync.",
  ]);
});
