import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { mutation } from "@k2b/stdlib/solid";
import { createComponent, type JSX } from "solid-js";
import { Dynamic, renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import type { ButtonMutation } from "./index";

// What the server sends for a primitive is what the browser shows on its first render: these cases differed (#4147,
// #4148). The v2 modules are Solid modules (`.tsx`), compiled by the registered plugin, so they are imported after it.
const root = mkdtempSync(resolve(tmpdir(), "k2-v2-server-markup-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { Cells, Pane, Tiles, Workspace } = await import("./layout");
const { Check, Choice, Field, Input, Select } = await import("./controls");
const { List, Row, Table, Text } = await import("./content");
const { CodeFigure, Nav, Notice, Steps, Tabs } = await import("./components");
const { createTableLayout, readTableLayout } = await import("./table-layout");
const { readWidthCookie, retainedWidth } = await import("./width-cookie");
const { ActionButton, Button } = await import("./button");
const { Empty } = await import("./states");
const { Heat } = await import("./heat");
const { Section } = await import("./structure");
const { SectionLevel } = await import("./section-level");
const { Figures } = await import("./figures");
const { StatusRow } = await import("./components");
const { Reactions } = await import("./reactions");
const { checkReactionMessages } = await import("./reaction-messages");
const { Demo: FieldOverflowDemo, MarkedLabel, longLabel } = await import("../../test/v2-field-overflow.demo");
const { Demo: PhoneNavDemo } = await import("../../test/v2-phone-nav.demo");

test("standalone Workspace sends its sidebar room and phone trigger without a Cloud shell", () => {
  const markup = renderToString(() => createComponent(PhoneNavDemo, {}));
  expect(markup).toMatch(/data-k2-room="[1-9]\d*"/);
  expect(markup).toContain("k2-ws-toggle");
  expect(markup).not.toContain("data-k2-host-navigation");
});

test("busy actions send their state, original name and spinner without native disabling", () => {
  const action = { label: "Try again", icon: "refresh", busy: true, onClick: () => undefined };
  const markup = renderToString(() => [
    createComponent(Notice, { tone: "bad", children: "Delivery updates could not load.", primary: action }),
    createComponent(Notice, { tone: "bad", children: "Delivery updates could not load.", actions: [{ ...action, icon: undefined }] }),
    createComponent(Row, { lines: ["Delivery 1042"], action }),
    createComponent(Empty, { icon: "inbox", text: "No delivery updates loaded.", action }),
    createComponent(ActionButton, { action, iconOnly: true }),
  ]);
  expect(markup.match(/aria-busy="true"/g)).toHaveLength(5);
  expect(markup.match(/aria-disabled="true"/g)).toHaveLength(5);
  expect(markup.match(/class="k2-btn-busy"/g)).toHaveLength(5);
  expect(markup.match(/class="k2-btn-label">Try again/g)).toHaveLength(4);
  expect(markup).not.toMatch(/ disabled(?:[ =>])/);
});

test("a bad notice is an alert unless it says it was there on load; other tones never are", () => {
  const role = (props: Parameters<typeof Notice>[0]) => renderToString(() => createComponent(Notice, props)).match(/role="([a-z]+)"/)?.[1];
  expect(role({ tone: "bad", children: "Die Waage antwortet nicht." })).toBe("alert");
  expect(role({ tone: "bad", announce: true, children: "Die Waage antwortet nicht." })).toBe("alert");
  // a problem already standing when the page loads reads as a note: no alert on every visit
  expect(role({ tone: "bad", announce: false, children: "Der Beleg steht im Fehler." })).toBe("note");
  expect(role({ tone: "warn", children: "Wartet auf Freigabe." })).toBe("note");
  expect(role({ tone: "note", announce: true, children: "Interne Notiz." })).toBe("note");
});

test("number targets arrive once with readable names before JavaScript", () => {
  const markup = renderToString(() => [
    createComponent(Figures, {
      value: 0,
      label: "Accounts",
      href: "/accounts",
      figures: [
        { value: 3, label: "Documents", href: "/documents", link: { label: "Documents again", href: "/documents" } },
        { value: "2 late", label: "Delayed", status: "warn", href: "/delayed" },
      ],
    }),
    createComponent(StatusRow, {
      lead: "7 unread",
      href: "/unread",
      facts: [{ before: "Today", value: 0, after: "processed", href: "/today" }],
    }),
    createComponent(Tiles, {
      variant: "card",
      items: [{ title: "Projects", icon: "folder", href: "/projects", stats: [{ label: "4 active", href: "/active" }] }],
    }),
  ]);
  for (const href of ["/accounts", "/documents", "/unread", "/today", "/projects"])
    expect(markup.match(new RegExp(`href="${href}"`, "g"))).toHaveLength(1);
  expect(markup).toContain('aria-label="Accounts: 0"');
  expect(markup).toContain('aria-label="Today 0 processed"');
  expect(markup).not.toContain('href="/delayed"');
  expect(markup).not.toContain('href="/active"');
});

test("numbers without targets retain bare values and empty targets retain their chevrons", () => {
  const render = (href?: string) =>
    renderToString(() => [
      createComponent(Figures, { value: 1, label: "Accounts", href, figures: [{ value: 2, label: "Documents", href }] }),
      createComponent(StatusRow, { lead: "3 unread", href, facts: [{ value: 4, href }] }),
      createComponent(Tiles, { variant: "card", items: [{ title: "Inventory", icon: "table", stats: [{ label: "5 tables", href }] }] }),
    ]).replace(/<!--.*?-->/g, "");
  const plain = render();
  expect(plain).not.toContain("k2-number-link");
  // a figure stands in its value's place (HeldValue), with no link around it
  expect(plain).toContain('<span class="k2-held">2</span></b>');
  expect(plain).toContain(">3 unread</span>");
  expect(plain).toContain(">4</b>");
  expect(plain).toContain(">5 tables</span>");
  const linked = render("");
  expect(linked.match(/href=""/g)).toHaveLength(5);
  expect(linked.match(/aria-hidden="true">›/g)).toHaveLength(5);
});

test("an overdue step arrives with its warning and reason before JavaScript", () => {
  const markup = renderToString(() =>
    createComponent(Steps, {
      label: "Invoice progress",
      items: [{ label: "Due", state: "late", reason: "14 days overdue" }],
    }),
  );
  expect(markup).toContain('data-state="late"');
  expect(markup).toContain('data-name="exclamation-mark"');
  expect(markup).toContain("14 days overdue");
  expect(markup).not.toContain('data-name="check"');
  expect(markup).not.toContain('aria-current="step"');
});

test("a current cell sends its state, link and zero count before JavaScript", () => {
  const markup = renderToString(() =>
    createComponent(Cells.Cell, { icon: "inbox", label: "Open", value: "0 €", count: 0, current: true, href: "/invoices" }),
  );
  expect(markup).toContain('aria-current="true"');
  expect(markup).toContain('data-current=""');
  expect(markup).toContain('href="/invoices"');
  expect(markup).toContain('class="k2-cell-count">0</span>');
  const other = renderToString(() => createComponent(Cells.Cell, { icon: "check", label: "Paid", value: 12, current: false }));
  expect(other).not.toContain("aria-current");
  expect(other).not.toContain("data-current");
});

test("unavailable row selections have distinct descriptions before JavaScript", () => {
  const reason = "Already part of payment run 1042";
  const markup = renderToString(() => [
    createComponent(Row, { lines: ["Invoice 1042"], select: { selected: false, unavailable: reason, onChange: () => {} } }),
    createComponent(Table<{ id: string }>, {
      rows: [{ id: "1042" }],
      rowKey: (row) => row.id,
      columns: [{ title: "Invoice", cell: (row) => row.id }],
      select: { selected: [], onChange: () => {}, all: "All invoices", row: (row) => row.id, unavailable: () => reason },
    }),
  ]);
  const ids = [...markup.matchAll(/aria-describedby="([^"]+)"/g)].map((match) => match[1]);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
  // Both row boxes keep the focus for their reason; select-all has nothing to choose or clear.
  expect(markup.match(/ aria-disabled="true"/g)).toHaveLength(2);
  expect(markup.match(/ disabled/g)).toHaveLength(1);
  for (const id of ids) expect(markup).toContain(`id="${id}">${reason}</span>`);
  expect(markup.match(/title="Already part of payment run 1042"/g)).toHaveLength(2);
});

test("a real mutation result binds without a cast and renders loading on the server", async () => {
  const result = Promise.withResolvers<{ name: string }>();
  const save = mutation.create({
    now: () => 1_798_761_600_000,
    mutation: (_vars: { id: string }) => result.promise,
  });
  const binding: ButtonMutation = save;
  const run = save.mutate({ id: "report" });
  const markup = renderToString(() => createComponent(Button, { mutation: save, type: "submit", children: "Speichern" }));
  expect(binding.status()).toBe("loading");
  expect(markup).toContain('aria-busy="true"');
  expect(markup).toContain('aria-disabled="true"');
  expect(markup).toContain("data-busy");
  expect(markup).toContain("k2-btn-busy");
  expect(markup).not.toContain("k2-toast");
  result.resolve({ name: "Bericht" });
  expect(await run).toBe("success");
});

test("Nav sends hints as descriptions on places and closed folds with unique ids", () => {
  const markup = renderToString(() =>
    createComponent(Nav, {
      title: "Mail",
      icon: "mail",
      groups: [
        {
          items: [
            { label: "Inbox", spokenLabel: "Inbox for all mailboxes", hint: "New messages", icon: "inbox", href: "#inbox" },
            { label: "More", hint: "Archived messages", items: [{ label: "Archive", icon: "archive", href: "#archive" }] },
          ],
        },
      ],
    }),
  );
  const ids = [...markup.matchAll(/aria-describedby="([^"]+)"/g)].map((match) => match[1]);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
  for (const [index, hint] of ["New messages", "Archived messages"].entries())
    expect(markup).toContain(`id="${ids[index]}" aria-hidden="true">${hint}</span>`);
  expect(markup).toContain('aria-expanded="false"');
  expect(markup).toContain('aria-label="Inbox for all mailboxes"');
});

test("persistent panes keep their own slots across conditional siblings", () => {
  const render = (optional: boolean, lastIndex?: number) =>
    renderToString(() =>
      createComponent(Pane.Split, {
        persist: { key: "conditional", max: 600, widths: [300, 350, 450] },
        get children() {
          return [
            createComponent(Pane, { width: { min: 240, default: 320 }, persistIndex: 0 }),
            optional ? createComponent(Pane, { width: { min: 240, default: 320 }, persistIndex: 1 }) : undefined,
            createComponent(Pane, { width: { min: 240, default: 320 }, persistIndex: lastIndex }),
          ];
        },
      }),
    );
  expect(render(false, 2).match(/--k2-pane-w:\s*\d+px/g)).toEqual(["--k2-pane-w:300px", "--k2-pane-w:450px"]);
  expect(render(true, 2).match(/--k2-pane-w:\s*\d+px/g)).toEqual(["--k2-pane-w:300px", "--k2-pane-w:350px", "--k2-pane-w:450px"]);
  for (const index of [undefined, -1, 0.5, 64]) {
    expect(render(false, index)).not.toContain("450px");
    expect(render(false, index)).toContain("--k2-pane-w:320px");
  }
});

test("persisted widths are validated and clamped before the server renders panes and columns", () => {
  const widths = readWidthCookie("other=private; k2_widths_orders=%5B420%5D", "orders");
  const persist = { key: "orders", max: 600, widths };
  const pane = renderToString(() =>
    createComponent(Pane.Split, {
      persist,
      get children() {
        return [createComponent(Pane, { width: { min: 240, default: 320 }, persistIndex: 0, label: "List" }), createComponent(Pane, {})];
      },
    }),
  );
  expect(pane).toMatch(/--k2-pane-w:\s*420px/);
  const encoded = encodeURIComponent(JSON.stringify({ orders: { widths: { name: 420, state: 999 } } }));
  const initial = readTableLayout(`other=private; k2_table_layouts=${encoded}`, "orders");
  const table = renderToString(() =>
    createComponent(Table<string>, {
      rows: ["Order"],
      columns: createTableLayout<string>({
        key: "orders",
        initial,
        columns: [
          { id: "customer", title: "Customer", rest: true, width: { min: 160, default: 220 }, cell: (row) => row },
          { id: "name", title: "Name", width: { min: 120, default: 200 }, cell: (row) => row },
          { id: "state", title: "State", width: { fixed: 100 }, cell: () => "Open" },
        ],
      }),
    }),
  );
  expect(table).toContain("--k2-col-1:clamp(120px, calc(100cqi - 260px), 420px)");
  expect(table).toContain("--k2-col-2:100px");
  expect(table).not.toContain("999px");
  expect(table).not.toContain("private");
  const rest = renderToString(() =>
    createComponent(Table<string>, {
      rows: ["Order"],
      columns: [
        { title: "Name", rest: true, width: { min: 120, default: 200 }, cell: (row) => row },
        { title: "State", width: { fixed: 100 }, cell: () => "Open" },
      ],
    }),
  );
  expect(rest).toMatch(/--k2-table-least:\s*300px/);
  expect(rest).not.toContain("420px");
  for (const raw of [
    "%broken",
    "%5B%22wide%22%5D",
    "%5Bnull%2C%7B%7D%5D",
    encodeURIComponent(JSON.stringify(Array(65).fill(200))),
    "1".repeat(2049),
  ])
    expect(readWidthCookie(`k2_widths_orders=${raw}`, "orders")).toBeUndefined();
  expect(readWidthCookie(undefined, "orders")).toBeUndefined();
  expect(retainedWidth({ ...persist, widths: [-100] }, 0, { min: 240, default: 320 })).toBe(240);
  expect(retainedWidth({ ...persist, widths: [1e30] }, 0, { min: 240, default: 320 })).toBe(600);
  expect(retainedWidth({ ...persist, max: 600.6, widths: [1e30] }, 0, { min: 240, default: 320 })).toBe(600.6);
  expect(retainedWidth({ ...persist, widths: [-100] }, 0, { min: 240.4, default: 320 })).toBe(240.4);
  expect(retainedWidth(persist, 0, { fixed: 300 })).toBeUndefined();
});

test("NavFold opens every ancestor of a current descendant on the server and leaves unrelated folds closed", () => {
  const markup = renderToString(() =>
    createComponent(Nav, {
      title: "Invoices",
      icon: "receipt",
      groups: [
        {
          items: [
            { label: "More", items: [{ label: "Invoices", items: [{ label: "Open", icon: "receipt", href: "/open", current: true }] }] },
            { label: "Archive", items: [{ label: "2025", icon: "archive", href: "/archive" }] },
          ],
        },
      ],
    }),
  );
  expect(markup.match(/aria-expanded="true"/g)).toHaveLength(2);
  expect(markup.match(/aria-expanded="false"/g)).toHaveLength(1);
  expect(markup).toContain('aria-current="page"');
  expect(markup.match(/data-holds-current/g)).toHaveLength(2);
});

test("NavFold with open starts open on the server without a current descendant", () => {
  const markup = renderToString(() =>
    createComponent(Nav, {
      title: "Office",
      icon: "receipt",
      groups: [
        {
          items: [
            { label: "Outgoing", open: true, items: [{ label: "Drafts", icon: "file", href: "/drafts" }] },
            { label: "Archive", items: [{ label: "2025", icon: "archive", href: "/archive" }] },
          ],
        },
      ],
    }),
  );
  expect(markup.match(/aria-expanded="true"/g)).toHaveLength(1);
  expect(markup.match(/aria-expanded="false"/g)).toHaveLength(1);
  expect(markup).not.toContain("data-holds-current");
});

test("Reactions sends its chips, counts, pressed state and add button, without an open picker", () => {
  expect(checkReactionMessages()).toEqual([]);
  const markup = renderToString(() =>
    createComponent(Reactions, {
      label: "Reactions",
      reactions: [
        { key: "👍", emoji: "👍", count: 3, own: true },
        { key: "🎉", emoji: "🎉", count: 12 },
      ],
      onToggle: () => {},
      add: { onPick: () => {} },
    }),
  );
  expect(markup).toContain('role="group" aria-label="Reactions"');
  expect(markup).toContain('aria-pressed="true"');
  expect(markup).toContain('aria-pressed="false"');
  // each count carries the room of its figures, so a live count with as many figures keeps its chip's width
  expect(markup).toMatch(/class="k2-reaction-count" style="--k2-digits:\s?1;?">3</);
  expect(markup).toMatch(/class="k2-reaction-count" style="--k2-digits:\s?2;?">12</);
  expect(markup).toContain('aria-label="Add reaction"');
  expect(markup).not.toContain('data-k2-part="EmojiPicker"');
});

const split = (more: JSX.Element) =>
  renderToString(() =>
    createComponent(Pane.Split, {
      get children() {
        return [createComponent(Pane, { label: "Liste", children: createComponent(Text, { children: "Eintrag" }) }), more];
      },
    }),
  );
const seams = (markup: string) => markup.match(/class="k2-seam"/g)?.length ?? 0;

test("tabs send trailing symbols and application-owned accessible words on the server", () => {
  const markup = renderToString(() =>
    createComponent(Tabs, {
      label: "Kundenansichten",
      items: [
        { label: "Übersicht", onClick: () => {} },
        { label: "Bestellungen", href: "?view=orders", endIcon: "star" },
        { label: "Rechnungen", count: 12, href: "/invoices", endIcon: "arrow-up-right", iconLabel: "öffnet eine andere Seite" },
      ],
    }),
  );
  expect(markup).toContain('class="ti ti-star k2-icon"');
  expect(markup).toMatch(/ti-star[^>]*aria-hidden="true"/);
  expect(markup).toMatch(/<span data-end(?:="")?><i[^>]*ti-arrow-up-right[^>]*aria-hidden="true"/);
  expect(markup).not.toContain('data-tone="muted"');
  expect(markup).toContain('class="k2-hidden-text">, öffnet eine andere Seite</span>');
  expect(markup.indexOf('class="k2-tab-count"')).toBeLessThan(markup.indexOf("ti-arrow-up-right"));
  const plain = renderToString(() => createComponent(Tabs, { label: "Views", items: [{ label: "Invoices", href: "/invoices" }] }));
  expect(plain).not.toContain("arrow-up-right");
  expect(plain).not.toContain("k2-hidden-text");
});

test("a Check can hide its label visually while sending its accessible name in server markup", () => {
  const markup = renderToString(() => createComponent(Check, { label: "Karte auswählen", labelHidden: true }));
  expect(markup).toContain("Karte auswählen");
  expect(markup).toContain('data-label-hidden=""');
  expect(markup).toContain('class="k2-choice-text k2-hidden-text"');
  expect(markup).not.toContain('aria-hidden="true"');
  expect(renderToString(() => createComponent(Check, { label: "Karte auswählen" }))).not.toContain("data-label-hidden");
});

test("a split draws no seam for a child that renders nothing, so `{open && <Pane …/>}` draws one line", () => {
  const alone = seams(split(undefined));
  expect(alone).toBe(1);
  for (const nothing of [false, true, null, ""]) expect(seams(split(nothing))).toBe(alone);
});

// The place of a declared detail stands only while no detail is open, on the server as in the browser: an open detail
// registers itself while it renders, so the server must decide where it draws the place, never ahead (#4445 review).
test("a workspace draws the empty detail's place only while no detail is open, also on the server", () => {
  const page = (open: boolean) =>
    renderToString(() =>
      createComponent(Workspace, {
        detail: true,
        detailEmpty: { icon: "mail", text: "Keine Nachricht ausgewählt" },
        get children() {
          return createComponent(Pane.Split, {
            get children() {
              return [
                createComponent(Pane, { label: "Liste", children: createComponent(Text, { children: "Eintrag" }) }),
                open
                  ? createComponent(Pane, { label: "Nachricht", detail: true, children: createComponent(Text, { children: "Text" }) })
                  : undefined,
              ];
            },
          });
        },
      }),
    );
  expect(page(true)).not.toContain("data-detail-empty");
  expect(page(false)).toContain("data-detail-empty");
});

// `detailEmpty widen`: while no detail is open, the server already gives its place to the column before it (the split
// says so, no empty place stands), so the first picture is the wide list; an open detail brings the plain split back.
test("a workspace whose empty detail widens marks its split only while no detail is open, also on the server", () => {
  const page = (open: boolean) =>
    renderToString(() =>
      createComponent(Workspace, {
        detail: true,
        detailEmpty: { widen: true },
        get children() {
          return createComponent(Pane.Split, {
            get children() {
              return [
                createComponent(Pane, {
                  label: "Liste",
                  width: { min: 320, default: 432 },
                  children: createComponent(Text, { children: "Eintrag" }),
                }),
                open
                  ? createComponent(Pane, { label: "Nachricht", detail: true, children: createComponent(Text, { children: "Text" }) })
                  : undefined,
              ];
            },
          });
        },
      }),
    );
  expect(page(false)).toMatch(/class="k2-split"[^>]*data-widen=""/);
  expect(page(false)).not.toContain("data-detail-empty");
  expect(page(true)).not.toContain("data-widen");
  expect(page(true)).not.toContain("data-detail-empty");
});

// HTML drops one newline at the start of a textarea's text: the server sends one more, so leading blank lines stay.
// A first start in the middle of the page (W2/W4): the server's markup already places it, so nothing moves when the
// page hydrates. Both are CSS alone, set by the attributes and the one inline value the server sends.
test("a centred pane and tiles that share a row are placed by the server's markup alone", () => {
  const pane = renderToString(() => createComponent(Pane, { label: "Notizbücher", center: true, children: "Start" }));
  expect(pane).toMatch(/<section[^>]*class="k2-pane"[^>]*data-center=""/);
  expect(renderToString(() => createComponent(Pane, { label: "Notizbücher", children: "Start" }))).not.toContain("data-center");
  const tiles = (perRow?: number) =>
    renderToString(() => createComponent(Tiles, { label: "Wege", perRow, items: [{ icon: "notebook", title: "Tagebuch" }] }));
  expect(tiles(4)).toMatch(/data-per-row=""[^>]*style="--k2-per-row:\s*4;\s*--k2-per-row-half:\s*2"/);
  // where n do not fit, a row holds half of them, rounded up
  expect(tiles(3)).toMatch(/--k2-per-row-half:\s*2"/);
  // a count is a whole number of at least one
  expect(tiles(2.7)).toMatch(/--k2-per-row:\s*2;/);
  expect(tiles(-3)).toMatch(/--k2-per-row:\s*1;\s*--k2-per-row-half:\s*1"/);
  expect(tiles(undefined)).not.toContain("data-per-row");
  expect(tiles(undefined)).not.toContain("--k2-per-row");
});

test("a table with a phone form sends both forms from the server, so the first picture is right at any width", () => {
  const markup = renderToString(() =>
    createComponent(Table<{ id: string; name: string }>, {
      label: "Anfragen",
      rows: [
        { id: "a", name: "Erste" },
        { id: "b", name: "Zweite" },
      ],
      rowKey: (row) => row.id,
      columns: [{ title: "Name", cell: (row) => row.name }],
      phone: (row) => ({ lines: [row.name, row.id] }),
    }),
  );
  const phone = markup.slice(markup.indexOf('class="k2-table-phone"'));
  expect(markup).toContain('class="k2-table-scroll"');
  expect(phone.match(/data-k2-part="Row"/g)?.length).toBe(2);
});

test("a select sends its named trigger and its form input from the server, and none of the list's behaviour", () => {
  const markup = renderToString(() =>
    createComponent(Field, {
      label: "Kunde",
      name: "kunde",
      required: true,
      get children() {
        return createComponent(Select, { options: ["Anna", { value: "ben", label: "Ben Kraus" }], value: "ben" });
      },
    }),
  );
  const label = /<span class="k2-field-label" id="([^"]+)"/.exec(markup)?.[1];
  expect(markup).toMatch(new RegExp(`<button[^>]*data-k2-part="Select"[^>]*aria-labelledby="${label}"`));
  expect(markup).toMatch(/role="combobox"[^>]*aria-haspopup="listbox"[^>]*aria-expanded="false"/);
  expect(markup).toContain(">Ben Kraus<");
  expect(markup).toMatch(/<input[^>]*data-slot="select-form-input"[^>]*name="kunde"[^>]*value="ben"[^>]*required/);
  // the list and core's ids come with the behaviour, when someone reaches for the select
  expect(markup).not.toContain("ui-sdk-");
  expect(markup).not.toContain('data-slot="select-content"');
});

test("a multi-line field sends its value as the text of its textarea, leading blank lines too", () => {
  for (const value of ["Zwei <Zeilen>\nund mehr", "\nErste\nZweite", "\n\nNach zwei Leerzeilen", ""]) {
    const markup = renderToString(() => createComponent(Input, { multiline: true, label: "Notiz", value }));
    expect(markup).toContain(`>\n${value.replaceAll("<", "&lt;")}</textarea>`);
  }
  // no value: an empty textarea
  expect(renderToString(() => createComponent(Input, { multiline: true, label: "Notiz" }))).toContain(">\n</textarea>");
});

// Without CSS `field-sizing` a field of several lines is as high as its rows: the server gives it the lines of its value
// (at least its `rows`, at most ten), so it does not grow when the page comes alive.
test("a multi-line field asks for the lines of its value on the server, from its rows up to ten", () => {
  const rows = (props: { value?: string; rows?: number }) =>
    /<textarea[^>]*\brows="(\d+)"/.exec(renderToString(() => createComponent(Input, { multiline: true, label: "Notiz", ...props })))?.[1];
  expect(rows({ value: "Eine Zeile" })).toBe("3");
  expect(rows({ value: "1\n2\n3\n4\n5\n6\n7\n8" })).toBe("8");
  expect(rows({ value: Array.from({ length: 14 }, (_, line) => `Zeile ${line}`).join("\n") })).toBe("10");
  expect(rows({ value: "Eine Zeile", rows: 5 })).toBe("5");
});

// A password manager reads the server's markup, before the island hydrates: what it may fill in stands there (#4173).
test("a text field sends autocomplete, length, keyboard, spelling and capitals in the server's markup", () => {
  const markup = renderToString(() =>
    createComponent(Input, {
      label: "Code",
      name: "code",
      type: "password",
      autocomplete: "one-time-code",
      maxLength: 8,
      inputMode: "numeric",
      spellcheck: false,
      autocapitalize: "off",
    }),
  );
  const input = markup.match(/<input[^>]*>/)?.[0] ?? "";
  for (const attribute of [
    'name="code"',
    'autocomplete="one-time-code"',
    'maxlength="8"',
    'inputmode="numeric"',
    'spellcheck="false"',
    'autocapitalize="off"',
  ])
    expect(input).toContain(attribute);
  expect(renderToString(() => createComponent(Input, { multiline: true, label: "Notiz", spellcheck: true }))).toContain(
    'spellcheck="true"',
  );
  // without them the field stays as it was: no attribute is guessed
  expect(renderToString(() => createComponent(Input, { label: "Suche" }))).not.toMatch(
    /autocomplete|maxlength|inputmode|spellcheck|autocapitalize/,
  );
});

test("a code figure shows the code in groups and reads it sign by sign with what it is for", () => {
  const markup = renderToString(() => createComponent(CodeFigure, { value: "123456", label: "Vergleichscode" }));
  expect(markup).toContain(">Vergleichscode: 1 2 3 4 5 6</span>");
  expect([...markup.matchAll(/<span aria-hidden="true">(\d+)<\/span>/g)].map((match) => match[1])).toEqual(["123", "456"]);
});

// A page of one task (a code to enter) focuses its field before any script runs; a field elsewhere does not.
test("a text field takes the focus from the server's markup only when it says so, and sends a form it does not stand in", () => {
  const input = (props: { autofocus?: boolean; form?: string }) =>
    renderToString(() => createComponent(Input, { label: "Code", name: "user_code", ...props })).match(/<input[^>]*>/)?.[0] ?? "";
  expect(input({ autofocus: true, form: "code-form" })).toMatch(/autofocus/);
  expect(input({ autofocus: true, form: "code-form" })).toContain('form="code-form"');
  expect(input({})).not.toMatch(/autofocus|form=/);
});

test("a submit button sends the form and the answer it names; a link carries none of them", () => {
  const button = renderToString(() =>
    createComponent(Button, { type: "submit", form: "decision", name: "decision", value: "deny", children: "Ablehnen" }),
  );
  for (const attribute of ['type="submit"', 'form="decision"', 'name="decision"', 'value="deny"']) expect(button).toContain(attribute);
  const link = renderToString(() =>
    createComponent(Button, { href: "/", form: "decision", name: "decision", value: "deny", children: "Start" }),
  );
  expect(link).not.toMatch(/form=|name=|value=/);
});

// Terms beside a form open in a new tab, so what was filled in stays; other links open in place.
test("text that leads somewhere opens a new tab only when asked", () => {
  const link = (newTab?: boolean) =>
    renderToString(() => createComponent(Text, { href: "/legal/terms", newTab, children: "Nutzungsbedingungen" }));
  expect(link(true)).toMatch(/<a[^>]*target="_blank"[^>]*rel="noopener"/);
  expect(link()).not.toMatch(/target=|rel=/);
});

// A page to read, not to arrange (a visitor page, a wall screen): a fixed width keeps the column, without a grip.
test("a fixed width keeps a column and a table column without a grip", async () => {
  const { Table } = await import("./content");
  const fixed = { fixed: 360 };
  const panes = renderToString(() =>
    createComponent(Pane.Split, {
      get children() {
        return [
          createComponent(Pane, { label: "Liste", children: "Liste" }),
          createComponent(Pane, { side: true, label: "Seite", width: fixed, children: "Seite" }),
        ];
      },
    }),
  );
  expect(panes).toContain('class="k2-seam"');
  expect(panes).not.toContain("data-k2-grip");
  const table = (width: { fixed: number } | { min: number; default: number }) =>
    renderToString(() =>
      createComponent(Table<{ name: string }>, {
        label: "Programm",
        rows: [{ name: "Lesung" }],
        columns: [
          { title: "Name", width, cell: (row: { name: string }) => row.name },
          { title: "Ort", cell: () => "Saal 2" },
        ],
      }),
    );
  expect(table(fixed)).not.toContain("k2-cgrip");
  expect(table({ min: 280, default: 360 })).toContain("k2-cgrip");
  expect(table(fixed)).toContain("width:360px");
});

// A meter near or at its limit says so in colour too, as the chip beside it says it in words.
test("a meter carries its state only when it has one", async () => {
  const { Progress } = await import("./marks");
  expect(renderToString(() => createComponent(Progress, { value: 120, of: 120, status: "bad" }))).toContain('data-status="bad"');
  expect(renderToString(() => createComponent(Progress, { value: 9, of: 12 }))).not.toContain("data-status");
});

test("an empty state that went wrong carries its tone on its sign; a plain one stays neutral", () => {
  const sign = (markup: string) => markup.match(/<span class="k2-sign"[^>]*>/)?.[0] ?? "";
  const failed = renderToString(() =>
    createComponent(Empty, { icon: "alert-triangle", text: "Die Seite konnte nicht geöffnet werden.", tone: "bad" }),
  );
  expect(sign(failed)).toContain('data-tone="bad"');
  const waiting = renderToString(() => createComponent(Empty, { icon: "clock", text: "Der Dienst startet gerade.", tone: "warn" }));
  expect(sign(waiting)).toContain('data-tone="warn"');
  // without a tone nothing is guessed, and no retry appears: it is not `Failed`
  const plain = renderToString(() => createComponent(Empty, { icon: "inbox", text: "Noch keine Einlieferung." }));
  expect(sign(plain)).not.toContain("data-tone");
  expect(failed).not.toContain("refresh");
});

// A note's outline comes from the server already at its levels, heard as such before any script runs.
test("a row at a level sends it in the server's markup: aria-level in a list, the level for its step outside one", () => {
  const inList = renderToString(() =>
    createComponent(List, {
      label: "Inhalt",
      get children() {
        return [createComponent(Row, { lines: ["Werkstattordnung"], level: 1 }), createComponent(Row, { lines: ["Feiertage"], level: 3 })];
      },
    }),
  );
  expect(inList).toMatch(/role="listitem"[^>]*aria-level="3"|aria-level="3"[^>]*role="listitem"/);
  expect(inList).toContain('data-level="1"');
  // outside a list a row has no role, so no aria-level either; it still stands at its step
  const alone = renderToString(() => createComponent(Row, { lines: ["Feiertage"], level: 3 }));
  expect(alone).toContain('data-level="3"');
  expect(alone).not.toContain("aria-level");
  // a level outside 1..6 stands at the edge and says nothing, so it never voids the row's padding
  for (const level of [0, 7, 2.5]) {
    const odd = renderToString(() =>
      createComponent(List, {
        label: "Inhalt",
        get children() {
          // data that breaks the type, as a heading level read from a note may
          return createComponent(Row, { lines: ["Feiertage"], level: level as 1 });
        },
      }),
    );
    expect(odd).not.toContain("data-level");
    expect(odd).not.toContain("aria-level");
  }
});

// The page's live region is in the server markup: a region that exists before its first news is heard.
test("a Workspace brings the page's live region in its server markup: a status and an alert, empty", () => {
  const markup = renderToString(() => createComponent(Workspace, { children: createComponent(Pane, { label: "Liste", children: "" }) }));
  expect(markup).toContain('data-k2-part="Announcer"');
  expect(markup).toMatch(/role="status"[^>]*aria-live="polite"/);
  expect(markup).toMatch(/role="alert"[^>]*aria-live="assertive"/);
});

// What spans every column comes with the first markup, between the head and the columns, so nothing moves later.
test("a Workspace sends its top across the columns in the server's markup, between its head and its panes", () => {
  const markup = renderToString(() =>
    createComponent(Workspace, {
      get top() {
        return createComponent(Text, { children: "41 Hosts aus FreeIPA" });
      },
      get children() {
        return createComponent(Pane, { label: "Liste", children: "" });
      },
    }),
  );
  expect(markup).toMatch(/<div class="k2-slot" data-slot="top">.*41 Hosts aus FreeIPA.*<\/div>.*data-k2-part="Pane"/s);
  const without = renderToString(() => createComponent(Workspace, { children: createComponent(Pane, { label: "Liste", children: "" }) }));
  expect(without).not.toContain('data-slot="top"');
});

// The server sends the rail and its seam with the state it renders (narrowed: its grip says 56 and "Nur Symbole"), so
// nothing changes when the page comes alive; a sidebar the rail cannot show, or one that asks for none, only moves.
test("a Workspace's sidebar narrows to a rail from the server on where it asks and every entry has a symbol; otherwise its grip is plain", async () => {
  const { Nav } = await import("./components");
  const { navRail } = await import("./nav-rail");
  const { LocaleProvider } = await import("../intl/locale");
  const page = (props: { collapsible?: typeof navRail; sidebarCollapsed?: boolean }, nav: Partial<Parameters<typeof Nav>[0]> = {}) =>
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(Workspace, {
            ...props,
            sidebarLabel: "Breite der Seitenleiste",
            get sidebar() {
              return createComponent(Nav, { title: "Chat", icon: "message", groups: [], ...nav });
            },
            children: createComponent(Pane, { label: "Liste", children: "" }),
          });
        },
      }),
    );
  const open = page({ collapsible: navRail });
  expect(open).not.toMatch(/k2-nav-away|k2-ws-collapse|data-collapse-in-nav/);
  expect(open).toMatch(/data-collapsible=""/);
  expect(open).toMatch(
    /role="separator"[^>]*aria-label="Seitenleiste – ziehen oder Eingabe für die Symbolleiste"|aria-label="Seitenleiste – ziehen oder Eingabe für die Symbolleiste"[^>]*role="separator"/,
  );
  expect(open).toMatch(/aria-valuemin="56"/);
  expect(open).toMatch(/data-min="200"/);
  const shut = page({ collapsible: navRail, sidebarCollapsed: true });
  expect(shut).toMatch(/data-collapsed=""/);
  expect(shut).toContain('aria-label="Seitenleiste – ziehen oder Eingabe zum Ausklappen"');
  expect(shut).toMatch(/aria-valuenow="56"/);
  expect(shut).toContain('aria-valuetext="Nur Symbole"');
  const fold = { label: "Archiv", items: [{ label: "2025", icon: "folder", href: "#2025" }] };
  const plains = [
    page({ sidebarCollapsed: true }),
    // no symbol for the fold, no symbols for the app's own rows, no room for a field
    page({ collapsible: navRail, sidebarCollapsed: true }, { groups: [{ items: [fold] }] }),
    page({ collapsible: navRail, sidebarCollapsed: true }, { foot: [fold] }),
    page({ collapsible: navRail, sidebarCollapsed: true }, { list: "Zeilen" }),
    page({ collapsible: navRail, sidebarCollapsed: true }, { switcher: "Werkstatt" }),
    page({ collapsible: navRail, sidebarCollapsed: true }, { primary: { label: "Neu" } }),
    page({ collapsible: navRail, sidebarCollapsed: true }, { actions: [{ label: "Suchen", icon: "search" }, { label: "Hilfe" }] }),
    page({ collapsible: navRail, sidebarCollapsed: true }, { search: { label: "Suchen", value: "", onInput: () => {} } }),
  ];
  for (const plain of plains) {
    expect(plain).not.toMatch(/data-collapsible|data-collapsed/);
    expect(plain).toContain('aria-label="Breite der Seitenleiste"');
    expect(plain).toMatch(/aria-valuemin="200"/);
    expect(plain).not.toContain("data-min");
  }
  // with a symbol the fold stands in the rail as the button of a menu
  const folds = page({ collapsible: navRail }, { groups: [{ items: [{ ...fold, icon: "archive" }] }] });
  expect(folds).toMatch(/data-collapsible=""/);
  expect(folds).toContain("k2-nav-rail");
  // an entry brings its tip from the server on; a sidebar that cannot narrow keeps its markup as it was
  const place = { groups: [{ items: [{ label: "Eingang", icon: "inbox", href: "#e" }] }] };
  expect(page({ collapsible: navRail }, place)).toContain('data-k2-tip="Eingang"');
  expect(page({}, place)).not.toMatch(/<a [^>]*class="k2-ni"[^>]*(?:title|data-k2-tip)=/);
  expect(page({}, { groups: [{ items: [{ ...fold, icon: "archive" }] }] })).not.toContain("k2-nav-rail");
});

// An island renders its Workspace again in the browser, without the provider: the page carries the state as a mark.
test("WorkspaceLayout writes the page's sidebar state as a hidden mark for the Workspaces islands render", async () => {
  const { WorkspaceLayout } = await import("./layout");
  const mark = (sidebarCollapsed?: boolean) => renderToString(() => createComponent(WorkspaceLayout, { sidebarCollapsed, children: "" }));
  expect(mark(true)).toMatch(/<span hidden[^>]*data-k2-workspace-layout[^>]*data-sidebar-collapsed=""/);
  expect(mark(false)).toContain("data-k2-workspace-layout");
  expect(mark(false)).not.toContain("data-sidebar-collapsed");
});

test("Failed puts one retry button inside the sentence, in the position chosen by the translator", async () => {
  const { Failed } = await import("./failed");
  const { resolveUiMessages } = await import("../intl/messages");
  const render = (text: string, retryLabel?: string) =>
    renderToString(() => createComponent(Failed, { text, retryLabel, onRetry: () => undefined }))
      .replace(/ data-hk="[^"]*"/g, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/\s+>/g, ">");
  const button = (label: string) => `<button type="button" class="k2-state-inline" data-k2-part="Button">${label}</button>`;
  const fallback = render("Nicht geladen.");
  expect(fallback).toContain(`<span class="k2-state-text">Nicht geladen. ${button(resolveUiMessages().retry)}</span>`);
  const placed = render("Du kannst es {action}.", "erneut versuchen");
  expect(placed).toContain(`<span class="k2-state-text">Du kannst es ${button("erneut versuchen")}.</span>`);
  for (const html of [fallback, placed]) {
    expect(html.match(/<button\b/g)).toHaveLength(1);
    expect(html).toContain('role="alert"');
  }
});

test("Ticks are drawn by the server alone: a picture with its sentence and one tick per slot", async () => {
  const { Ticks } = await import("./marks");
  const markup = renderToString(() =>
    createComponent(Ticks, { slots: ["none", "ok", "bad"], label: "Quelle: 2 Abrufe, 1 fehlgeschlagen", color: "#7c3aed" }),
  );
  expect(markup).toContain('role="img"');
  expect(markup).toContain('aria-label="Quelle: 2 Abrufe, 1 fehlgeschlagen"');
  expect(markup.match(/<i data-s="(ok|bad|none)"/g)).toEqual(['<i data-s="none"', '<i data-s="ok"', '<i data-s="bad"']);
  expect(markup).toContain("--k2-c:#7c3aed");
});

test("a RangeBar is drawn by the server alone: its words, its place on the scale and the colours of its part", async () => {
  const { RangeBar } = await import("./marks");
  const markup = renderToString(() =>
    createComponent(RangeBar, {
      from: 0,
      to: 10,
      domain: [-10, 30],
      stops: [
        { at: 0, color: "#0369a1" },
        { at: 10, color: "#15803d" },
      ],
      label: "0° bis 10°",
    }),
  );
  expect(markup).toContain('role="img"');
  expect(markup).toContain('aria-label="0° bis 10°"');
  // a quarter in from the start, half the scale short of its end
  expect(markup).toContain("--k2-range-start:25%");
  expect(markup).toContain("--k2-range-end:50%");
  expect(markup).toContain("--k2-range-fill:linear-gradient(var(--k2-range-way, to right), #0369a1 0%, #15803d 100%)");
});

test("a RangeBar reads from and to in either order, holds a range past its scale to the scale, and stays empty without numbers", async () => {
  const { RangeBar } = await import("./marks");
  const draw = (from: number, to: number) =>
    renderToString(() => createComponent(RangeBar, { from, to, domain: [0, 10], label: "Bereich" }));
  // the order does not matter
  expect(draw(8, 2)).toBe(draw(2, 8));
  // past the scale: held to its ends
  const past = draw(-5, 15);
  expect(past).toContain("--k2-range-start:0%");
  expect(past).toContain("--k2-range-end:0%");
  // at the scale's very end: a stub that stands at the end (the CSS keeps its 4 px inside the track)
  expect(draw(10, 10)).toContain("--k2-range-start:100%");
  // no number: the track alone, no range on it
  expect(draw(Number.NaN, 3)).not.toContain("<i");
  expect(renderToString(() => createComponent(RangeBar, { from: 1, to: 2, domain: [5, 5], label: "leer" }))).not.toContain("<i");
});

test("a RangeBar's colours are colours: stops sorted, held to the visible part, and anything else dropped", async () => {
  const { RangeBar } = await import("./marks");
  const markup = renderToString(() =>
    createComponent(RangeBar, {
      from: -20,
      to: 5,
      domain: [-10, 10],
      stops: [
        { at: 10, color: "#15803d" },
        { at: 0, color: "red), url(https://example.org/x.png), linear-gradient(red" },
        { at: -10, color: "light-dark(#1d4ed8, #93c5fd)" },
        { at: 0, color: "#0369a1;background:url(https://example.org/x.png)" },
      ],
      label: "-10° bis 5°",
    }),
  );
  expect(markup).not.toContain("url(");
  // the visible part runs from -10 to 5: the stops sit at their place on it, in the order of the scale
  expect(markup).toContain(
    "--k2-range-fill:linear-gradient(var(--k2-range-way, to right), light-dark(#1d4ed8, #93c5fd) 0%, #15803d 133.3%)",
  );
});

test("a Cover is sent by the server with its picture and its words, and without a picture it is not there", async () => {
  const { Cover } = await import("./marks");
  const named = renderToString(() => createComponent(Cover, { src: "https://cover.example/hof.jpg", alt: "Der Innenhof im Sommer" }));
  expect(named).toContain('data-k2-part="Cover"');
  expect(named).toContain('src="https://cover.example/hof.jpg"');
  // the cover is the picture and carries its words; the picture inside says nothing a second time
  expect(named).toContain('role="img"');
  expect(named).toContain('aria-label="Der Innenhof im Sommer"');
  // (an empty attribute: `alt` alone, as the server writes it)
  expect(named).toMatch(/<img [^>]*\balt(?:="")?[ >]/);
  expect(named).not.toContain("data-slim");
  // decoration says nothing to assistive technology
  const decoration = renderToString(() => createComponent(Cover, { src: "https://cover.example/hof.jpg", alt: "", slim: true }));
  expect(decoration).toContain('aria-hidden="true"');
  expect(decoration).not.toContain("aria-label");
  expect(decoration).not.toContain("role=");
  expect(decoration).toContain("data-slim");
  // no picture, no band: nothing stands in its place
  expect(renderToString(() => createComponent(Cover, { alt: "" }))).not.toContain("<");
  expect(renderToString(() => createComponent(Cover, { src: "", alt: "Hof" }))).not.toContain("<");
});

test("a RangeBar with several ranges draws each on the one track, in its own colours, under one label", async () => {
  const { RangeBar } = await import("./marks");
  const markup = renderToString(() =>
    createComponent(RangeBar, {
      // a day with a break, on a scale from 6 to 24: 8 to 12 and 14 to 18, given in any order and either direction
      ranges: [
        { from: 18, to: 14 },
        { from: 8, to: 12 },
      ],
      domain: [6, 24],
      stops: [
        { at: 6, color: "#0369a1" },
        { at: 24, color: "#15803d" },
      ],
      label: "Mo.: 08:00 bis 12:00 und 14:00 bis 18:00",
    }),
  );
  // one image with one name: the words list every range, the bars say nothing on their own
  expect(markup.match(/role="img"/g)).toEqual(['role="img"']);
  expect(markup).toContain('aria-label="Mo.: 08:00 bis 12:00 und 14:00 bis 18:00"');
  expect(markup.match(/<i /g)?.length).toBe(2);
  // in the given order: 14…18 lies 8/18 in from the start and 6/18 short of the end, 8…12 2/18 in and 12/18 short
  expect(markup).toContain("--k2-range-start:44.4%;--k2-range-end:33.3%");
  expect(markup).toContain("--k2-range-start:11.1%;--k2-range-end:66.7%");
  // each bar shows the colours of its own part of the scale: the 6…24 stops seen from 14…18 and from 8…12
  expect(markup).toContain("linear-gradient(var(--k2-range-way, to right), #0369a1 -200%, #15803d 250%)");
  expect(markup).toContain("linear-gradient(var(--k2-range-way, to right), #0369a1 -50%, #15803d 400%)");
});

test("a RangeBar without ranges, or with ranges that are no numbers, keeps its track and draws nothing on it", async () => {
  const { RangeBar } = await import("./marks");
  const closed = renderToString(() => createComponent(RangeBar, { ranges: [], domain: [6, 24], label: "So.: geschlossen" }));
  expect(closed).toContain('data-k2-part="RangeBar"');
  expect(closed).toContain('aria-label="So.: geschlossen"');
  expect(closed).not.toContain("<i");
  // a range that is no number is left out, the others stay
  const partly = renderToString(() =>
    createComponent(RangeBar, {
      ranges: [
        { from: Number.NaN, to: 12 },
        { from: 14, to: 18 },
      ],
      domain: [6, 24],
      label: "Di.: 14:00 bis 18:00",
    }),
  );
  expect(partly.match(/<i /g)?.length).toBe(1);
  // one range in `ranges` draws exactly what `from` and `to` draw
  const one = (props: { from: number; to: number } | { ranges: { from: number; to: number }[] }) =>
    renderToString(() => createComponent(RangeBar, { ...props, domain: [0, 10], label: "Bereich" }));
  expect(one({ ranges: [{ from: 2, to: 8 }] })).toBe(one({ from: 2, to: 8 }));
});

test("a decorative RangeBar says nothing to assistive technology", async () => {
  const { RangeBar } = await import("./marks");
  const markup = renderToString(() => createComponent(RangeBar, { from: 1, to: 2, domain: [0, 4], decorative: true }));
  // as a decorative Avatar: hidden from assistive technology, without words of its own
  expect(markup).toContain('aria-hidden="true"');
  expect(markup).not.toContain("aria-label");
});

test("an Icon takes a data colour as a checked --k2-c, and drops what is no colour", async () => {
  const { Icon } = await import("./marks");
  const colored = renderToString(() => createComponent(Icon, { name: "sun", color: "light-dark(#b45309, #fbbf24)" }));
  expect(colored).toContain("--k2-c:light-dark(#b45309, #fbbf24)");
  expect(colored).toContain("data-color");
  for (const color of ["red;background:url(https://example.org/x.png)", "red", "light-dark(#fff, red)"]) {
    const markup = renderToString(() => createComponent(Icon, { name: "sun", color }));
    expect(markup).not.toMatch(/--k2-c|url\(|background/);
    expect(markup).not.toContain("data-color");
  }
});

// A Heat is drawn whole by the server: every day of the 53 weeks with its tone and words, today marked and the one Tab
// stop, so the first paint needs no script and no measuring.
test("a heat sends every day of its 53 weeks, today marked, in the server's markup", () => {
  const markup = renderToString(() =>
    createComponent(Heat, {
      days: [{ date: "2026-11-27", count: 3 }],
      today: "2026-11-27",
      label: "Mails pro Tag",
      unit: (count: number) => `${count} Mails`,
    }),
  );
  // weeks from Sunday in English: Sunday to Friday reach this week, Saturday stops at the week before
  expect(markup.match(/role="gridcell"/g)).toHaveLength(370);
  expect(markup).toContain('role="grid"');
  expect(markup.match(/tabindex="0"/g)).toHaveLength(1);
  // one day with a count is the strongest tone
  expect(markup).toMatch(/data-tone="4" aria-label="Fri, Nov 27 · 3 Mails" aria-current="date"/);
});

// A record head leads with a person's round avatar or a place's square mark, drawn whole by the server: the mark's
// symbol on its colour, its picture over it, and no name of its own beside the heading that names it.
test("a record head sends a place's mark or a person's avatar before its heading in the server's markup", async () => {
  const { RecordHead } = await import("./components");
  const { InBarStart } = await import("./bar-fold");
  // the identity in the start of a head Bar (as a pane's own head a RecordHead is the tinted block, object-head tests)
  const inBar = (render: () => JSX.Element) =>
    renderToString(() =>
      createComponent(InBarStart.Provider, {
        value: true,
        get children() {
          return render();
        },
      }),
    );
  const place = inBar(() =>
    createComponent(RecordHead, {
      name: "Stadtteilcafé Lindenhof",
      mark: { icon: "coffee", color: "#9a3412", image: "https://example.org/lindenhof.png" },
    }),
  );
  const mark = place.match(/<span class="k2-mk"[^>]*>/)?.[0] ?? "";
  for (const part of ['data-k2-part="Mark"', 'aria-hidden="true"', "--k2-c:#9a3412"]) expect(mark).toContain(part);
  expect(mark).not.toContain("aria-label");
  expect(place).toContain('class="ti ti-coffee k2-icon"');
  expect(place).toContain('src="https://example.org/lindenhof.png"');
  expect(place.indexOf('class="k2-mk"')).toBeLessThan(place.indexOf('class="k2-record-name"'));
  expect(place).toMatch(/<h1 class="k2-record-name"[^>]*>Stadtteilcafé Lindenhof<\/h1>/);
  expect(place).not.toContain("k2-av");
  const person = inBar(() => createComponent(RecordHead, { name: "Ada Renz", avatar: { name: "Ada Renz" } }));
  expect(person.match(/<span class="k2-av"[^>]*>/)?.[0]).toContain('aria-hidden="true"');
  expect(person.indexOf('class="k2-av"')).toBeLessThan(person.indexOf('class="k2-record-name"'));
  expect(person).not.toContain("k2-mk");
  // a complete wrapped name says so in the server markup; one line is the default
  expect(person).not.toContain("data-wrap");
  const wrapped = inBar(() => createComponent(RecordHead, { name: "Stadtteilcafé Lindenhof", wrap: true }));
  expect(wrapped.match(/<h1 class="k2-record-name"[^>]*>/)?.[0]).toContain('data-wrap=""');
  const withMeta = inBar(() => createComponent(RecordHead, { name: "Stadtteilcafé Lindenhof", meta: "Ort · Berlin", wrap: true }));
  expect(withMeta.match(/<div class="k2-record-name"[^>]*>/)?.[0]).toContain('data-wrap=""');
  // the head writes the places its stylesheet needs itself (no `:has()`): the strut of a two-line name, the mark's place
  expect(wrapped).toContain('<span class="k2-record-strut" aria-hidden="true"');
  expect(person).not.toContain("k2-record-strut");
  expect(mark).toContain('data-record=""');
});

// A person on a button is the `Avatar` the page passes in, in the symbol's place; the button's label names it.
test("a button with a person draws the avatar it was given in place of its symbol, as decoration", async () => {
  const { Button } = await import("./button");
  const { Avatar } = await import("./marks");
  const markup = renderToString(() =>
    createComponent(Button, {
      variant: "ghost",
      icon: "user",
      label: "Zugewiesen an Mira Solberg",
      get avatar() {
        return createComponent(Avatar, { name: "Mira Solberg", decorative: true });
      },
    }),
  );
  expect(markup).toContain('aria-label="Zugewiesen an Mira Solberg"');
  expect(markup).toMatch(/class="k2-av"[^>]*aria-hidden="true"/);
  expect(markup).toContain(">MS<");
  // the person takes the symbol's place
  expect(markup).not.toContain("ti-user");
});

// Section heads A and B carry no symbol (QA round 40: Pulse's "Wird gelöscht" showed a bin): a section's head draws its
// title on the text edge, also where a screen still passes `icon` and `color`.
test("a section's head carries no symbol, also where icon and color are passed", () => {
  const markup = renderToString(() =>
    createComponent(Section, {
      title: "Wird gelöscht",
      icon: "trash",
      color: "#dc2626",
      count: 2,
      children: createComponent(Row, { lines: ["Lager"] }),
    }),
  );
  const head = markup.match(/<div class="k2-sh"[^>]*>([\s\S]*?)<\/h[23]>/)?.[1] ?? "";
  expect(head).toContain("Wird gelöscht");
  expect(head).not.toMatch(/k2-icon|k2-stile|data-name="trash"/);
});

// `reason` changes a button only while it is disabled: a button without one sends the markup it sent before `reason`
// came (copied from main 83c2d20cf1), and a disabled button with one keeps the focus and carries its words.
test("a button without a reason sends the markup it sent before; a disabled one with a reason keeps the focus", async () => {
  const { Button } = await import("./button");
  const draw = (props: Parameters<typeof Button>[0]) =>
    renderToString(() => createComponent(Button, props)).replace(/ data-hk="[^"]*"/g, "");
  const words = '<span class="k2-btn-label">Buchen</span>';
  expect(draw({ children: "Buchen" })).toBe(`<button type="button" class="k2-btn " data-k2-part="Button" >${words}</button>`);
  expect(draw({ disabled: true, children: "Buchen" })).toBe(
    `<button type="button" disabled class="k2-btn " data-k2-part="Button" >${words}</button>`,
  );
  expect(draw({ disabled: true, href: "/x", children: "Öffnen" })).toBe(
    '<a aria-disabled="true" class="k2-btn " data-k2-part="Button" ><span class="k2-btn-label">Öffnen</span></a>',
  );
  // a tip is no browser hint: it stands in the page's one tip, and as a description where the words do not say it
  const told = draw({ title: "Hinweis", children: "Buchen" });
  expect(told).toBe(draw({ tip: "Hinweis", children: "Buchen" }));
  expect(told).toContain('data-k2-tip="Hinweis"');
  expect(told).toContain('aria-description="Hinweis"');
  expect(told).not.toContain(" title=");
  const symbol = draw({ icon: "eye", label: "Öffnen: IN-1840", tip: "Öffnen" });
  expect(symbol).toContain('aria-label="Öffnen: IN-1840"');
  expect(symbol).toContain('data-k2-tip="Öffnen"');
  expect(symbol).not.toMatch(/ title=| aria-description=/);
  // a reason on a button that can be pressed changes nothing
  expect(draw({ reason: "Nur eine Admin-Person", children: "Buchen" })).toBe(draw({ children: "Buchen" }));
  const why = draw({ disabled: true, reason: "Nur eine Admin-Person", children: "Buchen" });
  expect(why).not.toMatch(/ disabled[ >]/);
  for (const part of ['aria-disabled="true"', 'aria-description="Nur eine Admin-Person"', 'title="Nur eine Admin-Person"'])
    expect(why).toContain(part);
  // the assistant's deed shows its verb alone, and the server already says whose deed it is, before a reason; a name
  // that already says it is not told twice (English here: the server without a locale speaks English)
  expect(draw({ variant: "ai", children: "Investigate" })).toContain('aria-description="Assistant"');
  expect(draw({ variant: "ai", disabled: true, reason: "Only an admin", children: "Investigate" })).toContain(
    'aria-description="Assistant. Only an admin"',
  );
  expect(draw({ variant: "ai", label: "Ask the assistant", children: "Ask" })).not.toContain("aria-description");
  expect(draw({ variant: "ai", children: "Assistant settings" })).not.toContain("aria-description");
  // a word of its own, also with a short ending ("assistants"), never inside a longer one ("assistantship"); words in
  // an element of their own are not read: the visible words never name the assistant (the ai-button-words check)
  expect(draw({ variant: "ai", children: "Apply for assistantship" })).toContain('aria-description="Assistant"');
  expect(draw({ variant: "ai", label: "Open the assistants' corner", children: "Open" })).not.toContain("aria-description");
  expect(draw({ variant: "ai", children: createComponent(Dynamic, { component: "span", children: "Assistant settings" }) })).toContain(
    'aria-description="Assistant"',
  );
  const { LocaleProvider } = await import("../intl/locale");
  const german = renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return [
          createComponent(Button, { variant: "ai", children: "Untersuchen" }),
          createComponent(Button, { variant: "ai", children: "Assistentenrechte prüfen" }),
          createComponent(Button, { variant: "ai", label: "Fragen beim Assistenten", children: "Fragen" }),
        ];
      },
    }),
  );
  // German too: inside a compound it is described, an inflected word of its own names it already
  expect(german.match(/aria-description="Assistent"/g)).toHaveLength(2);
  // a disabled link with a reason is an anchor without an address that still takes the focus
  const link = draw({ disabled: true, href: "/x", reason: "Nur eine Admin-Person", children: "Öffnen" });
  for (const part of ['role="link"', 'tabindex="0"', 'aria-disabled="true"']) expect(link).toContain(part);
  expect(link).not.toContain("href=");
  // a submit button without a reason stays one; with its reason it is a plain button after an unseen disabled submit
  // button of the same form, which takes Enter in a field (the first submit button) and sends nothing
  expect(draw({ type: "submit", form: "zahlung", children: "Buchen" })).toBe(
    `<button type="submit" form="zahlung" class="k2-btn " data-k2-part="Button" >${words}</button>`,
  );
  const submit = draw({ type: "submit", form: "zahlung", disabled: true, reason: "Nur eine Admin-Person", children: "Buchen" });
  expect(submit).toMatch(
    /^<button type="submit" form="zahlung" disabled hidden aria-hidden="true" tabindex="-1"><\/button><button type="button" form="zahlung" /,
  );
  expect(submit.match(/<button/g)).toHaveLength(2);
  expect(submit).toContain('aria-disabled="true"');
});

// A card's deeds stand in `Tools` on the server's page already, so v2.css draws them small before the page wakes.
test("Tools sends its place and the buttons and menus it holds in the server's markup", async () => {
  const { Button } = await import("./button");
  const { Menu } = await import("./menu");
  const { Tools } = await import("./content");
  const markup = renderToString(() =>
    createComponent(Tools, {
      get children() {
        return [
          createComponent(Button, { icon: "pencil", label: "Karte bearbeiten" }),
          createComponent(Menu, { label: "Weitere Aktionen", items: [{ label: "Kopieren" }] }),
        ];
      },
    }),
  );
  expect(markup).toMatch(/^<span class="k2-tools" data-k2-part="Tools"[^>]*>/);
  expect(markup).toContain('aria-label="Karte bearbeiten"');
  expect(markup).toContain('aria-label="Weitere Aktionen"');
  expect(markup.match(/class="k2-btn/g)?.length).toBe(2);
});

// A server's render binds nothing to the window: a test that lends the server a `window` and takes it back before the
// render's owner is cleaned up failed between tests (#5406, menu columns listened for resize).
test("a menu in columns listens to no window on the server, also where a window exists while it renders", async () => {
  const { Menu } = await import("./menu");
  const listened: string[] = [];
  Reflect.set(globalThis, "window", {
    innerWidth: 1440,
    addEventListener: (type: string) => listened.push(type),
    removeEventListener: () => {},
  });
  try {
    renderToString(() =>
      createComponent(Menu, {
        label: "Weitere Aktionen",
        columns: 3,
        items: [
          { title: "Bestellung", items: [{ label: "Bearbeiten" }] },
          { title: "Versand", items: [{ label: "Etikett" }] },
        ],
      }),
    );
  } finally {
    Reflect.deleteProperty(globalThis, "window");
  }
  expect(listened).toEqual([]);
});

test("a field that takes the focus says so in the server's markup, so the first page already has it there", () => {
  const markup = renderToString(() => createComponent(Input, { autofocus: true, value: "" }));
  expect(markup).toMatch(/<input[^>]* autofocus[ >=]/);
  expect(renderToString(() => createComponent(Input, { value: "" }))).not.toContain("autofocus");
});

test("a section heads itself one level below the page's h1, one below a dialog's title, or at the level it is given", () => {
  const heading = (markup: string) => /<(h[23])\b[^>]*>Termine</.exec(markup)?.[1];
  expect(heading(renderToString(() => createComponent(Section, { title: "Termine" })))).toBe("h2");
  expect(heading(renderToString(() => createComponent(Section, { title: "Termine", level: 3 })))).toBe("h3");
  // a Dialog provides level 3 for what it holds, as its title is the h2
  const inDialog = renderToString(() =>
    createComponent(SectionLevel.Provider, {
      value: 3,
      get children() {
        return createComponent(Section, { title: "Termine" });
      },
    }),
  );
  expect(heading(inDialog)).toBe("h3");
});

// A detail that opens as a sheet on the phone is one on the server's page already (v2.css draws it from these marks),
// so nothing moves when the page wakes; its way back is no part `Back` a shell would take into its bar.
test("a detail with phone sheet sends its marks on the server, and its way back is no part Back", () => {
  const sheet = renderToString(() =>
    createComponent(Pane, {
      detail: true,
      phone: "sheet",
      label: "Details",
      back: { label: "Notiz", href: "/note" },
      get head() {
        return createComponent(Text, { children: "Wareneingang" });
      },
      children: createComponent(Text, { children: "Inhalt" }),
    }),
  );
  expect(sheet).toMatch(/data-phone="sheet"/);
  expect(sheet).toMatch(/data-sheet-head/);
  expect(sheet).not.toContain('data-k2-part="Back"');
  const page = renderToString(() =>
    createComponent(Pane, {
      detail: true,
      label: "Details",
      back: { label: "Notiz", href: "/note" },
      children: createComponent(Text, { children: "Inhalt" }),
    }),
  );
  expect(page).not.toContain("data-phone");
  expect(page).toContain('data-k2-part="Back"');
});

test("inline required marks and string field labels send plain hints and complete label associations", () => {
  const markup = renderToString(() => createComponent(FieldOverflowDemo, {}));
  expect(markup).not.toContain("[object Object]");
  const labels = [...markup.matchAll(/<label class="k2-field-label" id="([^"]+)" for="([^"]+)" title="([^"]+)">([\s\S]*?)<\/label>/g)];
  const marked = labels.filter((label) => label[4]?.includes(" *</span>"));
  expect(marked.length).toBe(2);
  for (const label of marked) {
    expect(label[3]).toBe(longLabel);
    expect(label[4]).toContain(longLabel);
    expect(markup).toMatch(new RegExp(`<input[^>]*id="${label[2]}"`));
  }
  expect(labels.some((label) => label[3] === longLabel && !label[4]?.includes(" *</span>"))).toBe(true);
});

test("clearing an error with an empty string leaves a visible hint that describes the input", () => {
  const markup = renderToString(() =>
    createComponent(Field, {
      label: "Verification code",
      hint: "Enter six digits.",
      error: "",
      get children() {
        return createComponent(Input, {});
      },
    }),
  );
  const hint = markup.match(/<input[^>]* aria-describedby="([^"]+)"/)?.[1];
  expect(hint).toBeTruthy();
  expect(markup).toContain(`class="k2-field-message" id="${hint}"`);
  expect(markup).toContain("Enter six digits.");
  expect(markup).not.toContain('role="alert"');
  expect(markup).not.toContain('aria-invalid="true"');
});

test("inline labels name select triggers and choice groups by their rendered label", () => {
  for (const grouped of [false, true]) {
    for (const explicit of [false, true]) {
      let renders = 0;
      const markup = renderToString(() =>
        createComponent(Field, {
          get label() {
            renders++;
            return createComponent(MarkedLabel, {});
          },
          labelText: explicit ? longLabel : undefined,
          get children() {
            return grouped
              ? createComponent(Choice, { name: "answer", options: ["Yes", "No"] })
              : createComponent(Select, { options: ["Yes", "No"] });
          },
        }),
      );
      expect(renders).toBe(1);
      const label = /<span class="k2-field-label" id="([^"]+)"/.exec(markup)?.[1];
      expect(label).toBeDefined();
      expect(markup).toContain(`aria-labelledby="${label}"`);
      expect(markup).toContain(longLabel);
      expect(markup).toContain(" *</span>");
      expect(markup).not.toContain("[object Object]");
      if (explicit) expect(markup).toContain(`title="${longLabel}"`);
      else expect(markup).not.toContain("title=");
    }
  }
});

test("subtle Input sends one native field with an editable value and a quiet unit", () => {
  const markup = renderToString(() =>
    createComponent(Input, { variant: "subtle", label: "Versand", value: "25,90", align: "end", end: "€" }),
  );
  expect(markup).toContain('data-variant="subtle"');
  expect(markup).toContain("data-unit");
  expect(markup.match(/25,90/g)).toHaveLength(1);
  expect(markup).toContain('value="25,90"');
  expect(renderToString(() => createComponent(Input, { label: "Versand" }))).not.toContain("data-variant");
});
