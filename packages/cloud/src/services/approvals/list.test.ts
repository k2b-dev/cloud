import { expect, test } from "bun:test";
import { reviewFixture } from "../../_internal/capability-review.test-fixture";
import {
  APPROVALS_PAGE_SIZE,
  ApprovalCountsSchema,
  ApprovalDecisionInputSchema,
  ApprovalListQuerySchema,
  ApprovalPageSchema,
} from "../../contracts/approvals";
import { decodeApprovalCursor, encodeApprovalCursor } from "./cursor";
import { type PendingApprovalRow, presentPendingApproval } from "./list";

const row: PendingApprovalRow = {
  kind: "action",
  canApprove: true,
  soleAdmin: false,
  requesterHref: null,
  id: crypto.randomUUID(),
  appId: "mail",
  action: "draft.send",
  argsDigest: "stored-digest",
  requesterAppId: "assistant",
  assurance: "standard",
  sentence: "Mail: Send draft",
  details: { message: "Send it?" },
  storedReview: null,
  createdAt: new Date("2026-10-11T10:00:00Z"),
  expiresAt: new Date("2026-10-11T11:00:00Z"),
  cursorCreatedAt: "2026-10-11T10:00:00.123456Z",
  conversationShortId: "ab12345678",
  conversationTitle: "Send a letter",
  requesterTitle: "Send a letter",
  allowChat: null,
  allowAlways: true,
  rememberToolName: null,
  toolName: "mail.draft.send",
  runConfig: { kind: "chat", input: "Send" },
};

test("approval cursors preserve timestamp precision and reject malformed input", () => {
  const cursor = { createdAt: row.cursorCreatedAt, id: row.id };
  expect(decodeApprovalCursor(encodeApprovalCursor(cursor))).toEqual(cursor);
  for (const invalid of ["", "!", "e30", "x".repeat(201), Buffer.from(JSON.stringify({ ...cursor, id: "bad" })).toString("base64url")])
    expect(decodeApprovalCursor(invalid)).toBeNull();
});

test("the presenter uses registry presentation, validates reviews, and applies chat remember policy", () => {
  const approval = presentPendingApproval(row, []);
  expect(presentPendingApproval(row, [{ id: "mail", name: "Post", icon: "ti ti-mail" }]).app).toEqual({
    id: "mail",
    name: "Post",
    icon: "ti ti-mail",
  });
  expect(approval.app).toEqual({ id: "mail", name: "mail", icon: null });
  expect(approval.requester).toEqual({
    kind: "chat",
    appId: "assistant",
    title: "Send a letter",
    href: "/app/assistant?conversation=ab12345678",
  });
  expect(approval.remember).toEqual({ chat: true, always: true, website: false });
  expect(
    presentPendingApproval({ ...row, details: { bad: true }, assurance: "confirm", rememberToolName: "website:read" }, []).remember,
  ).toEqual({ chat: false, always: false, website: true });
  expect(presentPendingApproval({ ...row, details: { bad: true } }, []).review).toBeNull();
  expect(presentPendingApproval({ ...row, allowChat: false }, []).remember.chat).toBe(false);
});

test("the supplied approval contract bounds pages and validates decisions and counts", () => {
  const item = presentPendingApproval(row, []);
  expect(ApprovalPageSchema.safeParse({ items: [item], nextCursor: null, count: 1, elsewhere: 0 }).success).toBe(true);
  expect(
    ApprovalPageSchema.safeParse({
      items: Array.from({ length: APPROVALS_PAGE_SIZE + 1 }, () => item),
      nextCursor: null,
      count: 21,
      elsewhere: 0,
    }).success,
  ).toBe(false);
  expect(ApprovalListQuerySchema.safeParse({ app: "mail", link: "/app/mail?draft=one", cursor: "cursor" }).success).toBe(true);
  expect(ApprovalListQuerySchema.safeParse({ link: "https://example.test" }).success).toBe(false);
  expect(ApprovalListQuerySchema.safeParse({ limit: 100 }).success).toBe(false);
  expect(ApprovalDecisionInputSchema.safeParse({ approved: true, remember: "chat" }).success).toBe(true);
  expect(ApprovalDecisionInputSchema.safeParse({ approved: true, remember: "website" }).success).toBe(false);
  expect(ApprovalCountsSchema.safeParse({ total: 2, apps: { mail: 2, assistant: 2 } }).success).toBe(true);
  expect(ApprovalCountsSchema.safeParse({ total: 2, apps: { mail: 0 } }).success).toBe(false);
});

test("fills only the returned new review reason from policy, keeping the approval snapshot and legacy review intact", () => {
  const review = reviewFixture();
  const before = JSON.stringify(review);
  const presented = presentPendingApproval({ ...row, details: review }, [], { ask: "sends" });
  expect(presented.review).toEqual({ ...review, ask: "sends" });
  expect(JSON.stringify(review)).toBe(before);
  expect(ApprovalPageSchema.safeParse({ items: [presented], nextCursor: null, count: 1, elsewhere: 0 }).success).toBe(true);
  expect(presentPendingApproval({ ...row, details: { ...review, ask: "sensitive" } }, [], { ask: "sends" }).review).toEqual({
    ...review,
    ask: "sensitive",
  });
  expect(presentPendingApproval(row, [], { ask: "sends" }).review).toEqual({ message: "Send it?" });
});

test("the stored call review wins over current or missing policy without changing the approval snapshot", () => {
  const review = reviewFixture();
  const storedReview = { ...review, ask: "sensitive" as const };
  const pending = { ...row, details: review, storedReview };
  const before = JSON.stringify(pending);
  expect(presentPendingApproval(pending, [], { ask: "sends" }).review).toEqual(storedReview);
  expect(presentPendingApproval(pending, []).review).toEqual(storedReview);
  expect(JSON.stringify(pending)).toBe(before);
  expect(
    presentPendingApproval({ ...row, storedReview: { legacy: { question: "Send it?", rows: [] } } }, [], { ask: "sends" }).review,
  ).toEqual({ message: "Send it?" });
});

test("a missing stored call review falls back to current policy", () => {
  const review = reviewFixture();
  expect(presentPendingApproval({ ...row, details: review, storedReview: null }, [], { ask: "sends" }).review).toEqual({
    ...review,
    ask: "sends",
  });
  expect(presentPendingApproval({ ...row, details: review, storedReview: null }, []).review).toEqual(review);
});

test("a standalone Code review links to its owner and never inherits remembered chat choices", () => {
  const approval = presentPendingApproval(
    {
      ...row,
      kind: "code_version",
      canApprove: false,
      requesterHref: "/code/report/",
      requesterTitle: "Report version 2",
      conversationShortId: null,
      conversationTitle: null,
      assurance: "confirm",
      allowAlways: true,
      allowChat: true,
      rememberToolName: "website:read",
    },
    [],
  );
  expect(approval.requester).toEqual({ kind: "code_version", appId: "assistant", title: "Report version 2", href: "/code/report/" });
  expect(approval.canApprove).toBe(false);
  expect(approval.remember).toEqual({ chat: false, always: false, website: false });
  expect(ApprovalPageSchema.safeParse({ items: [approval], nextCursor: null, count: 1, elsewhere: 0 }).success).toBe(true);
});

test("the sole-admin presenter exposes the mandatory localized notice without remembered choices", () => {
  const approval = presentPendingApproval({ ...row, kind: "code_version", soleAdmin: true, canApprove: true }, [], undefined, "de");
  expect(approval.canApprove).toBe(true);
  expect(approval.soleAdminNotice).toBe("Diese Freigabe betrifft den eigenen Code. Es gibt keinen zweiten Cloud-Admin, der ihn prüft.");
  expect(approval.remember).toEqual({ chat: false, always: false, website: false });
  expect(presentPendingApproval(row, []).soleAdminNotice).toBeUndefined();
});
