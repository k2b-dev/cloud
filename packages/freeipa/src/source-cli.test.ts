import { expect, test } from "bun:test";
import type { SourcePreview } from "@k2b/cloud/contracts";
import type { SourceSwitch } from "./backend/accounts/switch";
import { previewLines, switchLines } from "./source-cli";

const preview = (accounts: number): SourcePreview => ({
  accounts: { compared: accounts, created: [], removed: [], profile: [], status: [], expiry: [] },
  coreEmailSignIn: { ends: [] },
  groups: { created: [], deleted: [], managed: [] },
  access: [],
  codePolicy: [],
  codePolicyFingerprint: "c".repeat(64),
  admins: { granted: [], revoked: [], usableCoreAdmins: 1 },
  conflicts: [],
  fingerprint: `0123456789ab${"f".repeat(52)}`,
  takeover: { accounts, maxAccounts: 1106, budgetMs: 5000 },
});

test("the preview names the size and the limit, and the confirmation link only when one attempt can carry it", () => {
  expect(previewLines(preview(290), "http://cloud.test/admin/sources/freeipa/confirm?fp=x")).toEqual([
    "Accounts: 290 (one attempt carries at most 1106).",
    "Removed accounts: 0. New accounts: 0.",
    "Deleted groups: 0. Code policy changes: 0.",
    "Access changes: 0. Administrator changes: 0.",
    "Fingerprint: 0123456789ab",
    "Confirm in Core: http://cloud.test/admin/sources/freeipa/confirm?fp=x",
  ]);
  const tooLarge = previewLines(preview(1500), "http://cloud.test/confirm");
  expect(tooLarge.at(-1)).toBe(
    "The takeover cannot run: 1500 accounts are more than one attempt may write while it holds Core's administrator lock.",
  );
  expect(tooLarge.join("\n")).not.toContain("Confirm in Core");
});

test("a size refusal says why in words and never offers a retry", () => {
  const failed: SourceSwitch = {
    id: "s",
    state: "failed",
    attempt: 1,
    reason: "too_large_for_one_attempt",
    lastReason: null,
    message: "The snapshot has 1500 accounts; one takeover attempt writes at most 1106.",
    report: null,
    createdAt: "2030-01-01T00:00:00Z",
  };
  const lines = switchLines(failed);
  expect(lines).toContain("The snapshot has 1500 accounts; one takeover attempt writes at most 1106.");
  expect(lines.at(-1)).toBe("Do not retry: the directory is too large for one takeover attempt.");
  expect(lines.join("\n")).not.toMatch(/start again/);
});
