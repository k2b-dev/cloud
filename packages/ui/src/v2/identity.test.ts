import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

// What the server sends for things with a face: the whole first view comes from the server, pictures included as
// plain `img` over the symbol, so the page shows the same before and after it comes alive.
const root = mkdtempSync(resolve(tmpdir(), "k2-v2-identity-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { Avatar, Mark, RecordMark, Spark } = await import("./marks");
const { Cells, Tiles } = await import("./layout");
const { Digest } = await import("./components");
const { Row } = await import("./content");

const html = <P extends object>(component: (props: P) => JSX.Element, props: P) => renderToString(() => createComponent(component, props));

test("a mark is decoration beside its name, names itself with a label, and sends its picture over its symbol", () => {
  const plain = html(Mark, { icon: "table", color: "#008f4c" });
  expect(plain).toContain('aria-hidden="true"');
  expect(plain).toContain("--k2-c:#008f4c");
  expect(plain).toContain("ti-table");
  expect(plain).not.toContain("<img");

  const picture = html(Mark, { icon: "photo", image: "/thumbs/eiche.jpg", kind: "JPG", label: "Foto" });
  // the mark itself carries the name (its symbol under the picture stays decoration)
  expect(picture).toMatch(/^<span class="k2-mk"[^>]*aria-label="Foto"/);
  expect(picture.slice(0, picture.indexOf(">"))).not.toContain("aria-hidden");
  // the symbol stays under the picture, so a picture that fails leaves it; the picture adds no name
  expect(picture).toContain("ti-photo");
  expect(picture).toContain('loading="lazy"');
  expect(html(RecordMark, { icon: "photo", image: "/thumbs/cover.jpg" })).not.toContain('loading="lazy"');
  expect(picture).toMatch(/<img [^>]*src="\/thumbs\/eiche.jpg" alt(="")? /);
  expect(picture).toContain('data-image=""');
  expect(picture).toMatch(/class="k2-mk-kind" data-k2-glyph(="")?>JPG</);
});

test("the server reserves a mark's video frame without its URL and sends only the image when both are given", () => {
  const clip = { icon: "player-play", video: "/clips/tour.webm", kind: "2:14", label: "Rundgang" };
  const frame = html(Mark, clip);
  expect(frame).toContain('aria-label="Rundgang"');
  expect(frame).toContain("ti-player-play");
  expect(frame).toContain(">2:14<");
  expect(frame).toContain("<video");
  expect(frame).not.toContain(clip.video);
  const row = html(Row, { lines: ["Rundgang"], mark: { icon: clip.icon, video: clip.video }, href: "/tour" });
  expect(row).toMatch(/class="k2-mk"[^>]*data-preview[^>]*aria-hidden="true"/);
  expect(row).not.toContain(clip.video);
  const poster = html(Mark, { ...clip, image: "/tour.jpg" });
  expect(poster).toContain('src="/tour.jpg"');
  expect(poster).not.toContain("<video");
  expect(poster).not.toContain(clip.video);
});

test("a stack shows three people and '+n', named once with every name", () => {
  const people = ["Felix Thal", "Jonas Kern", "Mira Solberg", "Tom Oswald", "Sami Yilmaz"].map((name) => ({ name }));
  const stack = html(Avatar.Stack, { people });
  expect(stack).toContain('aria-label="Felix Thal, Jonas Kern, Mira Solberg, Tom Oswald, Sami Yilmaz"');
  expect(stack.match(/class="k2-av"/g)?.length).toBe(3);
  // a count for each number of faces a narrow place may leave: the stylesheet shows the one that matches
  expect(stack.match(/data-visible="(\d)" aria-hidden="true">(\+\d+)</g)).toEqual([
    'data-visible="1" aria-hidden="true">+4<',
    'data-visible="2" aria-hidden="true">+3<',
    'data-visible="3" aria-hidden="true">+2<',
  ]);
  expect(stack).toContain('data-k="3"');
  // with every face shown no count belongs to the full stack
  expect(html(Avatar.Stack, { people, max: 5 })).not.toContain('data-visible="5"');
  expect(html(Avatar.Stack, { people, label: "Werkstatt-Team" })).toContain('aria-label="Werkstatt-Team"');
});

test("a spark scales its bars to the highest value and keeps a sliver for a zero", () => {
  const spark = html(Spark, { values: [0, 5, 10], label: "Änderungen" });
  expect(spark).toContain('role="img"');
  expect(spark).toContain('aria-label="Änderungen"');
  expect(spark.match(/--k2-v:(\d+)%/g)).toEqual(["--k2-v:8%", "--k2-v:50%", "--k2-v:100%"]);
  // nothing at all: every bar a sliver, never a division by zero
  expect(html(Spark, { values: [0, 0], label: "Nichts" }).match(/--k2-v:(\d+)%/g)).toEqual(["--k2-v:8%", "--k2-v:8%"]);

  // the history of a thing in the colour of its owner: soft bars and an ink last bar, a colour that is none is dropped
  const owned = html(Spark, { values: [1, 2], label: "Verbindungen", color: "#4338ca" });
  expect(owned).toContain("--k2-c:#4338ca");
  expect(owned).toContain("--k2-c-soft:");
  expect(owned).toContain("--k2-c-ink:");
  expect(html(Spark, { values: [1], label: "x", color: "url(x)" })).not.toContain("url(x)");
  expect(html(Spark, { values: [1], label: "Ohne" })).not.toContain("--k2-c");
});

test("sparks that share a max give the same value the same height, and a value above it stands at the top", () => {
  const bars = (values: number[], max?: number) => html(Spark, { values, label: "Änderungen", max }).match(/--k2-v:(\d+)%/g);
  expect(bars([10, 20], 40)).toEqual(["--k2-v:25%", "--k2-v:50%"]);
  expect(bars([20, 5], 40)).toEqual(["--k2-v:50%", "--k2-v:13%"]);
  expect(bars([30, 80], 40)).toEqual(["--k2-v:75%", "--k2-v:100%"]);
  // a max of nothing is a spark with nothing to show: slivers, never a division by zero
  expect(bars([3, 4], 0)).toEqual(["--k2-v:8%", "--k2-v:8%"]);
});

test("a card sends its mark, figures, people, history and the card that makes a new thing", () => {
  const cards = html(Tiles, {
    variant: "card",
    label: "Bases",
    items: [
      {
        icon: "tool",
        color: "#c2410c",
        title: "Werkstatt",
        meta: "Aufträge und Termine",
        href: "/bases/werkstatt",
        stats: [
          { icon: "table", label: "6 Tabellen" },
          { label: "8 knapp", status: "warn" },
        ],
        people: [{ name: "Felix Thal" }],
        foot: "Felix · vor 2 Min",
        trend: { values: [1, 2, 3], label: "7 Tage" },
      },
    ],
    create: { title: "Neue Base", href: "/bases/neu", choices: [{ label: "CRM", href: "/bases/neu?vorlage=crm" }] },
  });
  expect(cards).toContain('data-variant="card"');
  expect(cards).toContain('href="/bases/werkstatt"');
  expect(cards).toContain('data-status="warn"');
  expect(cards).toContain("Felix · vor 2 Min");
  expect(cards).toContain('aria-label="7 Tage"');
  expect(cards).toContain("data-create");
  expect(cards).toContain('href="/bases/neu?vorlage=crm"');
  // without the variant, the plain tiles stay as they were: no figures, no people, no card that makes a new thing
  const plain = html(Tiles, { items: [{ icon: "file", title: "Plan.pdf", stats: [{ label: "x" }] }], create: { title: "Neu" } });
  expect(plain).not.toContain("k2-tile-stats");
  expect(plain).not.toContain("data-create");
});

test("a row leads with the thing's mark; a person or a box in a selection takes its place", () => {
  expect(html(Row, { lines: ["Aufträge", "128 Einträge"], mark: { icon: "table", color: "#008f4c" } })).toContain("data-mark");
  const person = html(Row, { lines: ["Jana"], mark: { icon: "table" }, avatar: { name: "Jana Berger" } });
  expect(person).not.toContain("k2-mk");
  expect(person).not.toContain("data-mark");
});

test("an activity sends the person, the sentence as the link of the thing, and when and where", () => {
  const activity = html(Digest, {
    label: "Aktivität",
    activity: [
      { person: { name: "Felix Thal" }, text: "Felix Thal hat Aufträge geändert", place: "Werkstatt", time: "09:42", href: "/t/auftraege" },
      { person: { name: "Webformular", initials: "W" }, text: "Neuer Eintrag", time: "09:38" },
    ],
  });
  expect(activity).toContain('aria-label="Felix Thal"');
  expect(activity).toContain('href="/t/auftraege"');
  expect(activity.replace(/<[^>]+>/g, "")).toContain("09:42 · Werkstatt");
  expect(activity.match(/data-activity/g)?.length).toBe(2);
});

test("the server describes timeline actions with the actor and time and keeps a plain activity's prefix", () => {
  const entry = { icon: "code", actor: null, text: "Created the report", time: "09:52", at: "2026-03-02T09:52:00Z", href: "/report" };
  const timeline = html(Digest, { activity: [entry, { text: "Uploaded", time: "09:12", detail: () => "Report" }], timeline: true });
  expect(timeline.match(/aria-describedby=/g)).toHaveLength(2);
  expect(timeline.match(/data-connected=/g)).toHaveLength(1);
  expect(timeline.match(/Automatic/g)).toHaveLength(1);
  expect(timeline.indexOf("Automatic")).toBeGreaterThan(timeline.indexOf("Created the report"));
  expect(timeline).toContain('datetime="2026-03-02T09:52:00Z"');
  expect(timeline).toContain('aria-expanded="false"');
  const plain = html(Digest, { activity: [entry] });
  expect(plain).toContain("Automatic");
  expect(plain.indexOf("Automatic")).toBeLessThan(plain.indexOf("Created the report"));
  expect(plain).not.toContain("data-timeline");
});

test("initials come from the first and the last word of a name, skip suffixes, and never split a character", async () => {
  const { initialsOf } = await import("./types");
  const of = (name: string) => initialsOf({ name });
  expect(of("Charles Augustus Montgomery III")).toBe("CM");
  expect(of("Ölaf Ärger Jr.")).toBe("ÖÄ");
  expect(of("José María García")).toBe("JG");
  expect(of("Mira")).toBe("M");
  // Jun and Sen are surnames; only "jun." and "sen." with their dot are suffixes
  expect(of("Li Jun")).toBe("LJ");
  expect(of("Amartya Sen")).toBe("AS");
  expect(of("Karl Weber sen.")).toBe("KW");
  // words without a letter give none, so two signs always fit the circle; a name of signs alone shows its first one,
  // whole, never half of it
  expect(of("🦊 Fuchs Bau")).toBe("FB");
  expect(of("👩‍🔧 Jana Berger")).toBe("JB");
  expect(of("🎉🎉🎉 Festkomitee Sommerfest – Planung 🎉🎉🎉")).toBe("FP");
  expect(of("„Mira“ Solberg")).toBe("MS");
  expect(of("👩‍🔧 🦊")).toBe("👩‍🔧");
  expect(of("Éva Ångström")).toBe("ÉÅ");
  expect(of("Éva Nagy")).toBe("ÉN");
  expect(initialsOf({ name: "Felix Thal", initials: "FX" })).toBe("FX");
});

test("a key number with its history that is loading: the bar on the value, the history keeps its place", () => {
  const trend = { values: [3, 5, 8], label: "Änderungen: von 3 auf 8 gestiegen" };
  const loading = html(Cells.Cell, { icon: "table", label: "Änderungen", value: "8", trend, loading: true });
  expect(loading).toContain('aria-busy="true"');
  expect(loading).toContain("k2-spark");
  // the value lies under the bar, not beside it
  expect(loading).not.toMatch(/<span class="k2-cell-value">8</);
  const shown = html(Cells.Cell, { icon: "table", label: "Änderungen", value: "8", trend });
  expect(shown).not.toContain("aria-busy");
  expect(shown).toContain("k2-spark");
});
