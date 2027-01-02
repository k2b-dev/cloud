import { afterAll, afterEach, beforeAll, expect, setSystemTime, test } from "bun:test";
import { delegateEvents, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";
import type { CodeListStatsMap, ManagedCodePage, ManagedCodeRow } from "../code-list-v4";
import type { CodeOverviewPage } from "../code-overview";

// Gustav › Code in the browser: the example sentences of an empty list (mockup cloud-dev/code-projekte v21 `#empty`),
// and how Code of places the person manages and the runs of every Code recover when Core does not answer (code-ueberall
// v4 `gustavList`).
const bootstrap = createDomTestHarness();
const fixtures = await import("../code-overview.fixture");
const { default: CodeList } = await import("./AssistantAppsV2.port");
const { LocaleProvider } = await import("@k2b/ui");
bootstrap.cleanup();

beforeAll(() => setSystemTime(new Date(fixtures.FIXTURE_NOW)));
afterAll(() => setSystemTime());

type Answer = (url: URL, body: unknown) => Response | Promise<Response>;
const cleanups: (() => void)[] = [];
// Last mounted, first removed: each DOM restores the globals it found, so a test with two views must undo them in turn.
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const EMPTY: CodeOverviewPage = { items: [], nextCursor: null };
const row = (id: string, title: string, lastRunAt: string | null = "2026-11-14T09:00:00.000Z"): ManagedCodeRow => ({
  id,
  title,
  place: "Grids · Base Werkstatt",
  mark: { icon: "table", color: "#008f4c" },
  href: null,
  state: "active",
  pauseReason: null,
  waitingVersion: null,
  pages: [],
  pageCount: 0,
  lastRunAt,
});
const page = (items: ManagedCodeRow[], more: Partial<ManagedCodePage> = {}): ManagedCodePage => ({
  items,
  nextCursor: null,
  partial: false,
  stats: Object.fromEntries(items.map((item) => [item.id, { days: null, failures: { failed: 0, latest: null } }])),
  ...more,
});

const mount = (props: { initial: CodeOverviewPage; managed?: ManagedCodePage | null; stats?: CodeListStatsMap }, answer: Answer) => {
  const dom = createDomTestHarness();
  const original = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
      requests.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
      return answer(url, init?.body ? JSON.parse(String(init.body)) : null);
    },
    { preconnect: original.preconnect },
  );
  const started: (string | undefined)[] = [];
  const dispose = render(
    () => (
      <LocaleProvider locale="de">
        <CodeList onCreateInChat={(prompt) => started.push(prompt)} userId="fixture" timeZone={fixtures.FIXTURE_TIME_ZONE} {...props} />
      </LocaleProvider>
    ),
    dom.root,
  );
  delegateEvents(["click"]);
  cleanups.push(() => {
    dispose();
    globalThis.fetch = original;
    dom.cleanup();
  });
  const text = () => (dom.root.textContent ?? "").replace(/\s+/g, " ");
  const button = (words: string) => [...dom.root.querySelectorAll("button")].find((entry) => entry.textContent?.includes(words));
  // The answers are mocked and resolve at once; the test's own timeout bounds the wait.
  const until = async (seen: () => boolean) => {
    while (!seen()) await Bun.sleep(5);
  };
  return { dom, requests, started, text, button, until };
};

test("an example sentence starts a chat with its words, the create action without", () => {
  const view = mount({ initial: EMPTY, managed: page([]) }, () => Response.json({}));
  view.button("Fasse mir jeden Montag")!.click();
  view.button("Anlegen")!.click();
  expect(view.started).toEqual(["Fasse mir jeden Montag meine offenen Angebote zusammen", undefined]);
});

test("without own Code a failed or partial read of places keeps its notice instead of the empty list's sentence, and recovers", async () => {
  const failed = mount({ initial: EMPTY, managed: null }, () => Response.json(page([])));
  expect(failed.text()).not.toContain("Sag Gustav, was regelmäßig für dich passieren soll");
  expect(failed.text()).toContain("Code der Orte, die du verwaltest, konnte nicht geladen werden.");
  failed.button("Erneut versuchen")!.click();
  // A whole answer without Code: now the list is empty.
  await failed.until(() => failed.text().includes("Sag Gustav, was regelmäßig für dich passieren soll"));
  expect(failed.requests).toEqual(["GET /api/assistant/code-list/managed"]);

  const partial = mount({ initial: EMPTY, managed: page([], { partial: true }) }, () => Response.json(page([])));
  expect(partial.text()).not.toContain("Sag Gustav, was regelmäßig für dich passieren soll");
  expect(partial.text()).toContain("Einige Orte haben nicht geantwortet, ihr Code fehlt hier.");
});

test("a partial first page keeps its notice after a complete further page; 'Try again' reads from the start", async () => {
  const view = mount(
    { initial: EMPTY, managed: page([row("c_werk01", "Code von Werkstatt")], { partial: true, nextCursor: "p2" }) },
    (url) =>
      url.searchParams.get("cursor") === "p2"
        ? Response.json(page([row("c_kont01", "Code von Kontakt")]))
        : Response.json(page([row("c_werk01", "Code von Werkstatt"), row("c_mess01", "Code von Messe Frühjahr")])),
  );
  // The list asks for the next page by itself as its end comes into view.
  await view.until(() => view.text().includes("Code von Kontakt"));
  // Core skipped places on page 1; page 2 cannot bring them back, so the notice stays.
  expect(view.text()).toContain("Einige Orte haben nicht geantwortet");
  view.button("Erneut versuchen")!.click();
  await view.until(() => view.text().includes("Code von Messe Frühjahr"));
  expect(view.text()).not.toContain("Einige Orte haben nicht geantwortet");
  // The read from the start replaced the list instead of adding to it.
  expect(view.text()).not.toContain("Code von Kontakt");
  expect(view.requests).toEqual(["GET /api/assistant/code-list/managed?cursor=p2", "GET /api/assistant/code-list/managed"]);
});

test("runs Core could not read say so: no 'Aktiv' without them, a notice, and the same read again", async () => {
  const unavailable = { days: null, failures: null, unavailable: true as const };
  const view = mount(
    { initial: EMPTY, managed: { ...page([row("c_werk01", "Code von Werkstatt")]), stats: { c_werk01: unavailable } } },
    (_url, body) => {
      expect(body).toEqual({ codeIds: ["c_werk01"] });
      return Response.json({
        c_werk01: {
          days: null,
          failures: {
            failed: 1,
            latest: {
              runId: "00000000-0000-4000-8000-000000000001",
              at: "2026-11-14T09:00:00.000Z",
              reason: "Mail hat das Senden abgelehnt",
            },
          },
        },
      });
    },
  );
  expect(view.text()).toContain("Unbekannt");
  expect(view.text()).not.toContain("Aktiv");
  expect(view.text()).toContain("Läufe und Fehler konnten nicht für jeden Code geladen werden.");
  view.button("Erneut versuchen")!.click();
  await view.until(() => view.text().includes("Mail hat das Senden abgelehnt"));
  expect(view.text()).toContain("Fehler");
  expect(view.text()).not.toContain("Läufe und Fehler konnten nicht");
});

test("a refused browser read of runs marks its Code unavailable instead of loaded", async () => {
  const own = fixtures.myAppsFixture("normal").initial!;
  const view = mount({ initial: own, managed: page([]) }, () => new Response("busy", { status: 429 }));
  await view.until(() => view.text().includes("Läufe und Fehler konnten nicht für jeden Code geladen werden."));
  expect(view.requests).toEqual(["POST /api/assistant/code-list/stats"]);
  expect(view.button("Erneut versuchen")).toBeDefined();
});
