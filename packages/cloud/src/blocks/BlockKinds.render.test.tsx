import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { Block } from "./schema";

const root = mkdtempSync(resolve(tmpdir(), "k2b-cloud-block-kinds-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { BlockTree } = await import("./BlockTree");
const { LocaleProvider } = await import("@k2b/ui");

/** The server's first picture of one block in a conversation's result. */
const draw = (block: Block, locale = "de") =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(BlockTree, { blocks: [block], host: "result", locale, timeZone: "Europe/Berlin" });
      },
    }),
  );
const count = (html: string, pattern: RegExp) => html.match(pattern)?.length ?? 0;

test("each v2 kind stands in a v2 scope of its own, so its parts read v2's tokens on any Cloud page", () => {
  const html = draw({ kind: "Status", items: [{ tone: "ok", text: "14 Dienste antworten" }] });
  expect(html).toMatch(/class="k2-ui cloud-blocks__v2"/);
  expect(html).toContain('data-k2-part="Chip"');
  expect(html).toContain("14 Dienste antworten");
});

test("a timeline draws the day bar with its spans in their colours and the line at now", () => {
  const html = draw({
    kind: "Timeline",
    label: "Heute: 2 Termine",
    from: 7,
    to: 20,
    now: 10.5,
    spans: [
      { start: 8.5, end: 9.5, label: "Teamrunde", color: "#2563eb" },
      { start: 21, end: 22, label: "Nach dem Tag" },
    ],
  });
  expect(html).toContain('data-k2-part="DayBar"');
  expect(html).toContain('aria-label="Heute: 2 Termine"');
  expect(html).toContain('data-k2-tip="Teamrunde"');
  expect(html).toContain("#2563eb");
  // a span outside the hours is not drawn
  expect(html).not.toContain("Nach dem Tag");
});

test("a list with times reads as an agenda: time, stroke in its colour, past and people", () => {
  const html = draw({
    kind: "List",
    items: [
      { id: "e1", t: "Teamrunde", at: "08:30", c: "#2563eb", s: "past", p: ["Jonas Keller", "Mira Sander"], h: "/open/spaces.item/~e1" },
      { id: "e2", t: "Elternabend", at: "18:30" },
    ],
    row: { id: ["id"], title: ["t"], time: ["at"], color: ["c"], state: ["s"], people: ["p"], href: ["h"] },
  });
  expect(count(html, /class="cb-ev"/g)).toBe(2);
  expect(html).toContain('data-state="past"');
  expect(html).toContain("--cloud-blocks-color:#2563eb");
  expect(html).toContain(">08:30<");
  expect(html).toMatch(/<a class="nm" href="\/open\/spaces.item\/~e1"[^>]*>Teamrunde<\/a>/);
  expect(html).toContain('data-k2-part="Avatar.Stack"');
});

test("a list whose rows all carry units draws filled places, amber where one is open, and says it in words", () => {
  const html = draw({
    kind: "List",
    items: [{ id: "late", n: "Spätdienst", h: "15–23", u: { filled: 3, total: 4 } }],
    row: { id: ["id"], title: ["n"], meta: ["h"], units: ["u"] },
  });
  expect(count(html, /<i data-open=""/g)).toBe(1);
  expect(count(html, /<i(?: [^>]*)?><\/i>/g)).toBeGreaterThanOrEqual(4);
  expect(html).toContain('aria-label="3 von 4 besetzt"');
  expect(html).toMatch(/data-short=""[^>]*>3<!--!\$-->\/<!--!\$-->4|data-short=""[^>]*>3\/4/);
});

test("any other list draws v2 rows: a face, a mark, a quiet note and one framed deed", () => {
  const html = draw({
    kind: "List",
    items: [
      { id: "r1", n: "Lena Brandt", m: "möchte ein Konto", person: "Lena Brandt", go: "/app/accounts/requests/1" },
      { id: "r2", n: "Werkstatt", m: "Gruppe", i: "ti ti-users-group", go: "/app/accounts/requests/3" },
    ],
    row: { id: ["id"], title: ["n"], meta: ["m"], person: ["person"], icon: ["i"], action: { label: "Prüfen", href: ["go"] } },
  });
  expect(count(html, /data-k2-part="Row"/g)).toBe(2);
  expect(html).toContain("möchte ein Konto");
  expect(count(html, />Prüfen</g)).toBe(2);
});

test("every text field a list accepts is on screen", () => {
  const agenda = draw({
    kind: "List",
    items: [
      { id: "a", t: "Teamrunde", s: "Raum 2", at: "08:30" },
      { id: "b", t: "Ganztägig", s: "Werk 2" },
    ],
    row: { id: ["id"], title: ["t"], subtitle: ["s"], time: ["at"] },
  });
  for (const word of ["Teamrunde", "Raum 2", "08:30", "Ganztägig", "Werk 2"]) expect(agenda).toContain(`>${word}<`);
  const rows = draw({
    kind: "List",
    items: [{ id: "a", t: "Angebot", s: "Zeile zwei", m: "gestern", p: "Ada Lenz", h: "/app/spaces/a" }],
    row: {
      id: ["id"],
      title: ["t"],
      subtitle: ["s"],
      meta: ["m"],
      person: ["p"],
      action: { label: "Prüfen", href: ["h"] },
    },
  });
  for (const word of ["Angebot", "Zeile zwei", "Ada Lenz · gestern", "Prüfen"]) expect(rows).toContain(word);
});

test("an empty list says so in the reader's language unless the app words it", () => {
  const empty = { kind: "List", items: [], row: { id: ["id"], title: ["t"] } } as Block;
  expect(draw(empty)).toContain("Nichts zu zeigen.");
  expect(draw(empty, "en")).toContain("Nothing to show.");
  expect(draw({ ...empty, empty: "Heute keine Termine" } as Block)).toContain("Heute keine Termine");
});

test("a figure draws its value with its sign, its line, its range on the scale and its foot", () => {
  const html = draw({
    kind: "Figure",
    value: "8,4°",
    icon: "ti ti-cloud",
    text: "bewölkt",
    range: { min: -5, max: 25, low: 2.9, high: 9.1, label: "heute 2,9° bis 9,1°" },
    foot: "Ulm",
  });
  expect(html).toContain('class="ti ti-cloud"');
  expect(html).toContain("8,4°");
  expect(html).toContain('aria-label="heute 2,9° bis 9,1°"');
  // 2.9 on -5..25 is 26.33 % from the start, 9.1 is 47 %, which leaves 53 % to the end
  expect(html).toMatch(/left:\s*26\.33/);
  expect(html).toMatch(/right:\s*53%/);
  expect(html).toContain("Ulm");
});

test("ticks draw one slot per state with their sentence and a quiet foot", () => {
  const html = draw({ kind: "Ticks", label: "letzte 3 Stunden: 1 langsam", slots: ["ok", "warn", "bad"], foot: "letzte 3 Stunden" });
  expect(html).toContain('data-k2-part="Ticks"');
  expect(html).toContain('aria-label="letzte 3 Stunden: 1 langsam"');
  expect(count(html, /data-s="(ok|warn|bad)"/g)).toBe(3);
  expect(html).toContain("letzte 3 Stunden<");
});

test("links draw a line of places, each with its tinted sign", () => {
  const html = draw({
    kind: "Links",
    label: "Orte",
    items: [
      { label: "Wochenplan", href: "/app/notebooks/plan", icon: "ti ti-notebook", color: "#7c3aed" },
      { label: "Status", href: "/app/spaces/status" },
    ],
  });
  expect(html).toMatch(/<nav class="cb-port cb-short" aria-label="Orte"/);
  expect(html).toContain("--cloud-blocks-color:#7c3aed");
  expect(html).toContain('class="ti ti-link"');
  expect(count(html, /<a href=/g)).toBe(2);
});
