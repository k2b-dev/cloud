import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// A board renders on the server as it renders first in the browser: every tile in its order and size with its head
// and content, and the empty board's room; nothing to arrange unless it is arranged.

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-board-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Board, BoardSizes } = await import("./index");
type Props = Parameters<typeof Board>[0];
const tiles: Props["tiles"] = [
  { id: "today", title: "Heute", source: "Spaces", icon: "calendar", size: "large", href: "/spaces" },
  { id: "weather", title: "Wetter", icon: "cloud", size: "small" },
];
const markup = (props: Partial<Props>) =>
  renderToString(() =>
    createComponent(Board, { label: "Widgets", tiles, children: (tile: { title: string }) => `Inhalt ${tile.title}`, ...props }),
  );

test("the server renders every tile in its order and size, with head, link and content", () => {
  const html = markup({});
  expect(html).toContain('aria-label="Widgets"');
  expect(html.indexOf('data-k2-board-tile="today"')).toBeLessThan(html.indexOf('data-k2-board-tile="weather"'));
  expect(html).toMatch(/data-k2-board-tile="today"[^>]*data-size="large"/);
  expect(html).toContain('href="/spaces"');
  expect(html).toContain("Inhalt Heute");
  expect(html).not.toContain("k2-board-tools");
});

test("a source that only repeats the tile's name is left out, in the head and in its name", () => {
  const html = markup({
    tiles: [
      { id: "weather", title: "Wetter", source: "Wetter", icon: "cloud", size: "medium" },
      { id: "notes", title: "Weather ", source: "weather", icon: "cloud", size: "medium" },
      { id: "today", title: "Heute", source: "Spaces", icon: "calendar", size: "large" },
    ],
  });
  expect(html.match(/k2-board-source/g)).toHaveLength(1);
  expect(html).toContain('aria-label="Wetter"');
  expect(html).toContain('aria-label="Heute, Spaces"');
});

test("the comparison is the same in every runtime: case without a locale, spaces and composed letters", () => {
  const html = markup({
    tiles: [
      // a Turkish runtime would lower "I" to a dotless ı; the board compares without a locale
      { id: "inbox", title: "INBOX", source: "inbox", icon: "mail", size: "medium" },
      { id: "spaces", title: "Mein  Team", source: " Mein Team", icon: "users", size: "medium" },
      // é as one letter and as e with an accent
      { id: "cafe", title: "Caf\u00e9", source: "Cafe\u0301", icon: "coffee", size: "medium" },
      { id: "other", title: "Heute", source: "Spaces", icon: "calendar", size: "medium" },
    ],
  });
  expect(html.match(/k2-board-source/g)).toHaveLength(1);
  expect(html).toContain('aria-label="INBOX"');
  const turkish = Object.getOwnPropertyDescriptor(String.prototype, "toLocaleLowerCase")!;
  try {
    // a runtime whose language lowers case differently decides the same
    Object.defineProperty(String.prototype, "toLocaleLowerCase", {
      ...turkish,
      value(this: string) {
        return turkish.value.call(this, "tr");
      },
    });
    expect(markup({ tiles: [{ id: "inbox", title: "INBOX", source: "inbox", icon: "mail", size: "medium" }] })).not.toContain(
      "k2-board-source",
    );
  } finally {
    Object.defineProperty(String.prototype, "toLocaleLowerCase", turkish);
  }
});

test("arranged on the server: the tools are there from the first paint", () => {
  const html = markup({ arrange: { onOrder: () => {}, onSize: () => {}, onRemove: () => {} } });
  expect(html).toContain("data-arranged");
  expect(html.match(/k2-board-tools/g)?.length).toBe(2);
});

test("without tiles the empty board's room stands in its place", () => {
  const html = markup({ tiles: [], empty: { icon: "layout-dashboard", title: "Dein Start ist noch leer", text: "Leg dir Widgets an." } });
  expect(html).toContain("k2-board-empty");
  expect(html).toContain("Dein Start ist noch leer");
  expect(html).not.toContain("k2-board-grid");
});

test("BoardSizes offers the sizes as a radio group, the chosen one checked", () => {
  const html = renderToString(() =>
    createComponent(BoardSizes, { label: "Größe von Wetter", value: "medium", offered: ["small", "medium"], onChange: () => {} }),
  );
  expect(html).toContain('role="radiogroup"');
  expect(html.match(/role="radio"/g)?.length).toBe(2);
  expect(html).toMatch(/aria-checked="true"[^>]*>M</);
});
