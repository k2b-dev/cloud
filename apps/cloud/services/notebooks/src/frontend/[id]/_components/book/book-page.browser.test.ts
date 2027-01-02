import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LocaleProvider } from "@k2b/ui";
import { WorkspaceLayout } from "@k2b/ui/v2";
import { describeV2Page, measureV2Layout } from "@k2b/ui/v2/testing";
import type { Browser, Locator, Page } from "playwright";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { browserName, launchBrowser, pageErrors, settled } from "../../../../../../../../../packages/ui/test/browser";
import { bookLookHtml } from "../../../../service/book";
import type { HistoryView } from "../../../../service/note-history";
import { notesContext, sampleNotes } from "../../notes/notes-list.fixture";
import { earlyViewOf } from "../editor/early-view.fixture";
import { headState, noteHeadHtml } from "../head/note-head";
import { noteHeadOf } from "../head/note-head.fixture";
import { atRest, READ_NOTE, readRowPlaces, WRITTEN_BY_OTHERS, watchReadRow } from "../head/read-row.fixture";
import { bookNavigationState } from "../sidebar/sidebar-tree.test-fixture";
import { WORKSPACE_EVENT } from "../sidebar/workspace-events";
import { bookNote } from "./book-head.fixture";
import "../detail/ssr-test-plugin";

// Book as Cloud serves it: the server renders the page with its islands' wrappers (`@k2b/ssr`), the browser mounts
// each island over its own wrapper, and the workspace attaches. The article is the server's markup throughout.
const { default: BookPage } = await import("./BookPage");
// the same note while it is written and while it is only shown, as the note page's server draws it (its preview, which the editor replaces
// without moving a line: note-preview.browser.test.ts)
const { default: NoteWorkspace } = await import("../NoteWorkspace");

const ui = `${resolve(import.meta.dir, "../../../../../../../../../packages/ui")}/`;
const tree = [
  {
    id: "note01",
    title: "Überblick",
    children: [
      { id: "note02", title: "Wareneingang", children: [] },
      { id: "note03", title: "Kühlkette", children: [] },
    ],
  },
];
const sentence = "Die Schicht prüft jede Lieferung, bucht sie im System und meldet Abweichungen an die Leitung. ";
/** A dense page of the handbook, with a long section to read through; Book draws it with its own renderer. */
const OVERVIEW_MD = [
  "# Überblick",
  "So arbeitet das Lager: Ware kommt an Rampe 1 bis 3 an, wird geprüft, eingelagert und für den Versand kommissioniert. Jede Station hat eine eigene Seite mit Ablauf, Ansprechpersonen und Checklisten.",
  "## Stationen",
  "- **Wareneingang** – Annahme, Sichtprüfung, Buchung im System\n- **Einlagerung** – Hochregal Gang A bis F, Kühlbereich K1\n- **Kommissionierung** – Pick-by-Scan, zwei Schichten\n- **Versand** – Packplätze 1 bis 6, Abholung 16 Uhr",
  "## Zeiten",
  "| Bereich | Frühschicht | Spätschicht |\n| --- | --- | --- |\n| Wareneingang | 6:00–14:00 | 14:00–22:00 |\n| Kommissionierung | 6:00–14:00 | 14:00–22:00 |\n| Versand | 8:00–16:30 | – |",
  "[Weiter zum Wareneingang](/app/notebooks/book01/notes/note02?mode=book)",
  "## Ablauf",
  ...Array.from({ length: 24 }, (_, index) => `Schritt ${index + 1}: ${sentence.repeat(index === 12 ? 30 : 4)}`),
].join("\n\n");
const ADA = { kind: "user" as const, id: "u-ada", displayName: "Ada Renz", avatarHash: null };
const LENA = { kind: "user" as const, id: "u-lena", displayName: "Lena Hartwig", avatarHash: null };
// who wrote the note and who changed it last, four minutes before the server's time
const lastChange = { noteAuthors: { createdBy: ADA, lastEditedBy: LENA }, updatedAt: "2026-10-16T17:26:00.000Z" };
const OVERVIEW = bookNote(OVERVIEW_MD, lastChange);
const second = {
  href: "/app/notebooks/book01/notes/note02?mode=book",
  html: '<h1 id="wareneingang">Wareneingang</h1><p>Annahme an Rampe 2.</p>',
  title: "Wareneingang",
  notebookName: "Handbuch Lager",
  selectedNoteId: "note02",
  hasNotes: true,
  tags: [{ tag: "lager", count: 3 }],
  canWrite: true,
  locked: false,
  historyIncomplete: false,
  cursor: null,
  openComments: 2,
  head: noteHeadOf("# Wareneingang", {
    noteId: "note02",
    noteAuthors: { createdBy: ADA, lastEditedBy: ADA },
    updatedAt: "2026-10-15T09:00:00.000Z",
  }),
};

// break-ui samples (`?data=`), invented: the worst notebook, non-Latin text, one letter everywhere, and no notes
const LONG_TITLE =
  "Verfahrensanweisung zur Annahme, Prüfung und Einlagerung temperaturgeführter Gefahrstoffe im Außenlager Halle 7 einschließlich Dokumentation der Chargenrückverfolgung und Freigabe durch die Qualitätssicherung".slice(
    0,
    200,
  );
const ADDRESS = "https://wiki.northwind-industries-holdings.example.com/logistik/wareneingang/annahme-pruefen/checkliste-kuehlware";
const samplePage = (markdown: string[], editor = LENA) =>
  bookNote(markdown.join("\n\n"), { ...lastChange, noteAuthors: { createdBy: editor, lastEditedBy: editor } });
const worstTitles = [
  LONG_TITLE,
  ADDRESS,
  "Q",
  "🚚🚚🚚 Touren KW 47 ✅",
  "倉庫内のフォークリフト安全講習",
  "تعليمات السلامة للرافعات الشوكية",
];
const nonLatinTitles = ["倉庫管理の手順と安全規則", "دليل المستودع", "Hướng dẫn sử dụng máy quét mã vạch", "仓库安全操作规程"];
type Sample = Partial<Parameters<typeof BookPage>[0]>;
const SAMPLES: Record<string, Sample> = {
  // 1,200 pages, titles at the limit, an unbreakable address, emoji, a name past 45 signs, many tags and comments
  worst: {
    notebookName: "Qualitätshandbuch Logistikzentrum Nord – Wareneingang, Lager & Versand (Entwurf) 🚚",
    navigation: bookNavigationState(
      [
        {
          id: "note01",
          title: LONG_TITLE,
          children: Array.from({ length: 1200 }, (_, index) => ({
            id: `w${String(index).padStart(5, "0")}`,
            title: index < worstTitles.length ? worstTitles[index]! : `Seite ${index + 1}`,
          })),
        },
      ],
      "note01",
    ),
    tags: Array.from({ length: 40 }, (_, index) => ({ tag: `qualitätssicherung-wareneingang-${index}`, count: 10_000 + index })),
    ...samplePage(
      [
        `# ${LONG_TITLE}`,
        `Die Checkliste liegt unter ${ADDRESS}?version=2026-11-27&abschnitt=kuehlware-annahme-und-pruefung-vor-einlagerung.`,
        "Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaftsfortbildungsverordnungsentwurf",
        "🚚🚚🚚 Touren KW 47 ✅ – 倉庫内のフォークリフト安全講習 – تعليمات السلامة للرافعات الشوكية – Hướng dẫn sử dụng máy quét mã vạch",
        `| ${Array.from({ length: 12 }, (_, index) => `Spalte ${index + 1}`).join(" | ")} |\n| ${Array(12).fill("---").join(" | ")} |\n| ${Array.from({ length: 12 }, () => "Kühlware Halle 7").join(" | ")} |`,
        `\`\`\`\n${"const annahme = pruefeLieferung(lieferschein, chargennummer, temperaturprotokoll); ".repeat(4)}\n\`\`\``,
      ],
      { kind: "user", id: "u-max", displayName: "Maximiliane Konstanze Freifrau von Hohenberg-Schwarzenfels", avatarHash: null },
    ),
    noteTitle: LONG_TITLE,
    openComments: 1048,
  },
  // Japanese, Arabic (right to left), Vietnamese and Chinese in the names, the article and the people
  "non-latin": {
    notebookName: "倉庫管理の手順と安全規則",
    navigation: bookNavigationState(
      [
        {
          id: "note01",
          title: "دليل المستودع",
          children: nonLatinTitles.map((title, index) => ({ id: `nl${String(index).padStart(4, "0")}`, title })),
        },
      ],
      "note01",
    ),
    tags: [{ tag: "倉庫", count: 3 }],
    ...samplePage(
      [
        "# دليل المستودع",
        "يتم فحص كل شحنة عند الوصول وتسجيلها في النظام، ويتم إبلاغ الإدارة بأي انحرافات قبل التخزين.",
        "倉庫に届いた荷物はすべて検品し、システムに登録してから保管します。異常があれば責任者に報告します。",
        "Mỗi lô hàng được kiểm tra khi đến, ghi nhận vào hệ thống và báo cáo sai lệch cho quản lý.",
      ],
      { kind: "user", id: "u-ngu", displayName: "Nguyễn Thị Phương Thảo", avatarHash: null },
    ),
    noteTitle: "دليل المستودع",
  },
  // one letter everywhere, one page
  short: {
    notebookName: "Q",
    navigation: bookNavigationState([{ id: "note01", title: "Q" }], "note01"),
    ...samplePage(["# Q", "A"], { kind: "user", id: "u-q", displayName: "Q", avatarHash: null }),
    noteTitle: "Q",
  },
  // the blocks the mockup draws or names: the info box and its other types, tasks, code and the heading steps
  blocks: {
    ...samplePage([
      "# Blöcke",
      ":::info\nLieferungen nach 14 Uhr buchen wir am nächsten Morgen ein.\n:::",
      ":::info Gut zu wissen\nLieferungen nach 14 Uhr buchen wir am nächsten Morgen ein.\n:::",
      ...["success", "warning", "danger", "note"].map((type) => `:::${type}\nEin Satz.\n:::`),
      "## Zwei",
      "### Drei",
      "#### Vier",
      "##### Fünf",
      "###### Sechs",
      "- [ ] Offen\n- [x] Erledigt\n- [x] Mit Unterpunkten\n  - [ ] Darin offen\n  - [x] Darin erledigt",
      "1. Anders\n\n- [x] Locker erledigt\n\n  Ein Absatz dazu.\n\n  - [ ] Locker darin offen\n\n- [ ] Locker offen\n\n  Noch ein Absatz.",
      "1. Anders\n\n- [x] Mit Zitat\n  > - [ ] Im Zitat offen\n\n2. Wieder anders\n\n- [x] Lockeres Zitat\n\n  > - [ ] Im lockeren Zitat offen",
      ":::info\nEin Satz.\n\n- Punkt\n- [x] Im Kasten erledigt\n- [ ] Im Kasten offen\n:::",
      `${"Langer Satz ".repeat(5)}mit [Wareneingang und Prüfung](note://note02) ${"und ".repeat(4)}[Ablauf der Kühlkette](note://note03#ablauf) sowie [Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft](note://note02).`,
      "```ts\nexport const a = 1; // zwei\n```",
    ]),
    noteTitle: "Blöcke",
  },
  cover: { html: bookLookHtml({ icon: "emoji:🎒", cover: { kind: "image", value: "Att001" } }, "book01") + OVERVIEW.html },
  // tasks, a link and three headings: everything a note can have under its title
  belongs: {
    ...bookNote(
      [
        "# Fest",
        "- [x] Bühne buchen\n- [ ] Lampions bestellen",
        ...["Ort", "Ablauf", "Regen"].map((title) => `## ${title}\n\n${sentence.repeat(60)}`),
      ].join("\n\n"),
      {
        ...lastChange,
        backlinks: [
          {
            noteId: "note02",
            title: "Besprechung",
            sentence: "Das Fest beginnt um 12 Uhr.",
            notebookId: "book01",
            notebookName: "Handbuch Lager",
            updatedAt: lastChange.updatedAt,
          },
        ],
        backlinksTotal: 1,
        versions: null,
      },
    ),
    noteTitle: "Fest",
    currentHref: "/app/notebooks/book01/notes/note01?mode=book&data=belongs&reader=1",
  },
  // the text draws its own contents
  contents: {
    ...bookNote(
      ["# Fest", ":::toc\n:::", ...["Ort", "Ablauf", "Regen"].map((title) => `## ${title}\n\n${sentence.repeat(60)}`)].join("\n\n"),
    ),
    noteTitle: "Fest",
    currentHref: "/app/notebooks/book01/notes/note01?mode=book&data=contents",
  },
  // the text shows how to write contents and draws none
  example: {
    ...bookNote(
      ["# Fest", "```md\n:::toc\n:::\n```", ...["Ort", "Ablauf", "Regen"].map((title) => `## ${title}\n\n${sentence.repeat(60)}`)].join(
        "\n\n",
      ),
    ),
    noteTitle: "Fest",
    currentHref: "/app/notebooks/book01/notes/note01?mode=book&data=example",
  },
  // somebody reads in the middle while others write
  read: {
    ...bookNote(READ_NOTE, lastChange),
    noteTitle: "Plan",
    currentHref: "/app/notebooks/book01/notes/note01?mode=book&data=read",
  },
  // names that differ only in the number at their end
  days: {
    ...bookNote(
      [
        "# Woche",
        ...["Tag", "Tag", "Tag 1", "Abend"].map((name, index) => `## ${name}\n\nTeil ${index + 1}.\n\n${sentence.repeat(60)}`),
      ].join("\n\n"),
      lastChange,
    ),
    noteTitle: "Woche",
    currentHref: "/app/notebooks/book01/notes/note01?mode=book&data=days",
  },
  // the page says the address it was asked for, as the server does: on the way back Book compares the two
  history: { currentHref: "/app/notebooks/book01/notes/note01?mode=book&data=history&reader=1" },
  // a notebook without notes
  empty: {
    notebookName: "Leer",
    selectedNoteId: null,
    navigation: bookNavigationState([], null),
    currentHref: "/app/notebooks/book01?mode=book",
    html: null,
    noteTitle: null,
    head: null,
  },
};

/** The page as the server renders it; the cookie says whether a person once hid the sidebar. */
const pageMarkup = (sidebarCollapsed: boolean, reader: boolean, sample: Sample = {}) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(WorkspaceLayout, {
          sidebarCollapsed,
          get children() {
            return createComponent(BookPage, {
              notebookId: "book01",
              notebookName: "Handbuch Lager",
              notebookIcon: null,
              selectedNoteId: "note01",
              navigation: bookNavigationState(tree, "note01"),
              tags: [{ tag: "lager", count: 3 }],
              currentHref: "/app/notebooks/book01/notes/note01?mode=book",
              navigationHidden: false,
              ...OVERVIEW,
              noteTitle: "Überblick",
              canWrite: !reader,
              // a reader of a note with open comments
              openComments: reader ? 2 : undefined,
              locked: false,
              historyIncomplete: false,
              cursor: null,
              history: null,
              now: "2026-10-16T17:30:00.000Z",
              dateConfig: { locale: "de", timeZone: "Europe/Berlin" },
              userId: "user01",
              ...sample,
            });
          },
        });
      },
    }),
  );

/** The Book page's note as it is written ("edit") or only shown ("read"), for a writer or a reader, as the server draws it. */
const noteMarkup = (mode: "edit" | "read", reader: boolean) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(WorkspaceLayout, {
          get children() {
            return createComponent(NoteWorkspace, {
              ctx: { ...notesContext(sampleNotes(), reader ? "read" : "write"), selectedNoteId: "note01" },
              mode,
              canEdit: !reader,
              emptyText: "",
              history: null,
              note: {
                head: noteHeadOf(OVERVIEW_MD, lastChange),
                now: "2026-10-16T17:30:00.000Z",
                text: OVERVIEW_MD,
                early: earlyViewOf(OVERVIEW_MD, {
                  locale: "de",
                  editable: mode === "edit",
                  head: noteHeadHtml(headState(noteHeadOf(OVERVIEW_MD, lastChange)), {
                    now: "2026-10-16T17:30:00.000Z",
                    timeZone: notesContext(sampleNotes()).dateConfig.timeZone ?? "UTC",
                    locale: "de",
                    notebookId: "book01",
                  }),
                }),
                editor: {
                  noteId: "note01",
                  noteTitle: "Überblick",
                  notebookId: "book01",
                  notebookName: "Handbuch Lager",
                  noteLockedAt: null,
                  historyIncomplete: false,
                  appUrl: "http://127.0.0.1",
                  userId: "user01",
                  displayName: "Jana Berger",
                  initialRichMode: "rich",
                  readOnly: mode === "read",
                  canWrite: !reader,
                  initialAnnotations: null,
                  initialHref: "/app/notebooks/book01/notes/note01",
                  initialDetail: {
                    noteId: "note01",
                    noteTitle: "Überblick",
                    createdAt: "2026-10-01T09:00:00.000Z",
                    updatedAt: "2026-10-16T17:26:00.000Z",
                    lockedAt: null,
                    historyIncomplete: false,
                    isLocked: false,
                  },
                },
                look: { icon: null, cover: null },
                images: [],
              },
            });
          },
        });
      },
    }),
  );

/**
 * While a test holds it, the server keeps the text's font back, as on a slow connection: one file, since every held one
 * takes a connection and the page's script needs one too.
 */
let fontsHeld: Promise<void> | undefined;
/** The text of the open note as others have written it since the page was opened. */
let written = "";
let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
beforeAll(async () => {
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", ui));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", ui))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", ui))).default;
  const build = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "book-page.browser-harness.ts")],
    target: "browser",
    conditions: ["browser"],
    format: "esm",
    plugins: [
      {
        name: "solid-book-page-test",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const result = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: result.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not bundle the Book page harness.");
  const bundle = await build.outputs[0]!.text();
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", `${resolve(import.meta.dir, "../../../../../../../../../packages/cloud")}/`))
  ).default;
  const sheet = async (entry: string) => {
    const output = await Bun.build({ entrypoints: [entry], plugins: [tailwind] });
    if (!output.success) throw new AggregateError(output.logs, `Could not compile ${entry}.`);
    return output.outputs[0]!.text();
  };
  // the shipped page-head order and cascade: Cloud, the app, then v2, and the style `html()` of @k2b/ssr writes
  const css = [
    "@layer properties, theme, base, components, utilities;",
    await sheet(resolve(import.meta.dir, "../../../../styles/app.css")),
    await sheet(resolve(import.meta.dir, "../../../../../../../../../packages/cloud/src/styles/global.css")),
    await Bun.file(fileURLToPath(import.meta.resolve("@k2b/ui/v2.css"))).text(),
    "solid-client,solid-island{display:contents}",
  ].join("\n");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // A test holds a font back for as long as it needs. Bun's own 10 seconds would end that request on a slow runner.
    idleTimeout: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/harness.js")
        return new Response(bundle, { headers: { "content-type": "application/javascript; charset=utf-8" } });
      if (/^\/(fonts\/)?[a-zA-Z0-9._-]+\.(woff2|css)$/.test(url.pathname))
        return Promise.resolve(url.pathname.includes("onest-latin-400-normal") ? fontsHeld : undefined).then(
          () => new Response(Bun.file(resolve(ui, "dist", url.pathname.slice(1)))),
        );
      // the next note arrives as a snapshot, without a new page
      if (url.pathname === "/api/notebooks/book01/book" && url.searchParams.get("href")?.includes("/notes/note02"))
        return Response.json(second);
      if (url.pathname === "/api/notebooks/book01/book" && written)
        return Response.json({
          ...second,
          href: url.searchParams.get("href"),
          title: "Plan",
          selectedNoteId: "note01",
          ...bookNote(written, lastChange),
        });
      if (url.pathname.endsWith("/attachments/Att001/content"))
        return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="220"/>', {
          headers: { "Content-Type": "image/svg+xml" },
        });
      if (url.pathname.startsWith("/api/")) return new Response("Not found", { status: 404 });
      const cookie = request.headers.get("cookie") ?? "";
      const collapsed = cookie.includes("book-sidebar=hidden");
      const reader = url.searchParams.has("reader");
      const mode = url.searchParams.get("mode");
      const markup =
        mode === "write" || mode === "readonly"
          ? noteMarkup(mode === "write" ? "edit" : "read", reader)
          : pageMarkup(collapsed, reader, SAMPLES[url.searchParams.get("data") ?? ""]);
      return new Response(
        `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/onest.css"><link rel="stylesheet" href="/tabler.css"><style>${css}</style></head>` +
          `<body class="k2b-ui" style="margin:0"><div id="root" class="k2-ui" data-k2-host-navigation style="position:fixed;inset:0;display:flex">${markup}</div>` +
          // what a full page load would lose, and the article the server sent
          `<script>window.bookPageMarker = "first load"; window.serverArticle = document.getElementById("notebook-book-content");</script>` +
          `<script type="module" src="/harness.js"></script></body></html>`,
        { headers: { "content-type": "text/html; charset=utf-8" } },
      );
    },
  });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

type BookWindow = Window & { bookPageMarker?: string; serverArticle?: Element | null; bookReady?: boolean };
// every page's errors; a view transition that a navigation cuts short is the browser's, not the page's
const errors: string[][] = [];
afterEach(() => {
  expect(
    errors
      .splice(0)
      .flat()
      .filter((message) => !message.includes("ViewTransition")),
  ).toEqual([]);
});
const ready = async (page: Page) => {
  await page.waitForFunction(() => (window as BookWindow).bookReady === true);
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
};
const open = async (width: number, path = "/app/notebooks/book01/notes/note01?mode=book", javaScriptEnabled = true, hidden = false) => {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 844 : 900 },
    isMobile: width < 600,
    hasTouch: width < 1024,
    javaScriptEnabled,
  });
  // the state an earlier Book saved, when its sidebar could be hidden
  if (hidden) await context.addCookies([{ name: "book-sidebar", value: "hidden", url: server.url.href }]);
  const page = await context.newPage();
  // an error in the page fails the test that opened it
  errors.push(pageErrors(page));
  await page.goto(new URL(path, server.url).href);
  if (javaScriptEnabled) await ready(page);
  return page;
};
const close = (page: Page) => page.context().close();
const main = ".notebook-book-main";
/** Where the character at `share` of a block's text sits below the top of Book's scroll port: the line being read. */
const lineAt = (block: Locator, share: number) =>
  block.evaluate(
    (element, [port, at]) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let rest = Math.floor((element.textContent?.length ?? 0) * (at as number));
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const length = node.textContent?.length ?? 0;
        if (rest < length) {
          const range = document.createRange();
          range.setStart(node, rest);
          range.setEnd(node, rest + 1);
          return Math.round(range.getBoundingClientRect().top - document.querySelector(port as string)!.getBoundingClientRect().top);
        }
        rest -= length;
      }
      throw new Error("The block has no text at that share.");
    },
    [main, share] as const,
  );
/** Where an element sits below the top of Book's scroll port. */
const offset = (target: Locator) =>
  target.evaluate(
    (element, port) => Math.round(element.getBoundingClientRect().top - document.querySelector(port)!.getBoundingClientRect().top),
    main,
  );

const bar = '.nb-book .nb-pill[data-mode="book"]';

// cloud-dev/notebooks-lesen v3, variant C: no view has a head row, and the title is the first line at the same place in
// every view, with the quiet line of its last change under it; the bar has one form in all of them. The
// server's first picture is the subject (the editor replaces the note's preview without moving a line). At 1440 the
// column makes room for its margin, at 1280 it stands in the middle.
for (const width of [1440, 1280, 390])
  test(`${width}: the title and the line under it stand at the same place while the note is written, only shown, and in Book`, async () => {
    const views = [
      ["Bearbeiten", "/app/notebooks/book01/notes/note01?mode=write"],
      ["nur gezeigt", "/app/notebooks/book01/notes/note01?mode=readonly"],
      ["Lesende", "/app/notebooks/book01/notes/note01?mode=readonly&reader=1"],
      ["Buch", "/app/notebooks/book01/notes/note01?mode=book"],
    ] as const;
    const measured: Record<string, unknown>[] = [];
    for (const [view, path] of views) {
      const page = await open(width, path, false);
      try {
        await page.evaluate(() => document.fonts.ready);
        measured.push({
          view,
          ...(await page.evaluate(() => {
            const canvas = document.querySelector('[data-k2-part="Canvas"]')!.getBoundingClientRect();
            const words = (element: Element) => {
              const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
              for (let node = walker.nextNode(); node; node = walker.nextNode())
                if (node.textContent?.trim()) {
                  const range = document.createRange();
                  range.selectNodeContents(node);
                  const box = range.getBoundingClientRect();
                  return [Math.round(box.left - canvas.left), Math.round(box.top - canvas.top)];
                }
              return null;
            };
            const title = document.querySelector("#notebook-note-preview .nb-title-line, #notebook-book-content > h1")!;
            const titleWords = title.querySelector(".nb-heading-1") ?? title;
            const meta = document.querySelector(".nb-title-meta")!;
            const pill = document.querySelector<HTMLElement>(".nb-pill")!.getBoundingClientRect();
            const body = [
              ...document.querySelectorAll("#notebook-note-preview .notebook-note-preview__line, #notebook-book-content > p"),
            ].find((element) => element.textContent?.startsWith("So arbeitet"))!;
            return {
              head: document.querySelectorAll('[data-k2-workspace] [data-slot="head"]:not([data-toggle-only])').length,
              title: words(title),
              type: [Math.round(Number.parseFloat(getComputedStyle(titleWords).fontSize)), getComputedStyle(titleWords).fontWeight],
              meta: words(meta),
              text: meta.querySelector('[data-nb-part="change"] > span:last-child')?.textContent?.trim(),
              bar: [Math.round(pill.height), Math.round(canvas.bottom - pill.bottom)],
              // from the quiet line to the text's first words: the note's blank line under its title is that gap, as
              // high as Book's
              gap: (words(body)?.[1] ?? Number.NaN) - Math.round(meta.getBoundingClientRect().bottom - canvas.top),
            };
          })),
        });
      } finally {
        await close(page);
      }
    }
    const [first] = measured;
    expect(measured).toEqual(views.map(([view]) => ({ ...first, view })));
    expect(first).toMatchObject({ head: 0, type: [width === 390 ? 26 : 32, "600"], bar: [44, width === 390 ? 28 : 20] });
    expect(first!.text).toBe("Lena Hartwig · zuletzt 16. Okt., 19:26");
  }, 60_000);

for (const width of [1440, 390]) {
  test(`${width}: the frame and the article come from the server and read before any script, without a head row`, async () => {
    const page = await open(width, undefined, false);
    try {
      await page.locator("#notebook-book-content h1", { hasText: "Überblick" }).waitFor();
      // the article is plain markup, in no island; the bar and the navigation stand in theirs
      expect(await page.locator("solid-island #notebook-book-content").count()).toBe(0);
      expect(await page.locator('.nb-book solid-island[data-file="BookBar.island.tsx"] .nb-pill[data-mode="book"]').count()).toBe(1);
      // no head row (cloud-dev/notebooks-lesen v3, variant C): the title is the first line, its last change below it
      expect(await page.locator('[data-k2-workspace] [data-slot="head"]:not([data-toggle-only])').count()).toBe(0);
      expect(await page.locator('[data-k2-part="Tabs"]').count()).toBe(0);
      const meta = page.locator("#notebook-book-content > h1 + .nb-head > .nb-title-meta");
      expect(await meta.textContent()).toContain("Lena Hartwig · zuletzt");
      expect((await page.locator(main).boundingBox())!.height).toBeGreaterThan(400);
    } finally {
      await close(page);
    }
  }, 60_000);

  test(`${width}: Book is a clean v2 workspace, the islands keep the server's article, and the next note arrives in place`, async () => {
    const page = await open(width);
    try {
      const outline = await describeV2Page(page, "#root");
      expect(outline.includes("Problems (") ? outline : "").toBe("");
      // the pane; the sidebar keeps the v1 reading order (k2b-ui gap: Nav tree)
      expect((await measureV2Layout(page, { root: '[data-k2-part="Pane"]' })).problems).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      // a table stands where the editor draws its grid, with the room of its handles: on the desktop its first words stand
      // on the text edge, its lines reach 12 px past them and end 32 px before the edge ("+ column"), and a wider table goes
      // on to the note's own edge; on the phone the row handles take 30 px of which the page margin gives 20, and the lines
      // reach the edge
      const table = await page.evaluate(() => {
        const round = (value: number) => Math.round(value * 10) / 10 + 0;
        const prose = document.querySelector("#notebook-book-content > p")!.getBoundingClientRect();
        const wrap = document.querySelector("#notebook-book-content .md-table-wrap")!;
        const row = wrap.querySelector("tbody tr")!;
        const first = row.firstElementChild!.querySelector(".md-table-cell")!;
        return {
          lines: [round(row.getBoundingClientRect().left - prose.left), round(prose.right - row.getBoundingClientRect().right)],
          box: round(prose.right - wrap.getBoundingClientRect().right),
          room: round(
            document.querySelector(".notebook-book-main")!.getBoundingClientRect().left +
              document.querySelector(".notebook-book-main")!.clientWidth -
              wrap.getBoundingClientRect().right,
          ),
          words: round(first.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(first).paddingLeft) - prose.left),
        };
      });
      if (width === 1440) {
        expect(table).toMatchObject({ lines: [-12, 32], words: 0 });
        expect(table.box).toBeLessThan(-200);
        expect(table.room).toBe(48);
      } else {
        // words that need more room than the phone has, as with the wider letters of WebKit, scroll inside the table's box
        expect(table.lines[1]).toBeLessThanOrEqual(0);
        expect({ ...table, lines: table.lines[0] }).toEqual({ lines: 10, box: 0, room: 20, words: 22 });
      }
      // short and long notes keep one reading width
      expect(await page.locator(main).evaluate((port) => getComputedStyle(port).scrollbarGutter)).toBe("stable");
      expect(await page.evaluate(() => (window as BookWindow).serverArticle === document.getElementById("notebook-book-content"))).toBe(
        true,
      );
      // the bar leads back to where the note is written
      const back = page.locator(`${bar} a.nb-back`);
      expect((await back.textContent())?.trim()).toBe("Zur Notiz");
      expect(await back.getAttribute("href")).toBe("/app/notebooks/book01/notes/note01?mode=write");

      if (width === 1440) {
        const jump = page.locator(".nb-contents").getByRole("link", { name: "Ablauf" });
        await jump.waitFor({ state: "visible" });
        expect(await jump.getAttribute("href")).toBe("#heading-ablauf");
      }
      const nextLink = page.getByRole("link", { name: "Weiter zum Wareneingang" });
      await page.route("**/book01/notes/note02/excerpt*", (route) =>
        route.fulfill({ json: { title: "Wareneingang", section: null, text: "Tor 4" } }),
      );
      await nextLink.focus();
      const card = page.locator(".notebook-link-preview--floating");
      await card.getByText("Tor 4").waitFor({ timeout: 3000 });
      await page.keyboard.press("Escape");
      expect(await card.count()).toBe(0);
      await nextLink.click();
      await page.locator("#notebook-book-content h1", { hasText: "Wareneingang" }).waitFor();
      expect(new URL(page.url()).pathname).toBe("/app/notebooks/book01/notes/note02");
      expect(await page.evaluate(() => (window as BookWindow).bookPageMarker)).toBe("first load");
      await page.waitForFunction(
        () => document.querySelector(".nb-pill a.nb-back")?.getAttribute("href") === "/app/notebooks/book01/notes/note02?mode=write",
      );
      // the line under the title names who last changed the note it now shows
      expect(await page.locator("#notebook-book-content > h1 + .nb-head > .nb-title-meta").textContent()).toContain("Ada Renz");
      // the note's open comments: their sign and number in the bar, named in words, leading into the note at the first one
      const comments = page.locator(`${bar} a.nb-comments`);
      await comments.waitFor({ state: "visible" });
      expect(await comments.getAttribute("aria-label")).toBe("2 offene Kommentare");
      expect(await comments.getAttribute("href")).toBe("/app/notebooks/book01/notes/note02?mode=readonly&annotation=first");
      expect((await comments.textContent())?.trim()).toBe("2");
      await page.goBack();
      await page.locator("#notebook-book-content h1", { hasText: "Überblick" }).waitFor();
      expect(await page.evaluate(() => (window as BookWindow).bookPageMarker)).toBe("first load");
    } finally {
      await close(page);
    }
  }, 60_000);

  test(`${width}: the bar has the mockup's measures and stays inside the page`, async () => {
    const page = await open(width);
    try {
      const measured = await page.locator(bar).evaluate((pill) => {
        const style = getComputedStyle(pill);
        const box = pill.getBoundingClientRect();
        const controls = [...pill.querySelectorAll<HTMLElement>(":scope > a, :scope button")]
          .filter((control) => control.getBoundingClientRect().width > 0)
          .map((control) => [Math.round(control.getBoundingClientRect().height), getComputedStyle(control).borderRadius]);
        return {
          height: Math.round(box.height),
          radius: style.borderTopLeftRadius,
          padding: style.paddingLeft,
          ground: style.backgroundColor,
          controls,
          inside: box.left >= 0 && box.right <= window.innerWidth && box.bottom <= window.innerHeight,
        };
      });
      expect(measured.height).toBe(44);
      expect(measured.radius).toBe("999px");
      expect(measured.padding).toBe("6px");
      expect(measured.ground).toBe("rgb(255, 255, 255)");
      expect(measured.controls.length).toBeGreaterThanOrEqual(2);
      for (const control of measured.controls) expect(control).toEqual([32, "999px"]);
      expect(measured.inside).toBe(true);
      // the way on stands clear above it: at the end of a long page, and where the page just fits and never scrolls
      const clearance = async () => {
        await page.locator(main).evaluate((port) => port.scrollTo(0, port.scrollHeight));
        await settled(page);
        const pager = (await page.locator(".nb-book-pn").boundingBox())!;
        return Math.round((await page.locator(bar).boundingBox())!.y - pager.y - pager.height);
      };
      expect(await clearance()).toBeGreaterThanOrEqual(40);
      expect(await page.locator(main).evaluate((port) => port.scrollTop)).toBeGreaterThan(0);
      await page.locator(main).evaluate((port) => {
        const article = document.getElementById("notebook-book-content")!;
        article.replaceChildren(article.querySelector("h1")!);
        const rest = document.createElement("div");
        rest.style.height = `${port.clientHeight}px`;
        article.append(rest);
        rest.style.height = `${2 * port.clientHeight - port.scrollHeight}px`;
      });
      expect(await clearance()).toBeGreaterThanOrEqual(40);
      expect(await page.locator(main).evaluate((port) => port.scrollTop)).toBe(0);
    } finally {
      await close(page);
    }
  }, 60_000);
}

for (const width of [1440, 390]) {
  test(`${width}: a reader stays in Book and reaches the note's open comments from the bar`, async () => {
    const page = await open(width, "/app/notebooks/book01/notes/note01?mode=book&reader=1");
    try {
      expect(await page.locator('[data-k2-workspace] [data-slot="head"]:not([data-toggle-only])').count()).toBe(0);
      // Book is where a reader reads: nothing leads to writing, and nothing back to where they already are
      expect(await page.locator("[data-k2-workspace] a[href*='mode=write']").count()).toBe(0);
      expect(await page.locator(`${bar} a.nb-back`).count()).toBe(0);
      expect(await page.locator(`${bar} > .nb-sep`).count()).toBe(0);
      // the comments: their sign and number in sight, named in words, also on the phone
      const comments = page.locator(`${bar} a.nb-comments`);
      await comments.waitFor({ state: "visible" });
      expect(await comments.locator(".ti-message-circle").count()).toBe(1);
      expect((await comments.textContent())?.trim()).toBe("2");
      // a screen reader hears the words, and a pointer reads them in the page's tip (a touch opens none)
      expect(await comments.getAttribute("aria-label")).toBe("2 offene Kommentare");
      if (width === 1440) {
        await comments.hover();
        await page.locator(".k2-tip", { hasText: "2 offene Kommentare" }).waitFor();
      }
      expect(await comments.getAttribute("href")).toBe("/app/notebooks/book01/notes/note01?mode=readonly&annotation=first");
    } finally {
      await close(page);
    }
  }, 60_000);
}

for (const width of [320, 1440, 1920])
  test(`at ${width} the cover fills the reading pane and the bar stays inside it`, async () => {
    const page = await open(width, "/app/notebooks/book01/notes/note01?mode=book&data=cover");
    try {
      const place = (await page.locator(bar).boundingBox())!;
      expect(place.x).toBeGreaterThanOrEqual(0);
      expect(place.x + place.width).toBeLessThanOrEqual(width);
      const sizes = await page.locator(".nb-cover-img").evaluate((img) => {
        const pane = img.closest(".notebook-book-main")!;
        const box = img.getBoundingClientRect();
        return {
          height: box.height,
          band: img.parentElement!.clientHeight,
          width: box.width,
          pane: pane.clientWidth,
          offset: box.left - pane.getBoundingClientRect().left,
        };
      });
      expect(sizes.height).toBe(sizes.band);
      expect(Math.abs(sizes.width - sizes.pane)).toBeLessThanOrEqual(1);
      expect(Math.abs(sizes.offset)).toBeLessThanOrEqual(1);
    } finally {
      await close(page);
    }
  }, 60000);
const breakUi = [
  ["worst", "/app/notebooks/book01/notes/note01?mode=book&data=worst"],
  ["worst for a reader", "/app/notebooks/book01/notes/note01?mode=book&data=worst&reader=1"],
  ["non-Latin", "/app/notebooks/book01/notes/note01?mode=book&data=non-latin"],
  ["non-Latin for a reader", "/app/notebooks/book01/notes/note01?mode=book&data=non-latin&reader=1"],
  ["one letter", "/app/notebooks/book01/notes/note01?mode=book&data=short"],
  ["no notes", "/app/notebooks/book01?mode=book&data=empty"],
] as const;
for (const [sample, path] of breakUi)
  for (const width of [320, 390, 1440])
    test(`break-ui ${sample} at ${width}: the pane keeps the v2 rules, the bar fits, and nothing scrolls sideways`, async () => {
      const page = await open(width, path);
      try {
        // the pane; the sidebar keeps the v1 reading order (k2b-ui gap: Nav tree), and the article stands in a Canvas,
        // which the measure skips: the reading surface and the page must not scroll sideways instead
        const pane = await measureV2Layout(page, { root: '[data-k2-part="Pane"]' });
        expect(pane.problems).toEqual([]);
        // the bar keeps its one row inside the page, whatever the note holds
        const pill = (await page.locator(bar).boundingBox())!;
        expect(Math.round(pill.height)).toBe(44);
        expect(pill.x >= 0 && pill.x + pill.width <= width).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(await page.locator(main).evaluate((port) => port.scrollWidth <= port.clientWidth)).toBe(true);
      } finally {
        await close(page);
      }
    }, 60_000);

for (const width of [1440, 390])
  test(`${width}: info boxes and headings match the editor, tasks stand in the step of the dots, code keeps one type`, async () => {
    const page = await open(width, "/app/notebooks/book01/notes/note01?mode=book&data=blocks");
    try {
      const measured = await page.evaluate(() => {
        const article = document.getElementById("notebook-book-content")!;
        const edge = article.querySelector("h1")!.getBoundingClientRect().left;
        const boxes = [...article.querySelectorAll<HTMLElement>(".k2b-callout")].map((box) => {
          const style = getComputedStyle(box);
          const icon = box.querySelector(".k2b-callout__icon")!.getBoundingClientRect();
          const words = box.querySelector(".k2b-notice-card__body > p")!;
          return {
            edge: box.getBoundingClientRect().left - edge,
            radius: style.borderRadius,
            padding: style.padding,
            borders: [style.borderTopWidth, style.borderLeftWidth],
            margin: [style.marginTop, style.marginBottom].map((value) => Math.round(Number.parseFloat(value) * 10) / 10),
            // WebKit computes 1.55 of it as 22.474998 px
            type: [getComputedStyle(words).fontSize, Math.round(Number.parseFloat(getComputedStyle(words).lineHeight) * 10) / 10],
            icon: icon.width,
            gap: Math.round(words.getBoundingClientRect().left - icon.right),
          };
        });
        const grounds = [...article.querySelectorAll<HTMLElement>(".k2b-callout")].map((box) => getComputedStyle(box).backgroundColor);
        const titled = article.querySelectorAll<HTMLElement>(".k2b-callout")[1]!;
        const size = (selector: string) => Number.parseFloat(getComputedStyle(article.querySelector(selector)!).fontSize);
        const probe = article.appendChild(document.createElement("span"));
        probe.style.color = "var(--k2b-placeholder-color)";
        const quiet = getComputedStyle(probe).color;
        probe.remove();
        const ownWords = (entry: HTMLElement) =>
          [...(entry.querySelector(":scope > p:first-child") ?? entry).childNodes].find(
            (node) => node.nodeType === 3 && node.textContent!.trim(),
          )!;
        const boxAt = (index: number) => article.querySelectorAll<HTMLElement>(":scope > :not(.nb-head) li")[index]!;
        return {
          boxes,
          tones: new Set(grounds).size,
          title: getComputedStyle(titled.querySelector(".k2b-notice-card__title")!).color,
          sign: getComputedStyle(titled.querySelector(".k2b-callout__icon")!).color,
          headings: ["h1", "h2", "h3", "h4", "h5", "h6"].map(size),
          task: [boxAt(0).querySelector("input")!.getBoundingClientRect().left - edge, getComputedStyle(boxAt(0)).listStyleType],
          // each entry's own words: struck and quiet by its own state, never by the entry above it
          states: [...article.querySelectorAll<HTMLElement>(":scope > :not(.nb-head) li")]
            .filter((entry) => entry.querySelector(":scope > input, :scope > p:first-child > input"))
            .map((entry) => {
              const list = entry.parentElement!;
              const inherits = list.parentElement!.matches("li") && getComputedStyle(list).display !== "inline-block";
              return [
                ownWords(entry).textContent!.trim(),
                getComputedStyle(entry).textDecorationLine,
                // every paragraph of its own, too
                new Set([entry, ...entry.querySelectorAll<HTMLElement>(":scope > p")].map((part) => getComputedStyle(part).color)).size ===
                  1 && getComputedStyle(entry).color === quiet
                  ? "quiet"
                  : "text",
                inherits,
              ];
            }),
          // the words of a bullet and of a task share one column, also in a box
          columns: [...article.querySelectorAll<HTMLElement>(".k2b-callout li")].map((entry) => {
            const own = ownWords(entry);
            const range = document.createRange();
            range.setStart(own, own.textContent!.length - own.textContent!.trimStart().length);
            range.setEnd(own, own.textContent!.length);
            return Math.round(range.getBoundingClientRect().left - entry.closest(".k2b-notice-card__body")!.getBoundingClientRect().left);
          }),
          references: [...article.querySelectorAll<HTMLElement>(".k2b-reference")].map((reference) => {
            const sign = reference.querySelector(".k2b-reference__icon")!.getBoundingClientRect();
            const words = document.createRange();
            words.selectNodeContents(reference);
            words.setStartAfter(reference.querySelector(".k2b-reference__icon")!);
            const first = words.getClientRects()[0]!;
            return {
              pieces: reference.getClientRects().length,
              beside: sign.right <= first.left + 0.5 && Math.abs(sign.top + sign.height / 2 - (first.top + first.height / 2)) <= 2,
              inLine: reference.getBoundingClientRect().right <= reference.closest("p")!.getBoundingClientRect().right + 0.5,
            };
          }),
          code: [...article.querySelectorAll("pre code *")].every(
            (part) => getComputedStyle(part).fontFamily === getComputedStyle(article.querySelector("pre code")!).fontFamily,
          ),
        };
      });
      for (const box of measured.boxes)
        expect(box).toEqual({
          edge: 0,
          radius: "16px",
          padding: "16px 18px",
          borders: ["1px", "1px"],
          margin: [0, 25.6],
          type: ["16px", 26],
          icon: 20,
          gap: 12,
        });
      expect(measured.boxes).toHaveLength(7);
      // five types, each with its own ground
      expect(measured.tones).toBe(5);
      expect(measured.title).toBe(measured.sign);
      // the first heading is the title, in the type the editor gives the note's first line
      expect(measured.headings).toEqual([width === 390 ? 26 : 32, 18, 14, 14, 14, 14]);
      // the 16 px box in the middle of the list step, 26 px on the desktop and 22 px on the phone
      expect(measured.task).toEqual([width === 390 ? 3 : 5, '""']);
      const opened = ["none", "text", false];
      const done = ["line-through", "quiet", false];
      expect(measured.states).toEqual([
        ["Offen", ...opened],
        ["Erledigt", ...done],
        ["Mit Unterpunkten", ...done],
        ["Darin offen", ...opened],
        ["Darin erledigt", ...done],
        ["Locker erledigt", ...done],
        ["Locker darin offen", ...opened],
        ["Locker offen", ...opened],
        ["Mit Zitat", ...done],
        ["Im Zitat offen", ...opened],
        ["Lockeres Zitat", ...done],
        ["Im lockeren Zitat offen", ...opened],
        ["Im Kasten erledigt", ...done],
        ["Im Kasten offen", ...opened],
      ]);
      // three entries of the box, one column
      expect(measured.columns).toHaveLength(3);
      expect(new Set(measured.columns).size).toBe(1);
      // A strike is painted, not computed, by the entries around it: what is open paints the same without any strike.
      // The pictures are compared by their colours: between two of them the browser may round a corner of the checkbox
      // by one step, while a strike is a line in the ink of the words.
      const ink = 32;
      const paint = async (words: string) => {
        const entry = page.locator("#notebook-book-content li", { hasText: new RegExp(`^\\s*${words}\\s*$`) });
        const struck = await entry.screenshot();
        const off = await page.addStyleTag({ content: "#notebook-book-content * { text-decoration-line: none !important; }" });
        const plain = await entry.screenshot();
        await off.evaluate((tag) => (tag as Element).remove());
        const difference = await page.evaluate(
          async (shots) => {
            const [first, second] = await Promise.all(
              shots.map(async (shot) => {
                const image = new Image();
                image.src = `data:image/png;base64,${shot}`;
                await image.decode();
                const canvas = document.createElement("canvas");
                canvas.width = image.width;
                canvas.height = image.height;
                const context = canvas.getContext("2d")!;
                context.drawImage(image, 0, 0);
                return context.getImageData(0, 0, image.width, image.height).data;
              }),
            );
            let most = first!.length === second!.length ? 0 : 255;
            first!.forEach((value, index) => {
              most = Math.max(most, Math.abs(value - (second![index] ?? value)));
            });
            return most;
          },
          [struck.toString("base64"), plain.toString("base64")],
        );
        return difference > ink ? "struck" : "plain";
      };
      for (const words of ["Darin offen", "Locker darin offen", "Im Zitat offen", "Im lockeren Zitat offen", "Im Kasten offen"])
        expect([words, await paint(words)]).toEqual([words, "plain"]);
      for (const words of ["Erledigt", "Darin erledigt", "Im Kasten erledigt"])
        expect([words, await paint(words)]).toEqual([words, "struck"]);
      expect(measured.references).toEqual(Array(3).fill({ pieces: 1, beside: true, inLine: true }));
      expect(measured.code).toBe(true);
    } finally {
      await close(page);
    }
  }, 60_000);

test("an address with an anchor opens at its heading, and mounting the islands keeps it there", async () => {
  const page = await open(1440, "/app/notebooks/book01/notes/note01?mode=book#heading-ablauf");
  try {
    expect(await page.evaluate((port) => document.querySelector(port)!.scrollTop, main)).toBeGreaterThan(300);
    // the heading stands at the top of the port, below its own scroll margin
    const heading = page.locator("#heading-ablauf");
    const margin = await heading.evaluate((element) => Number.parseFloat(getComputedStyle(element).scrollMarginTop) || 0);
    expect(Math.abs((await offset(heading)) - margin)).toBeLessThanOrEqual(2);
  } finally {
    await close(page);
  }
}, 60_000);

for (const [who, query] of [
  ["a writer", ""],
  ["a reader", "&reader=1"],
] as const)
  test(`390: the shell's menu leads ${who} to the notebook, its chapters and its tags`, async () => {
    const page = await open(390, `/app/notebooks/book01/notes/note01?mode=book${query}`);
    // a reader's next note is read-only too, as the server sends it
    if (query) await page.route("**/api/notebooks/book01/book?*", (route) => route.fulfill({ json: { ...second, canWrite: false } }));
    try {
      // the phone's title row opens Cloud's menu, which renders the navigation the sidebar provides: the notebook, its
      // pages and its tags
      await page.evaluate(() => window.openShellMenu?.());
      const menu = page.getByRole("dialog").filter({ hasText: "Überblick" });
      await menu.waitFor();
      expect(await menu.textContent()).toContain("Handbuch Lager");
      expect(await menu.textContent()).toContain("lager");
      // a chapter opens in place
      await menu.getByRole("link", { name: "Überblick" }).waitFor({ state: "visible" });
      await menu.getByRole("link", { name: "Wareneingang" }).click();
      await page.locator("#notebook-book-content h1", { hasText: "Wareneingang" }).waitFor();
      expect(new URL(page.url()).pathname).toBe("/app/notebooks/book01/notes/note02");
      // the rights hold after the move: the line under the title names the new note's person, and only a writer gets
      // the way back to where the note is written
      await page.waitForFunction(() =>
        document.querySelector("#notebook-book-content > .nb-head > .nb-title-meta")?.textContent?.includes("Ada Renz"),
      );
      const back = page.locator(".nb-pill a.nb-back");
      expect(await back.count()).toBe(query ? 0 : 1);
      if (!query) expect(await back.getAttribute("href")).toBe("/app/notebooks/book01/notes/note02?mode=write");
      expect(await page.locator("[data-k2-workspace] a[href*='mode=write']").count()).toBe(query ? 0 : 1);
    } finally {
      await close(page);
    }
  }, 60_000);

test("scrolling keeps the reading position in the entry at most every 150 ms, and finding it reads few styles", async () => {
  const page = await open(1440);
  try {
    await page.evaluate(() => {
      const counts = { writes: [] as number[], styles: 0 };
      (window as Window & { counts?: typeof counts }).counts = counts;
      const replace = history.replaceState.bind(history);
      history.replaceState = (...args: Parameters<History["replaceState"]>) => {
        counts.writes.push(performance.now());
        replace(...args);
      };
      const style = window.getComputedStyle.bind(window);
      window.getComputedStyle = (...args: Parameters<typeof getComputedStyle>) => {
        counts.styles++;
        return style(...args);
      };
    });
    // sixty scroll steps, one a frame: about a second of reading
    await page.locator(main).evaluate(async (port) => {
      for (let step = 1; step <= 60; step++) {
        port.scrollTop = step * 20;
        await new Promise((frame) => requestAnimationFrame(frame));
      }
    });
    await page.waitForFunction(
      () => (history.state as { notebooksBookScroll?: { top: number } } | null)?.notebooksBookScroll?.top === 1200,
    );
    const counts = await page.evaluate(() => (window as Window & { counts?: { writes: number[]; styles: number } }).counts!);
    // browsers limit history writes (WebKit throws after about 100 in a row); a slow machine takes longer for the sixty
    // frames and so writes more often, but never closer together
    expect(counts.writes.length).toBeGreaterThan(0);
    for (const [index, at] of counts.writes.slice(1).entries()) expect(at - counts.writes[index]!).toBeGreaterThanOrEqual(145);
    // the position is read once a frame, from the children at the port's edge, not from all of the note's
    expect(counts.styles).toBeLessThanOrEqual(60 * 4);
  } finally {
    await close(page);
  }
}, 60_000);

test("a sidebar hidden before Book kept it stands again, and nothing hides it", async () => {
  // 1024: the narrowest window that shows the sidebar as a column
  for (const width of [1440, 1024]) {
    const page = await open(width, undefined, true, true);
    try {
      const workspace = page.locator("[data-k2-workspace]");
      const side = page.locator("[data-k2-workspace] > .k2-ws-side");
      const stands = async () => {
        expect(await workspace.getAttribute("data-collapsed")).toBeNull();
        expect((await side.boundingBox())!.width).toBeGreaterThanOrEqual(200);
      };
      await stands();
      await page.getByRole("button", { name: "Seitenleiste einblenden" }).waitFor({ state: "hidden" });
      expect(await page.getByRole("button", { name: "Seitenleiste ausblenden" }).count()).toBe(0);
      expect(await page.evaluate(() => window.navigationCommand?.())).toBe(false);
      await page.keyboard.press("Control+Alt+KeyS");
      await settled(page);
      await stands();
      // its seam stops at the smallest width
      const seam = (await page.locator("[data-k2-workspace] > .k2-seam > .k2-grip").boundingBox())!;
      const x = seam.x + seam.width / 2;
      const y = seam.y + seam.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 120, y, { steps: 8 });
      await page.mouse.move(4, y, { steps: 4 });
      await page.mouse.up();
      await settled(page);
      await stands();
    } finally {
      await close(page);
    }
  }
}, 60_000);

/** Brings the reader 1200 px down, where the history entry keeps the place once the scroll is reported. */
const readFurther = async (page: Page) => {
  await page.locator(main).evaluate((port) => port.scrollTo(0, 1200));
  await page.waitForFunction(() => (history.state as { notebooksBookScroll?: { top: number } } | null)?.notebooksBookScroll?.top === 1200);
};

test("a reload returns to where the reader was, also when a font arrives after the place is back", async () => {
  const page = await open(1440);
  try {
    await readFurther(page);
    await page.reload();
    await ready(page);
    expect(await page.locator(main).evaluate((port) => port.scrollTop)).toBe(1200);
    // as on a slow connection: the text above rewraps, and the place stays (WebKit's scroll anchoring moved it to 1195,
    // and the next reload started from there)
    for (let reload = 0; reload < 2; reload++) {
      const font = Promise.withResolvers<void>();
      fontsHeld = font.promise;
      await page.reload({ waitUntil: "commit" });
      // The font comes once the place is back. In WebKit a page now and then does not answer while its font is away
      // (#6574); then the font comes after eight seconds, and the place must be right all the same.
      await page
        .waitForFunction(() => (window as BookWindow).bookReady === true, undefined, { polling: 100, timeout: 8_000 })
        .catch((error: unknown) => {
          if (browserName !== "webkit") throw error;
        });
      font.resolve();
      await ready(page);
      expect(await page.locator(main).evaluate((port) => port.scrollTop)).toBe(1200);
      // and the browser's anchoring is back for what loads later
      await page.waitForFunction((port) => document.querySelector<HTMLElement>(port)?.style.overflowAnchor === "", main);
    }
  } finally {
    fontsHeld = undefined;
    await close(page);
  }
}, 60_000);

// Not in WebKit: a page there now and then does not answer while its font is away, so nothing can be scrolled or measured
// in that time (#6574).
test.skipIf(browserName === "webkit")(
  "a scroll while a font is still away stays where it went",
  async () => {
    const page = await open(1440);
    try {
      await readFurther(page);
      const late = Promise.withResolvers<void>();
      fontsHeld = late.promise;
      await page.reload({ waitUntil: "commit" });
      await page.waitForFunction(
        (port) => (window as BookWindow).bookReady === true && document.querySelector(port)?.scrollTop === 1200,
        main,
      );
      // the wait is bounded: after three seconds the anchoring is back although the font still stalls, and what grows
      // above the reader keeps the line where it is
      await page.waitForFunction((port) => document.querySelector<HTMLElement>(port)?.style.overflowAnchor === "", main);
      expect(await page.evaluate(() => document.fonts.status)).toBe("loading");
      const line = page.locator("#notebook-book-content p", { hasText: "Schritt 6:" });
      const held = await offset(line);
      await page.evaluate(() => {
        const above = document.createElement("div");
        above.style.height = "300px";
        document.querySelector("#notebook-book-content h2")!.before(above);
      });
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      expect(Math.abs((await offset(line)) - held)).toBeLessThanOrEqual(1);
      const control = page.getByRole("button", { name: "Außer Sicht" });
      await page.evaluate((port) => {
        const scroller = document.querySelector<HTMLElement>(port)!;
        const article = document.getElementById("notebook-book-content")!;
        const below = document.createElement("div");
        below.style.height = "800px";
        article.append(below);
        const edge = scroller.getBoundingClientRect().bottom;
        const step = [...article.querySelectorAll("p")].find((paragraph) => paragraph.getBoundingClientRect().top > edge + 100)!;
        const button = document.createElement("button");
        button.textContent = "Außer Sicht";
        step.before(button);
        button.focus();
      }, main);
      await page.waitForFunction((port) => (document.querySelector(port)?.scrollTop ?? 0) > 1501, main);
      // the scroll is reported (not `settled`, which waits for the font)
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      const reached = await page.locator(main).evaluate((port) => port.scrollTop);
      const before = await offset(control);
      expect(await page.evaluate(() => document.fonts.status)).toBe("loading");
      late.resolve();
      await ready(page);
      // the port keeps the control where the focus put it (the anchoring is back, so a line may move by its own height)
      expect(Math.abs((await offset(control)) - before)).toBeLessThanOrEqual(30);
      expect(await page.locator(main).evaluate((port) => port.scrollTop)).toBeGreaterThan(1200);
      expect(Math.abs((await page.locator(main).evaluate((port) => port.scrollTop)) - reached)).toBeLessThanOrEqual(30);
    } finally {
      fontsHeld = undefined;
      await close(page);
    }
  },
  60_000,
);

for (const width of [1440, 390])
  test(`${width}: a reader opens the last change and a heading from what stands under the title, without the versions`, async () => {
    const page = await open(width, "/app/notebooks/book01/notes/note01?mode=book&data=belongs&reader=1");
    try {
      const line = page.locator("#notebook-book-content .nb-title-meta");
      const panel = page.locator(".nb-panel");
      expect((await line.locator(".nb-part").allTextContents()).slice(1).map((text) => text.trim())).toEqual([
        "1 Link",
        "1 von 2 erledigt",
      ]);
      await line.locator('[data-nb-part="tasks"]').click();
      const boxes = panel.getByRole("checkbox");
      expect(await boxes.count()).toBe(2);
      for (const box of await boxes.all()) expect(await box.isDisabled()).toBe(true);
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      await line.locator('[data-nb-part="links"]').focus();
      await page.keyboard.press("Enter");
      expect(await panel.getByRole("link", { name: /Besprechung/ }).getAttribute("href")).toBe(
        "/app/notebooks/book01/notes/note02?mode=book",
      );
      expect(await panel.innerText()).toContain("Das Fest beginnt um 12 Uhr.");
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "detached" });
      // the way to a heading: the lines at the edge, on a narrow page the button in the bar
      if (width === 1440) {
        await page.locator(main).evaluate((port) => port.scrollTo(0, 900));
        await page.locator(".nb-strokes-lines").focus();
        await page.keyboard.press("ArrowDown");
        await page.locator('.nb-strokes button[data-nb-stroke-to="regen"]').click();
      } else {
        await page.locator(".nb-bar-contents button").first().click();
        await page.locator(".nb-panel-contents button", { hasText: "Regen" }).click();
      }
      await page.waitForFunction((port) => {
        const top =
          document.getElementById("heading-regen")!.getBoundingClientRect().top - document.querySelector(port)!.getBoundingClientRect().top;
        return top >= 0 && top < 80;
      }, main);
    } finally {
      await close(page);
    }
  }, 60_000);

test("contents in the text count as the contents: the lines at the edge come once they are out of view", async () => {
  const page = await open(1440, "/app/notebooks/book01/notes/note01?mode=book&data=contents");
  try {
    await page.locator("#notebook-book-content .notebook-book-toc").waitFor();
    await settled(page);
    expect(await page.locator(".nb-strokes").count()).toBe(0);
    await page.locator(main).evaluate((port) => port.scrollTo(0, 900));
    await page.locator(".nb-strokes").waitFor();
    await page.locator(main).evaluate((port) => port.scrollTo(0, 0));
    await page.locator(".nb-strokes").waitFor({ state: "detached" });
  } finally {
    await close(page);
  }
}, 60_000);

test("contents shown as an example in a code block leave the contents under the title", async () => {
  const page = await open(1440, "/app/notebooks/book01/notes/note01?mode=book&data=example");
  try {
    await page.locator(".nb-contents").waitFor();
    await settled(page);
    expect(await page.locator(".nb-contents [data-nb-heading]").count()).toBe(3);
    expect(await page.locator(".notebook-book-toc").count()).toBe(0);
    expect(await page.locator(".nb-strokes").count()).toBe(0);
    await page.locator(main).evaluate((port) => port.scrollTo(0, 900));
    await page.locator(".nb-strokes").waitFor();
  } finally {
    await close(page);
  }
}, 60_000);

test("the text being read stays in place when the sidebar's seam moves", async () => {
  // the page is narrower than the text's widest line, so a wider sidebar rewraps it
  const page = await open(1024);
  try {
    const article = page.locator("#notebook-book-content");
    // the reader is near the end of a long step, where a rewrap moves the text furthest; the browser's own scroll
    // anchoring keeps only the step's top in place
    const step = article.locator("p", { hasText: "Schritt 13:" });
    await step.evaluate((element, port) => {
      const scroller = document.querySelector(port)!;
      scroller.scrollTop += element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + element.clientHeight * 0.85;
    }, main);
    await settled(page);
    // a live change replaces the article's blocks with the same text, and the reader does not scroll after it
    await page.evaluate((port) => {
      const scroller = document.querySelector(port)!;
      const top = scroller.scrollTop;
      const content = document.getElementById("notebook-book-content")!;
      content.innerHTML = content.innerHTML;
      window.dispatchEvent(new CustomEvent("notebooks:book-content"));
      scroller.scrollTo(scroller.scrollLeft, top);
    }, main);
    await settled(page);
    const line = await step.evaluate((element) => Number.parseFloat(getComputedStyle(element).lineHeight));
    const reading = await lineAt(step, 0.85);
    const wide = (await article.boundingBox())!.width;

    const seam = (await page.locator("[data-k2-workspace] > .k2-seam > .k2-grip").boundingBox())!;
    const x = seam.x + seam.width / 2;
    const y = seam.y + seam.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 160, y, { steps: 12 });
    await page.mouse.up();
    await settled(page);
    expect((await article.boundingBox())!.width).toBeLessThan(wide - 60);
    // the line being read stays at the top, give or take the line the rewrap moved it into
    expect(Math.abs((await lineAt(step, 0.85)) - reading)).toBeLessThanOrEqual(line);
  } finally {
    await close(page);
  }
}, 60_000);

// The bar floats over the page's end: what the keyboard reaches stops above it. On paper there is no bar and no quiet
// line under the title, which then keeps its own gap to the text.
test("a link the keyboard reaches never stands under the bar, and paper leaves out the line of the last change", async () => {
  const page = await open(1440);
  try {
    await page.evaluate(() => {
      const article = document.getElementById("notebook-book-content")!;
      for (let index = 0; index < 30; index++) article.insertAdjacentHTML("beforeend", `<p><a href="#ziel-${index}">Ziel ${index}</a></p>`);
    });
    const barTop = (await page.locator(bar).boundingBox())!.y;
    for (let index = 0; index < 30; index++) {
      await page.locator(`a[href="#ziel-${index}"]`).focus();
      // WebKit scrolls to the focus a little later
      await page.waitForFunction((top) => document.activeElement!.getBoundingClientRect().bottom <= top, barTop, { timeout: 5000 });
    }
    await page.emulateMedia({ media: "print" });
    await settled(page);
    expect(
      await page.evaluate(() => {
        const title = document.querySelector("#notebook-book-content > h1")!;
        return [getComputedStyle(title.nextElementSibling!).display, Number.parseFloat(getComputedStyle(title).marginBottom) > 0];
      }),
    ).toEqual(["none", true]);
  } finally {
    await close(page);
  }
}, 60_000);

test("the reading order in the sidebar opens a note in place", async () => {
  const page = await open(1440);
  try {
    await page.locator('[role="tree"]').getByRole("link", { name: "Wareneingang" }).click();
    await page.locator("#notebook-book-content h1", { hasText: "Wareneingang" }).waitFor();
    expect(await page.evaluate(() => (window as BookWindow).bookPageMarker)).toBe("first load");
    expect(await page.locator('[role="tree"] [aria-current="page"]').textContent()).toContain("Wareneingang");
  } finally {
    await close(page);
  }
}, 60_000);

/** Book draws the open note with the text that others have written meanwhile. */
const drawWritten = async (page: Page, text: string) => {
  written = text;
  await page.evaluate(async (type) => {
    const covers: Promise<unknown>[] = [];
    const event = { type: "note.updated", notebookId: "book01", note: { id: "note01" } };
    window.dispatchEvent(
      new CustomEvent(type, { detail: { cursor: null, event, cover: (cover: Promise<unknown>) => covers.push(cover) } }),
    );
    // The list of notes beside the note reads itself anew, too, and this server has none.
    await Promise.allSettled(covers);
  }, WORKSPACE_EVENT);
  await settled(page);
};
for (const width of [1440, 390])
  test(`${width}: the row being read in Book stays while somebody else writes headings`, async () => {
    const page = await open(width, "/app/notebooks/book01/notes/note01?mode=book&data=read");
    try {
      const row = page.locator("#notebook-book-content > p", { hasText: "Here is what I read." });
      await row.evaluate((element, port) => {
        const scroller = document.querySelector(port)!;
        scroller.scrollTop += element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight / 2;
      }, main);
      await atRest(page);
      await watchReadRow(page, "#notebook-book-content > p");
      await settled(page);
      const [place] = await readRowPlaces(page);
      const places: Record<string, number[]> = {};
      let text = READ_NOTE;
      for (const { does, old, now, shows } of WRITTEN_BY_OTHERS) {
        text = text.replace(old, () => now);
        await drawWritten(page, text);
        if (shows) await page.locator(".nb-contents li", { hasText: shows }).waitFor({ state: "attached" });
        places[does] = await readRowPlaces(page);
        expect(places[does]!.length).toBeGreaterThan(0);
      }
      // a drawing above gets its height a moment later
      await page.evaluate(() => {
        document.querySelector<HTMLElement>("#notebook-book-content > h2")!.style.paddingBottom = "120px";
      });
      await settled(page);
      places["a drawing above"] = await readRowPlaces(page);
      const moved = Object.entries(places).filter(([, tops]) => tops.some((top) => !(Math.abs(top - place!) <= 1)));
      expect({ place, moved }).toEqual({ place, moved: [] });
      // the person goes somewhere else: nothing brings them back
      await page.locator(main).evaluate((port) => port.scrollTo(0, 0));
      await page.evaluate(() => {
        document.querySelector<HTMLElement>("#notebook-book-content > h2")!.style.paddingBottom = "0";
      });
      await settled(page);
      expect(await page.locator(main).evaluate((port) => port.scrollTop)).toBe(0);
    } finally {
      written = "";
      await close(page);
    }
  }, 60_000);

test("of headings with nearly the same words, every list in Book leads to the right one", async () => {
  for (const [width, list] of [
    [1440, "#notebook-book-content .nb-contents"],
    [1440, ".nb-strokes"],
    [390, ".nb-panel-contents"],
  ] as const) {
    const page = await open(width, "/app/notebooks/book01/notes/note01?mode=book&data=days");
    try {
      for (const part of [1, 2, 3, 4]) {
        // a link that comes under a resting pointer opens its preview
        await page.mouse.move(0, 0);
        if (list === ".nb-strokes") {
          await page.locator(main).evaluate((port) => port.scrollTo(0, 900));
          await page.locator(".nb-strokes-lines").focus();
          await page.keyboard.press("ArrowDown");
        } else if (width === 390) await page.locator(".nb-bar-contents button").first().click();
        else await page.locator(main).evaluate((port) => port.scrollTo(0, 0));
        await settled(page);
        await page
          .locator(`${list} li`)
          .nth(part - 1)
          .locator("a, button")
          .first()
          .click();
        await page.waitForFunction(
          ({ port, part }) => {
            const row = [...document.querySelectorAll("#notebook-book-content > p")].find((block) => block.textContent === `Teil ${part}.`);
            const { top, bottom } = document.querySelector(port)!.getBoundingClientRect();
            const place = row!.getBoundingClientRect().top;
            // the last part is too short to reach the top
            return place > top && place < (part === 4 ? bottom : top + 160);
          },
          { port: main, part },
        );
      }
    } finally {
      await close(page);
    }
  }
}, 90_000);

for (const width of [1440, 390])
  test(`${width}: a reader opens the history over Book at the line being read, and Back closes it`, async () => {
    const page = await open(width, "/app/notebooks/book01/notes/note01?mode=book&data=history&reader=1");
    try {
      const row = { versionId: null, people: [LENA], changes: null, first: false };
      const view: HistoryView = {
        rows: [
          { ...row, key: "v2", state: "now-2", at: lastChange.updatedAt, current: true },
          { ...row, key: "v1", state: "now-1", at: "2026-10-15T09:00:00.000Z", current: false, first: true },
        ],
        write: false,
        locked: false,
        next: null,
        shown: { key: "v2", gone: false },
        drawn: { key: "v2", html: OVERVIEW.html! },
      };
      await page.route("**/notes/note01/history?**", (route) => route.fulfill({ json: view }));
      await page.route("**/notes/note01/history/drawn?**", (route) =>
        route.fulfill({ json: [{ key: "v1", html: "<h1>Überblick</h1><p>So war es.</p>" }] }),
      );
      const firstLine = (port: string) =>
        page.evaluate((port) => {
          const box = document.querySelector(port)!.getBoundingClientRect();
          const line = [...document.querySelectorAll(`${port} article > p`)].find(
            (one) => one.getBoundingClientRect().bottom > box.top + 30,
          )!;
          return { words: line.textContent!.slice(0, 12), top: Math.round(line.getBoundingClientRect().top - box.top) };
        }, port);
      await page.locator(main).evaluate((port) => port.scrollTo(0, 1500));
      await settled(page);
      const line = await firstLine(main);
      await page.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "Versionsverlauf" }).click();
      const history = page.locator(".nb-history");
      await history.locator("article h1").waitFor();
      await settled(page);
      const shown = await firstLine(`.nb-history ${main}`);
      expect(shown.words).toBe(line.words);
      expect(Math.abs(shown.top - line.top)).toBeLessThanOrEqual(2);
      expect(await history.locator("footer").count()).toBe(0);
      await history.locator(".nb-history-list button").nth(1).click();
      await history.getByText("So war es.").waitFor();
      // Book's text stands below the whole time, so Back loads neither the page nor the note again
      const loads: string[] = [];
      page.on("request", (request) => {
        if (request.isNavigationRequest() || new URL(request.url()).pathname.endsWith("/book01/book")) loads.push(request.url());
      });
      await page.goBack();
      await history.waitFor({ state: "detached" });
      await settled(page);
      expect(await firstLine(main)).toEqual(line);
      expect(loads).toEqual([]);
      expect(await page.evaluate(() => (window as BookWindow).bookPageMarker)).toBe("first load");
    } finally {
      await close(page);
    }
  }, 60_000);
