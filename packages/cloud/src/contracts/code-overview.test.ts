import { expect, test } from "bun:test";
import { CAPABILITY_MAX_RESULT_BYTES } from "./capability-limits";
import { CODE_OVERVIEW_MAX_PAGES, codeOverviewContracts } from "./code-overview";
import { CODE_LIST_MAX_ITEMS } from "./code-owner-pages";

const schema = codeOverviewContracts.managed.data;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
const row = {
  codeId: "c_abcdefghijklmnop",
  owner: { type: "a.b", id: "owner" },
  title: "Code",
  ownerTitle: "Owner",
  state: "active",
  pauseReason: null,
  activeVersionId: "00000000-0000-4000-8000-000000000001",
  waitingVersion: Number.MAX_SAFE_INTEGER,
  pages: Array.from({ length: CODE_OVERVIEW_MAX_PAGES }, () => ({
    title: "界".repeat(200),
    href: `/code/c_abcdefghijklmnop/${"p".repeat(199)}`,
  })),
  pageCount: Number.MAX_SAFE_INTEGER,
  lastRunAt: "2026-11-14T09:24:00.000Z",
};

test("maximum rows and preview links with maximum multi-byte titles and paths fit the response reader", () => {
  const page = schema.parse({
    items: Array.from({ length: CODE_LIST_MAX_ITEMS }, () => row),
    nextCursor: "x".repeat(2048),
    partial: false,
  });
  const size = bytes(page);
  console.info("managed maximum preview response bytes", size);
  expect(size).toBeLessThanOrEqual(CAPABILITY_MAX_RESULT_BYTES);
});

test("the schema also limits total bytes when maximum metadata would overflow even a five-link preview", () => {
  const largest = {
    ...row,
    title: "界".repeat(200),
    ownerTitle: "界".repeat(500),
    owner: { type: `a.${"b".repeat(178)}`, id: "界".repeat(512) },
  };
  const page = {
    items: Array.from({ length: CODE_LIST_MAX_ITEMS }, () => largest),
    nextCursor: "x".repeat(2048),
    partial: false,
  };
  expect(bytes(page)).toBeGreaterThan(CAPABILITY_MAX_RESULT_BYTES);
  expect(schema.safeParse(page).success).toBe(false);
  for (const character of ["界", "😀", "\u0001"])
    expect(
      schema.safeParse({
        items: [{ ...row, pauseReason: character.repeat(CAPABILITY_MAX_RESULT_BYTES) }],
        nextCursor: null,
        partial: false,
      }).success,
    ).toBe(false);
});
