import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../test/ssr-test-plugin";

const root = mkdtempSync(resolve(tmpdir(), "k2b-ui-avatar-stack-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { AvatarFaces, AvatarStack } = await import("./AvatarStack");

const people = [
  { id: "me", name: "Anna Becker", self: true, detail: "writing" },
  { id: "jana", name: "Jana Berger", src: "/jana.png", detail: "writing · Intake" },
  { id: "bot", name: "Stock bot", shape: "square" as const, icon: "ti ti-robot", badge: "Agent" },
  { id: "paul", name: "Paul Wagner", trailing: "2 tabs" },
  { id: "mira", name: "Mira Schulz" },
  { id: "tom", name: "Tom Krüger" },
];

describe("AvatarStack", () => {
  test("shows three faces without the viewer, then +n, as one labelled button", async () => {
    const html = renderToString(() => createComponent(AvatarStack, { people, title: "Here now", label: "Here now: 5 people" }));
    // The server disposes the render after it returns; nothing in that cleanup may reach for browser globals.
    await Bun.sleep(0);
    const faces = html.slice(html.indexOf("k2b-avatar-stack__faces"), html.indexOf("k2b-avatar-stack__more"));
    expect(faces).toContain('src="/jana.png"');
    expect(faces).toContain('data-shape="square"');
    expect(faces).toContain("PW");
    expect(faces).not.toContain("AB");
    expect(faces).not.toContain("MS");
    expect(html).toContain('aria-hidden="true" title="2 more">+2</span>');
    expect(html).toContain('aria-label="Here now: 5 people"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-expanded="false"');
  });

  test("lists everyone in the popover with a count, and the viewer last", () => {
    const html = renderToString(() =>
      createComponent(AvatarStack, { people, title: "Here now", label: "Here now", hint: "Click a person to jump to them." }),
    );
    expect(html).toMatch(/popover="auto" tabindex="-1" role="dialog" aria-labelledby="[^"]+-title" class="k2b-avatar-stack__popover"/);
    const list = html.slice(html.indexOf("k2b-avatar-stack__popover"));
    expect(list).toMatch(/<h3 id="[^"]+">Here now<\/h3><span class="k2b-count-chip">6<\/span>/);
    expect(list.indexOf("Tom Krüger")).toBeLessThan(list.indexOf("Anna Becker"));
    expect(list).toContain('data-self="true"');
    expect(list).toContain("Agent");
    expect(list).toContain("2 tabs");
    expect(list).toContain("Click a person to jump to them.");
  });

  test("renders selectable people as buttons on the server, and disposes without browser code", async () => {
    const html = renderToString(() =>
      createComponent(AvatarStack, {
        people: [{ id: "jana", name: "Jana Berger", detail: "writing · Intake", onSelect: () => {} }],
        title: "Here now",
        label: "Here now",
      }),
    );
    expect(html).toMatch(/<button type="button" class="k2b-avatar-stack__row"/);
    // The server disposes the render after it returns; a row's focus cleanup must not run there.
    await Bun.sleep(0);
  });

  test("draws the faces without a button for a row that is already interactive, counting everyone in +n", () => {
    const html = renderToString(() =>
      createComponent(AvatarFaces, {
        people: [{ name: "Sabine Jahn", tone: "neutral" }, { name: "Lea Brandt" }, { name: "Tom Keller" }, { name: "Anna Roth" }],
        total: 17,
      }),
    );
    expect(html).not.toContain("<button");
    expect(html).toContain('class="k2b-avatar-stack__faces" aria-hidden="true"');
    expect(html.match(/class="k2b-avatar "/g)?.length).toBe(3);
    expect(html).toContain('title="14 more">+14</span>');
    // The external sender stays gray; team members keep their tint.
    const faces = html.split('class="k2b-avatar "').slice(1);
    expect(faces[0]).not.toContain("data-tint");
    expect(faces[1]).toContain("data-tint");
  });

  test("shows no +n when every person has a face", () => {
    const html = renderToString(() => createComponent(AvatarFaces, { people: [{ name: "Petra Albers" }, { name: "Jonas Weber" }] }));
    expect(html).not.toContain("k2b-avatar-stack__more");
  });
});
