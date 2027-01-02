import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { AccessEntry } from "../contracts/shared";

registerSsrTestPlugin({ dev: true, rootDir: mkdtempSync(join(tmpdir(), "access-list-v2-")) });
const { AccessList } = await import("./v2");
const { LocaleProvider } = await import("@k2b/ui");

const entry = (id: number, principal: AccessEntry["principal"], permission: AccessEntry["permission"], extra: Partial<AccessEntry> = {}) =>
  ({
    id: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    principal,
    permission,
    createdAt: "2026-11-03T00:00:00.000Z",
    ...extra,
  }) as AccessEntry;
const user = (id: number) => ({ type: "user" as const, userId: `10000000-0000-4000-8000-${String(id).padStart(12, "0")}` });
const account = (id: number) => ({
  type: "service_account" as const,
  serviceAccountId: `40000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
});
const entries: AccessEntry[] = [
  entry(1, user(1), "admin", { displayName: "Anna Roth" }),
  entry(2, user(2), "write", { displayName: "Ben Roth" }),
  // the stronger grant of the same person counts once
  entry(3, user(2), "read", { displayName: "Ben Roth" }),
  entry(4, { type: "group", groupId: "30000000-0000-4000-8000-000000000004" }, "write", { displayName: "Werkstatt-Team" }),
  entry(5, account(5), "write", {
    displayName: "Code von Werkstatt",
    serviceAccountOwner: "code",
    serviceAccountHandle: "code-werkstatt-7f3a",
  }),
  // the account of an object belongs to its own section
  entry(6, account(6), "read", { displayName: "Schlüssel", serviceAccountOwner: "object" }),
  // a denial is no access
  entry(7, user(7), "none", { displayName: "Felix Thal" }),
];
const render = (locale: string, props: Partial<Parameters<typeof AccessList>[0]> = {}) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(AccessList, { entries, label: "Wer Zugriff hat", ...props });
      },
    }),
  );
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

test("each principal with access is one row: its face, its name, what it is and its strongest level", () => {
  const html = render("de");
  expect(html.match(/data-k2-part="Row"/g)).toHaveLength(4);
  expect(html).toContain('aria-label="Wer Zugriff hat"');
  expect(text(html)).toEqual([
    ...["AR", "Anna Roth", "Person", "Verwalten"],
    ...["BR", "Ben Roth", "Person", "Bearbeiten"],
    ...["Werkstatt-Team", "Gruppe", "Bearbeiten"],
    ...["Code von Werkstatt", "Dienstkonto · code-werkstatt-7f3a", "Bearbeiten"],
  ]);
  expect(html).not.toContain("Schlüssel");
  expect(html).not.toContain("Felix Thal");
});

test("the words follow the page's language", () => {
  expect(text(render("en"))).toContain("Service account · code-werkstatt-7f3a");
});

test("an entry that gives no access now says so and shows no level", () => {
  const paused = [entry(8, account(8), "write", { displayName: "Nachtlauf", serviceAccountOwner: "organization", atRest: true })];
  const german = text(render("de", { entries: paused }));
  expect(german.slice(0, 3)).toEqual(["N", "Nachtlauf", expect.stringMatching(/^Ruht: Dieser Eintrag gibt gerade keinen Zugriff\./)]);
  expect(german).not.toContain("Bearbeiten");
  expect(text(render("en", { entries: paused }))[2]).toStartWith("Paused: this entry gives no access now.");
});

test("a page can list the accounts of objects too", () => {
  const lines = text(render("de", { objectAccounts: true }));
  expect(lines.slice(lines.indexOf("Schlüssel"))).toEqual(["Schlüssel", "Dienstkonto", "Ansehen"]);
});

test("an account with all rights of its person looks different from one with rights of its own", () => {
  const accounts = [
    { serviceAccountOwner: "organization", serviceAccountAccess: "own" },
    { serviceAccountOwner: "person", serviceAccountAccess: "owner" },
    { serviceAccountOwner: "person", serviceAccountAccess: "own" },
    { serviceAccountOwner: "object", serviceAccountAccess: "own" },
    { serviceAccountOwner: "code", serviceAccountAccess: "own" },
  ] as const;
  const shown = accounts.map((whose) => {
    const html = render("de", { objectAccounts: true, entries: [entry(20, account(20), "read", { displayName: "Konto", ...whose })] });
    return text(html).filter((line) => line.length > 2 && !line.startsWith("Konto") && line !== "Ansehen");
  });
  expect(shown[0]).toContain("Dienstkonto");
  expect(shown[1]).toContain("Persönlich");
  expect(shown[2]).not.toContain("Persönlich");
  expect(shown[3]).toContain("Dienstkonto");
  expect(shown[4]).toContain("Dienstkonto");
});

test("the account of an object stays in its own section", () => {
  const bare = [
    entry(30, account(30), "read", { displayName: "Schlüssel", serviceAccountOwner: "object" }),
    entry(31, account(31), "read", { displayName: "Nachtlauf", serviceAccountOwner: "organization" }),
  ];
  const lines = text(render("de", { entries: bare }));
  expect(lines).toContain("Nachtlauf");
  expect(lines).not.toContain("Schlüssel");
});

test("the account of a person says whose it is", () => {
  const own = [
    entry(9, account(9), "write", { displayName: "Gießplan", serviceAccountOwner: "person", serviceAccountOwnerName: "Anna Berger" }),
  ];
  expect(text(render("de", { entries: own }))).toContain("Gehört Anna Berger");
});
