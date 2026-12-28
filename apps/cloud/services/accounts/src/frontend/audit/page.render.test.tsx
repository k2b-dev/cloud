import { afterAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as server from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import { stubRailSnapshot } from "../../../../../../../tests/fixtures/rail-snapshot";
import { adminApp } from "../notifications/render-fixture";
import { ACTOR_ID, auditPage, FIRST_ENTRY, LAST_ENTRY, SERVICE_ACCOUNT_ID, TARGET_USER_ID } from "./render-fixture";

const root = mkdtempSync(join(tmpdir(), "accounts-audit-render-"));
// the pages group and word dates by "today": one fixed day for every run (the samples' 20 Nov 2026)
setSystemTime(new Date("2026-11-20T15:30:00.000Z"));
afterAll(() => setSystemTime());
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { default: handler } = await import("../activity/page");
const { default: formerPage } = await import("./page");

const withAudit = async (
  list: services.AuditBrowsePage | Error,
  run: (app: ReturnType<typeof adminApp>, spy: ReturnType<typeof spyOn<typeof services.audit, "browse">>) => Promise<void>,
) => {
  const spy =
    list instanceof Error
      ? spyOn(services.audit, "browse").mockRejectedValue(list)
      : spyOn(services.audit, "browse").mockResolvedValue(list);
  const spies = [
    spy,
    stubRailSnapshot(),
    spyOn(server, "resolveDisplayNames").mockImplementation(async (entries) =>
      entries.map((entry) => ({
        ...entry,
        displayName:
          entry.principal.type === "user" && entry.principal.userId === TARGET_USER_ID
            ? "Milan Horvat"
            : entry.principal.type === "user"
              ? "Ada Renz"
              : entry.principal.type === "service_account"
                ? "Backup-Skript"
                : undefined,
      })),
    ),
    spyOn(server, "resolveHistoryActors").mockImplementation(async (entries) =>
      entries.map(({ account }) => (account ? { person: null, account: { id: account.id, name: "Backup-Skript" } } : null)),
    ),
    spyOn(services.accountsAppService.accountRequest, "countPending").mockResolvedValue(0),
  ];
  const app = adminApp();
  app.get("/app/accounts/activity", ...handler);
  app.get("/app/accounts/audit", ...formerPage);
  try {
    await run(app, spy);
  } finally {
    for (const entry of spies) entry.mockRestore();
  }
};

const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]!.replaceAll("&amp;", "&"));

test("the address filters the log on the server and the statements name what it filters by", async () => {
  const filters = `days=7&outcome=denied&action=accounts.user.create&actor=${ACTOR_ID}&target=${TARGET_USER_ID}&serviceAccountId=${SERVICE_ACCOUNT_ID}&actionGroup=service_accounts&provider=local&q=Runtime`;
  await withAudit(auditPage(), async (app, list) => {
    const response = await app.request(`/app/accounts/activity?${filters}`, { headers: { "Accept-Language": "de" } });
    const html = await response.text();
    expect(response.status, html.slice(0, 300)).toBe(200);
    expect(list.mock.calls.at(-1)?.[0]).toEqual({
      perPage: 100,
      at: { page: 1 },
      filter: {
        automatic: "hide",
        search: "Runtime",
        actor: ACTOR_ID,
        target: TARGET_USER_ID,
        action: "accounts.user.create",
        actionGroup: "service_accounts",
        serviceAccountId: SERVICE_ACCOUNT_ID,
        outcome: "denied",
        provider: "local",
        days: 7,
      },
    });
    for (const statement of [
      "Zeitraum",
      "letzte 7 Tage",
      "Ausgeführt von",
      "Ada Renz",
      "Milan Horvat",
      "Backup-Skript",
      "Benutzer erstellen",
      "Abgelehnt",
    ])
      expect(html).toContain(statement);
    // an actor's name narrows the log to that actor; a user target leads to the user
    expect(hrefs(html)).toContain(`/app/accounts/users/${TARGET_USER_ID}`);
    expect(hrefs(html).some((href) => href.startsWith("/app/accounts/activity?") && href.includes(`actor=${ACTOR_ID}`))).toBe(true);
    // the event without a name is named by the server; an unknown action keeps its code
    expect(html).toContain("external.provider.sync");
  });
});

test("without a kind the activity is the audit log, 30 days back, and an address of the former audit page leads to the same log", async () => {
  await withAudit(auditPage(), async (app, list) => {
    const plain = await app.request("/app/accounts/activity");
    expect(plain.status).toBe(200);
    expect(list.mock.calls.at(-1)?.[0]?.filter?.days).toBe(30);
    const old = await app.request("/app/accounts/audit?search=Runtime&outcome=failed&days=90&automatic=1&page=2");
    expect(old.status).toBe(302);
    expect(old.headers.get("location")).toBe("/app/accounts/activity?outcome=failed&days=90&automatic=yes&page=2&q=Runtime");
  });
});

test("automatic app entries stay hidden with a chip that shows them, every filter kept, and an old address still shows them", async () => {
  const filters = "actor=Ada&outcome=allowed&days=7&q=Runtime";
  for (const locale of ["en", "de"]) {
    await withAudit(auditPage({ total: 7, hiddenAutomaticCount: 32 }), async (app, list) => {
      const hidden = await app.request(`/app/accounts/activity?${filters}&page=1`, { headers: { "Accept-Language": locale } });
      const html = await hidden.text();
      expect(list.mock.calls.at(-1)?.[0]?.filter?.automatic).toBe("hide");
      const show = hrefs(html).find((href) => href.includes("automatic=yes"));
      expect(show).toBeDefined();
      const shownParams = new URL(show!, "https://example.test").searchParams;
      expect(Object.fromEntries(shownParams)).toEqual({ ...Object.fromEntries(new URLSearchParams(filters)), automatic: "yes" });

      const shown = await app.request(`/app/accounts/activity?${shownParams}`, { headers: { "Accept-Language": locale } });
      const shownHtml = await shown.text();
      expect(list.mock.calls.at(-1)?.[0]?.filter?.automatic).toBe("include");
      // shown, it is a statement of the filter bar, whose × hides them again
      expect(shownHtml).toContain(locale === "de" ? "Automatische App-Einträge" : "Automatic app entries");
      expect(shownHtml).toContain(locale === "de" ? "angezeigt" : "shown");

      // the former `automatic=1` still shows them
      await app.request(`/app/accounts/activity?${filters}&automatic=1`, { headers: { "Accept-Language": locale } });
      expect(list.mock.calls.at(-1)?.[0]?.filter?.automatic).toBe("include");
    });
  }
  await withAudit(auditPage({ total: 7 }), async (app) => {
    const html = await (await app.request("/app/accounts/activity", { headers: { "Accept-Language": "en" } })).text();
    // nothing hidden: no chip that shows automatic entries
    expect(hrefs(html).some((href) => href.includes("automatic=yes"))).toBe(false);
  });
});

test("the pager names the entry a page starts at, so reload and back show the same events; a filter starts at the newest", async () => {
  const pager = (html: string) => hrefs(html).filter((href) => href.includes("after=") || href.includes("before="));
  const address = "/app/accounts/activity?outcome=allowed";
  await withAudit(auditPage({ total: 250, hasNext: true }), async (app, browse) => {
    const get = async (path: string) => (await app.request(path, { headers: { "Accept-Language": "en" } })).text();
    const first = await get(address);
    expect(first).toContain("Page 1 of 3");
    expect(pager(first)).toEqual([`${address}&page=2&after=${LAST_ENTRY}`]);

    const second = await get(`${address}&page=2&after=${LAST_ENTRY}`);
    expect(browse.mock.calls.at(-1)?.[0]).toMatchObject({ at: { olderThan: LAST_ENTRY } });
    expect(second).toContain("Page 2 of 3");
    expect(pager(second)).toEqual([`${address}&page=3&after=${LAST_ENTRY}`]);
    // the first page is always the newest entries, never the ones before a cursor
    expect(hrefs(second)).toContain(address);

    const third = await get(`${address}&page=3&after=${LAST_ENTRY}`);
    expect(pager(third)).toContain(`${address}&page=2&before=${FIRST_ENTRY}`);
    await get(`${address}&page=2&before=${FIRST_ENTRY}`);
    expect(browse.mock.calls.at(-1)?.[0]).toMatchObject({ at: { newerThan: FIRST_ENTRY } });

    // an address from before the cursors, and one with a damaged cursor, still open their page
    await get(`${address}&page=2`);
    expect(browse.mock.calls.at(-1)?.[0]).toMatchObject({ at: { page: 2 } });
    const damaged = await get(`${address}&page=2&after=nonsense`);
    expect(browse.mock.calls.at(-1)?.[0]).toMatchObject({ at: { page: 2 } });
    expect(damaged).toContain("after=nonsense");
  });
});

test("a page past the end leads to the last page once, with every filter kept", async () => {
  const empty = { items: [], cursors: null };
  await withAudit(auditPage({ ...empty, total: 150 }), async (app) => {
    for (const place of ["page=9", `page=9&after=${LAST_ENTRY}`]) {
      const response = await app.request(`/app/accounts/activity?outcome=allowed&${place}`);
      expect(response.headers.get("location")).toBe("/app/accounts/activity?outcome=allowed&page=2");
    }
  });
  await withAudit(auditPage({ ...empty, total: 0 }), async (app) => {
    expect((await app.request("/app/accounts/activity?page=2")).headers.get("location")).toBe("/app/accounts/activity");
    expect((await app.request("/app/accounts/activity")).status).toBe(200);
  });
});

test("counts that stopped at their bound say so, and the pages go on past it", async () => {
  const bounded = auditPage({
    hasNext: true,
    total: 10_000,
    hiddenAutomaticCount: 40_000,
    countsAreLowerBounds: true,
  });
  await withAudit(bounded, async (app) => {
    for (const [locale, words] of [
      ["en", ["10,000+", "Page 100 of at least 101", "40,000+"]],
      ["de", ["10.000+", "Seite 100 von mindestens 101", "40.000+"]],
    ] as const) {
      const response = await app.request(`/app/accounts/activity?page=100&after=${LAST_ENTRY}`, { headers: { "Accept-Language": locale } });
      const html = await response.text();
      for (const word of words) expect(html).toContain(word);
      expect(hrefs(html)).toContain(`/app/accounts/activity?page=101&after=${LAST_ENTRY}`);
    }
  });
  // the last page of such a log knows its number
  await withAudit({ ...bounded, hasNext: false }, async (app) => {
    const html = await (
      await app.request(`/app/accounts/activity?page=131&after=${LAST_ENTRY}`, { headers: { "Accept-Language": "en" } })
    ).text();
    expect(html).toContain("Page 131 of 131");
    expect(html).not.toContain("page=132");
  });
});

test("a log that cannot be read shows its failure in place, the page stays", async () => {
  await withAudit(new Error("database down"), async (app) => {
    const response = await app.request("/app/accounts/activity", { headers: { "Accept-Language": "de" } });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Das Audit-Protokoll konnte nicht geladen werden.");
    expect(html).toContain("Erneut versuchen");
  });
});
