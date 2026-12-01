import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const kit = resolve(import.meta.dir, "../skills/k2b-ui/mockup");
const starter = readFileSync(join(kit, "starter.html"), "utf8").replaceAll(
  "https://cdn.jsdelivr.net/npm/@k2b/ui@0.66.0/dist/",
  `${pathToFileURL(resolve(import.meta.dir, "../dist")).href}/`,
);
const root = mkdtempSync(join(tmpdir(), "k2-shoot-"));

const shoot = async (name: string, addition = "", states = "default") => {
  const file = join(root, `${name}.html`);
  writeFileSync(file, starter.replace("</body>", `${addition}</body>`));
  const child = Bun.spawn(["node", join(kit, "shoot.mjs"), file, join(root, name), "--widths", "390,1440", "--dark", "--states", states], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect([name, code, output]).toEqual([name, 0, output]);
  return output;
};

test("shoot warns on a thread at its oldest entry", async () => {
  // Red fixtures extend the starter only here: the shipped starter has no thread or sheet.
  const thread = `<div data-v2="Thread" style="position:fixed;inset:100px 20px auto;height:100px;overflow:auto;background:var(--k2-surface)">
    <div style="height:500px"><p>Älteste Nachricht</p></div><p data-v2="Thread.Entry">Neueste Nachricht</p></div>`;
  const top = await shoot("thread-top", thread);
  expect(top).toContain("thread: opens away from the newest entry");
  const bottom = await shoot("thread-bottom", `${thread}<script>document.querySelector('[data-v2="Thread"]').scrollTop=1000;</script>`);
  expect(bottom).not.toContain("thread:");
  // One chronological content child: reversing the scroll frame must not reverse messages in the DOM.
  const reversed = `<div data-v2="Thread.Scroll" style="position:fixed;inset:100px 20px auto;height:100px;overflow:auto;display:flex;flex-direction:column-reverse;background:var(--k2-surface)">
    <div style="flex:none"><div style="height:500px"><p>Älteste Nachricht</p></div><p data-v2="Thread.Entry">Neueste Nachricht</p></div></div>`;
  expect(await shoot("thread-reverse", reversed)).not.toContain("thread:");
  expect(
    await shoot("thread-reverse-top", `${reversed}<script>document.querySelector('[data-v2="Thread.Scroll"]').scrollTop=-1000;</script>`),
  ).toContain("thread: opens away from the newest entry");
}, 120_000);

test("shoot warns on a FAB covering an open surface", async () => {
  for (const surface of ['<aside data-v2="Sheet">', '<aside data-v2="Dialog">', "<dialog open>"]) {
    const cover = await shoot(
      "fab-cover",
      `${surface}<p>Offene Aufgabe</p>${surface.startsWith("<dialog") ? "</dialog>" : "</aside>"}
      <button data-v2="Button primary floats" class="probe-fab">Erstellen</button>
      <style>[data-v2="Sheet"],[data-v2="Dialog"],dialog[open]{position:fixed;inset:auto 0 0;margin:0;width:100%;height:160px;background:var(--k2-surface)}
      .probe-fab{position:fixed;right:20px;bottom:20px;width:100px;height:40px}</style>`,
    );
    expect(cover).toContain("floating action: overlaps an open sheet or dialog");
  }
  const clear = await shoot(
    "fab-clear",
    '<aside data-v2="Sheet" style="position:fixed;inset:0 auto auto 0;width:100px;height:100px">Offen</aside><button data-v2="Button primary floats" style="position:fixed;right:20px;bottom:20px">Erstellen</button>',
  );
  expect(clear).not.toContain("floating action:");
  const hidden = await shoot(
    "fab-hidden",
    '<aside data-v2="Sheet" hidden>Geschlossen</aside><dialog>Geschlossen</dialog><button data-v2="Button" class="fab">Erstellen</button>',
  );
  expect(hidden).not.toContain("floating action:");
}, 120_000);

test("the starter stays silent at both widths, in every state and theme", async () => {
  expect(
    await shoot("starter", "", "default,empty,loading,failed,worst,detail,empty-detail,loading-detail,failed-detail,worst-detail"),
  ).toBe("");
}, 120_000);

test("shoot warns on a FAB covering the composer", async () => {
  const output = await shoot(
    "fab-composer",
    '<div data-v2="Thread.Composer" style="position:fixed;inset:auto 0 0;height:80px">Antwort an Nora Weber</div><button data-v2="Button primary floats" style="position:fixed;right:20px;bottom:20px">Neuer Chat</button>',
  );
  expect(output).toContain("floating action: overlaps");
  expect(output).toContain("composer");
}, 120_000);
