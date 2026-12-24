import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";
import type { IllustrationName } from "../internal/illustration";

// The contract of the spot illustrations: one fixed 4:3 grid drawn at 1:1, no
// colour of their own (every shape names a role, the stylesheet mixes the role from the app's colour in each theme),
// one accent colour per motif, and hidden from assistive technology. The browser test measures the same in
// light and dark (illustration.browser.test.ts).

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-illustration-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { Empty, Failed, Illustration } = await import("./index");
const { default: Placeholder } = await import("../surfaces/Placeholder");

const names: IllustrationName[] = [
  "welcome",
  "folder",
  "done",
  "inbox",
  "calendar",
  "search",
  "filter",
  "preview",
  "upload",
  "missing",
  "error",
  "lock",
  "offline",
];
const roles = ["back", "tint", "front", "paper", "edge", "text", "dot", "accent", "spark", "surface", "gap"];
const css = readFileSync(resolve(import.meta.dir, "v2.css"), "utf8");
const markup = (name: IllustrationName) => renderToString(() => createComponent(Illustration, { name }));

describe("every motif", () => {
  for (const name of names)
    test(`${name}: a 160 × 120 grid at 1:1, hidden, only roles, accent ink`, () => {
      const svg = markup(name);
      const open = svg.match(/^<svg[^>]*>/)?.[0] ?? "";
      expect(open).toContain('viewBox="0 0 160 120"');
      expect(open).toContain('width="160"');
      expect(open).toContain('height="120"');
      expect(open).toContain('aria-hidden="true"');
      expect(open).toContain(`data-name="${name}"`);
      // stretching is never asked for: the browser's default keeps the grid's proportions
      expect(svg).not.toContain("preserveAspectRatio");
      // no colour of its own: no paint attribute, no inline style, no colour value anywhere in the drawing
      expect(svg).not.toMatch(/\s(fill|stroke|style|color|opacity)=/);
      expect(svg).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i);
      // every shape names exactly one role, and the motif uses the same accent ink throughout
      const shapes = [...svg.matchAll(/<(path|rect|circle)\s[^>]*>/g)].map((shape) => shape[0]);
      expect(shapes.length).toBeGreaterThan(2);
      for (const shape of shapes) expect(shape).toMatch(new RegExp(`class="k2-ill-(${roles.join("|")})"`));
      expect(shapes.some((shape) => /k2-ill-(accent|spark)"/.test(shape))).toBe(true);
    });
  test("the names are the whole set: a motif that is not drawn is a type error, not an empty picture", () => {
    // @ts-expect-error not a motif of the set
    expect(() => markup("rocket")).toThrow();
  });
});

describe("the stylesheet", () => {
  const rule = (selector: string) => css.match(new RegExp(`${selector.replace(/[.[\]"]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";
  test("draws it at 160 × 120 and never lets a flex or grid place stretch or shrink it", () => {
    const own = rule(".k2-ui .k2-ill");
    expect(own).toContain("width: 160px;");
    expect(own).toContain("height: 120px;");
    expect(own).toContain("flex: none;");
    expect(own).not.toMatch(/aspect-ratio|object-fit|max-width|min-width/);
  });
  test("each role paints only with tokens, and the roles mix from the app's colour", () => {
    for (const role of roles) {
      const paint = rule(`.k2-ui .k2-ill-${role}`);
      expect(paint).toMatch(/(fill|stroke): var\(--k2-/);
      expect(paint).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
    }
    const own = rule(".k2-ui .k2-ill");
    expect(own).toContain("--k2-ill-hue: var(--k2-app, var(--k2-blue));");
    for (const token of ["tint", "back", "line"])
      expect(own).toMatch(new RegExp(`--k2-ill-${token}: color-mix\\(in srgb, var\\(--k2-ill-hue\\) \\d+%, var\\(--k2-[a-z-]+\\)\\);`));
    // the one strong element is the app's ink as text, its lightness held for 3:1 in each theme (measured in the browser)
    expect(own).toContain("--k2-ill-ink: var(--k2-text);");
    expect(css).toContain("--k2-ill-ink: oklch(from var(--k2-app-text) min(l, 0.55) c h);");
    expect(css).toContain("--k2-ill-ink: oklch(from var(--k2-app-text) max(l, 0.72) c h);");
    expect(rule(".k2-ui .k2-ill-accent")).toContain("stroke: var(--k2-ill-ink);");
    expect(rule(".k2-ui .k2-ill-spark")).toContain("fill: var(--k2-ill-ink);");
  });
  test("dark mixes its own shares through the three ways in, and a light island stays light", () => {
    const dark =
      css.match(
        /\.dark \.k2-ui:not\(\[data-theme="light"\], \[data-theme="light"\] \.k2-ui\) \.k2-ill,\s*\.k2-ui\.dark \.k2-ill,\s*\.k2-ui\[data-theme="dark"\] \.k2-ill \{([^}]*)\}/,
      )?.[1] ?? "";
    for (const token of ["tint", "back", "line"]) expect(dark).toContain(`--k2-ill-${token}: color-mix(`);
  });
});

describe("Empty and Failed with an illustration", () => {
  test("the picture stands first, a title above the sentence", () => {
    const empty = renderToString(() =>
      createComponent(Empty, {
        illustration: createComponent(Illustration, { name: "folder" }),
        title: "Dieser Ordner ist leer",
        text: "Zieh Dateien hierher oder lade sie hoch.",
        action: { label: "Hochladen", icon: "upload", href: "#hochladen" },
      }),
    );
    expect(empty).toMatch(/^<div class="k2-state" data-k2-part="Empty">\s*<svg class="k2-ill"/);
    expect(empty).not.toContain("data-auto");
    expect(empty.indexOf("k2-state-title")).toBeLessThan(empty.indexOf("k2-state-text"));
    expect(empty.match(/k2-ill"/g)).toHaveLength(1);
    // the title is a heading, of level 2 unless the place says otherwise
    expect(empty).toMatch(/<h2 [^>]*class="k2-state-title ?"[^>]*>Dieser Ordner ist leer<\/h2>/);

    const failed = renderToString(() =>
      createComponent(Failed, {
        illustration: createComponent(Illustration, { name: "error" }),
        title: "Konnte nicht geladen werden",
        titleLevel: 3,
        text: "Die Verbindung ist unterbrochen.",
        onRetry: () => {},
      }),
    );
    expect(failed).toMatch(/<h3 [^>]*class="k2-state-title ?"[^>]*>Konnte nicht geladen werden<\/h3>/);
    expect(failed).toMatch(/^<div class="k2-state" data-k2-part="Failed" role="alert">\s*<svg class="k2-ill"/);
    expect(failed).toContain('role="alert"');
    expect(failed).not.toContain("data-auto");
    expect(failed).toContain('data-name="error"');
  });
  test("without one they choose a motif themselves, and no icon or circle is drawn", () => {
    const motif = (html: string) => html.match(/<svg class="k2-ill" data-k2-part="Illustration" data-name="([a-z]+)" data-auto=""/)?.[1];
    // the first entry of a place, whatever the place is about
    const plain = renderToString(() => createComponent(Empty, { text: "Noch nichts." }));
    expect(motif(plain)).toBe("welcome");
    expect(plain).not.toContain("k2-state-title");
    expect(plain).not.toContain("ti-");
    expect(motif(renderToString(() => createComponent(Empty, { tone: "bad", text: "Nicht geöffnet." })))).toBe("error");
    const failed = renderToString(() => createComponent(Failed, { text: "Nicht geladen.", onRetry: () => {} }));
    expect(motif(failed)).toBe("error");
    expect(failed).not.toContain("ti-");
    // beside content that stays: one line, no motif
    const quiet = renderToString(() => createComponent(Failed, { quiet: true, text: "Nicht gespeichert.", onRetry: () => {} }));
    expect(quiet).toContain('data-quiet=""');
    expect(quiet).not.toContain("k2-ill");
  });
  test("a Placeholder of an older call names an icon: it only chooses the motif that fits", () => {
    for (const [icon, name] of [
      ["search-off", "search"],
      ["filter-off", "filter"],
      ["chart-line", "filter"],
      ["lock", "lock"],
      ["checks", "done"],
      ["calendar-off", "calendar"],
      // a clock is no lock, a shield guards nothing away, and a box to tick is nothing done
      ["clock-off", "calendar"],
      ["shield", "welcome"],
      ["checkbox", "welcome"],
      ["mail", "inbox"],
      ["cloud-off", "offline"],
      ["cloud-upload", "upload"],
      ["file-off", "missing"],
      ["folder", "folder"],
      ["click", "preview"],
      ["alert-triangle", "error"],
      ["package", "welcome"],
    ]) {
      const html = renderToString(() => createComponent(Placeholder, { icon: `ti ti-${icon}`, description: "Noch nichts." }));
      expect(html, icon).toContain(`data-name="${name}"`);
      expect(html).not.toContain("ti-");
    }
  });
});

test("a translated sentence can place a real link in the middle and keeps untrusted words inert", () => {
  const html = renderToString(() =>
    createComponent(Empty, {
      illustration: createComponent(Illustration, { name: "filter" }),
      text: "In „{action}“ kannst du {action} und <alles> sehen.",
      inlineAction: { label: "die Filter löschen", href: "/items" },
    }),
  );
  expect(html).toMatch(/In „\{action\}“ kannst du .*<a [^>]*href="\/items"[^>]*>die Filter löschen<\/a>.* und &lt;alles/);
});

test("an inline action that is saving remains focusable and announces its busy state", () => {
  const html = renderToString(() =>
    createComponent(Empty, {
      illustration: createComponent(Illustration, { name: "welcome" }),
      text: "You can {action} here.",
      inlineAction: { label: "create a mailbox", onClick: () => {}, busy: true },
    }),
  );
  expect(html).toMatch(/<button [^>]*aria-busy="true"[^>]*aria-disabled="true"[^>]*>create a mailbox<\/button>/);
  expect(html).not.toMatch(/<button [^>]* disabled/);
});
