import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Locator } from "playwright";
import { browserName, hoverInPlace, launchBrowser, settled } from "../test/browser";

const kit = resolve(import.meta.dir, "../skills/k2b-ui/mockup");
const assets = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    return new Response(Bun.file(resolve(import.meta.dir, "../dist", new URL(request.url).pathname.slice(1))), {
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  },
});
afterAll(() => assets.stop(true));
// The starter loads the sheets beside it in the package; the copies in a temporary folder load them from here.
const starter = readFileSync(join(kit, "starter.html"), "utf8").replaceAll("../../../dist/", assets.url.href);
const root = mkdtempSync(join(tmpdir(), "k2-shoot-"));

const shoot = async (name: string, addition = "", states = "default", widths = "390,1440") => {
  const file = join(root, `${name}.html`);
  writeFileSync(file, starter.replace("</body>", `${addition}</body>`));
  const child = Bun.spawn(
    [
      "node",
      join(kit, "shoot.mjs"),
      file,
      join(root, name),
      "--widths",
      widths,
      "--dark",
      "--states",
      states,
      "--browser",
      browserName,
      ...(process.env.TEST_BROWSER_ENDPOINT ? ["--endpoint", process.env.TEST_BROWSER_ENDPOINT] : []),
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [code, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect([name, code, output]).toEqual([name, 0, output]);
  return output;
};

test("shoot rejects an unsupported browser with its usage", async () => {
  const child = Bun.spawn(["node", join(kit, "shoot.mjs"), join(kit, "starter.html"), root, "--browser", "firefox"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(code).toBe(2);
  expect(output).toContain("usage: node shoot.mjs");
  expect(output).toContain("--browser chromium|webkit");
});

const longWord = "Wartungsprotokollnummernverzeichnisübersichtsdokumentationsablage";

test("the starter matches Button colours in the record head, on the phone and in an active filter", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(starter);
    await page.evaluate(() => {
      const button = document.createElement("button");
      button.id = "reference";
      button.className = "k2-btn";
      button.textContent = "Reference";
      button.style.cssText = "position:fixed;top:50%;left:10px;z-index:10";
      document.body.append(button);
    });
    const reference = page.locator("#reference");
    const paint = async (button: Locator) => {
      await settled(page);
      return button.evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.color, style.backgroundColor, style.borderTopColor];
      });
    };
    for (const [width, selector, variant] of [
      [1440, ".ohead .btn.primary", "primary"],
      [390, ".fab.list-only", "primary"],
      [390, "#clear", "secondary"],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      const action = page.locator(selector);
      if (selector === "#clear") await page.locator("#funnel").click();
      await reference.evaluate((button, variant) => {
        button.dataset.variant = variant;
      }, variant);
      await action.waitFor();
      for (const theme of ["light", "dark"]) {
        await page.evaluate((theme) => {
          document.body.dataset.theme = theme;
        }, theme);
        await page.mouse.move(0, 0);
        const resting = await paint(reference);
        expect(await paint(action)).toEqual(resting);
        await hoverInPlace(reference);
        const hovered = await paint(reference);
        expect(hovered).not.toEqual(resting);
        await hoverInPlace(action);
        expect(await paint(action)).toEqual(hovered);
      }
    }
  } finally {
    await browser.close();
  }
}, 30_000);

test("the starter wraps a word wider than its line inside titles and table names", async () => {
  const browser = await launchBrowser();
  try {
    for (const [hash, title, name] of [
      ["", '.row [data-v2="Row.Title"]', undefined],
      ["#detail", undefined, ".positions .part"],
    ] as const) {
      const selector = title ?? name;
      const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
      await page.route("http://mockup.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path.startsWith("/dist/")
          ? route.fulfill({ path: resolve(import.meta.dir, "../dist", path.slice(6)) })
          : route.fulfill({
              contentType: "text/html",
              body: starter
                .replaceAll(assets.url.href, "/dist/")
                .replaceAll("Warehouse 3 heating fails at night", longWord)
                .replaceAll(">Seal<", `>${longWord}<`),
            });
      });
      await page.goto(`http://mockup.test/${hash}`);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await settled(page);
      const found = await page.locator(selector).evaluateAll((elements, word) => {
        const element = elements.find((element) => element.textContent?.includes(word) && element.checkVisibility());
        if (!element) return undefined;
        const range = document.createRange();
        range.selectNodeContents(element);
        const box = (element.closest("td") ?? element).getBoundingClientRect();
        const lines = new Set([...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)));
        return {
          over: Math.max(...[...range.getClientRects()].map((rect) => rect.right)) - box.right,
          lines: lines.size,
          whole: element.textContent,
        };
      }, longWord);
      expect(found, selector).toBeDefined();
      expect(found!.over, selector).toBeLessThanOrEqual(0.5);
      expect(found!.lines, selector).toBeGreaterThan(1);
      // never cut: the whole word stands there
      expect(found!.whole, selector).toContain(longWord);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}, 120_000);

test("shoot warns on a row title that breaks inside a word, not on its number of lines", async () => {
  const title = (text: string, css: string) =>
    `<div data-v2="Row"><span data-v2="Row.Title" style="display:block;width:90px;font:var(--k2-t-row);${css}">${text}</span></div>`;
  // no line limit: a long title wraps on and is never cut
  expect(await shoot("title-tall", title("Ein langer Titel mit vielen ganzen Worten", ""))).not.toContain("row title:");
  // both words fit on a line of their own
  expect(await shoot("title-word", title("Eine Wartung", "width:60px;word-break:break-all"))).toContain("row title: breaks inside a word");
  // one word wider than the whole line may wrap inside: the starter's own row, its CSS and its fitting
  expect(
    await shoot(
      "title-wide-word",
      `<div class="row" data-v2="Row" style="width:200px"><span class="l"><span data-v2="Row.Title"><a class="t" href="/a">${longWord}</a></span></span></div>`,
    ),
  ).not.toContain("row title:");
  expect(await shoot("title-whole", title("Kurzer Titel", ""))).not.toContain("row title:");
}, 120_000);

test("shoot asks for air around a group head without a ground of its own, and for none around one on its ground", async () => {
  // the starter's own list: its heads stand on the group ground over the clear line
  expect(await shoot("heads-on-ground")).not.toContain("rhythm:");
  const bare = await shoot("heads-without-ground", "<style>.ghead { background: none !important; }</style>");
  expect(bare).toMatch(/rhythm: .*(gap|air|text)/);
}, 120_000);

test("shoot warns when a record name is clipped", async () => {
  const name =
    '<h1 data-v2="RecordHead.Name" style="font:var(--k2-t-lead);width:90px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Ein vollständiger Name</h1>';
  expect(await shoot("name-cut", name)).toContain("record name: clipped");
  expect(
    await shoot(
      "name-whole",
      name.replace("width:90px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis", "width:180px;overflow-wrap:normal"),
    ),
  ).not.toContain("record name:");
}, 120_000);

test("shoot warns when a multi-line row stacks amount and action", async () => {
  const row = `<div data-v2="Row"><span data-v2="Row.Title">Titel</span><p>Meta</p><div style="display:flex;align-items:center;gap:12px">
    <span data-v2="Row.Amount">42,00 €</span><button data-v2="Row.Action">Ansehen</button></div></div>`;
  expect(await shoot("row-columns", row)).not.toContain("row columns:");
  expect(
    await shoot("row-stacked", row.replace("display:flex;align-items:center", "display:flex;flex-direction:column;align-items:start")),
  ).toContain("row columns: amount and action must stay beside each other");
}, 120_000);

test("shoot warns when drawer navigation loses its head create action", async () => {
  const frame =
    '<div data-v2="Workspace"><nav data-v2="Nav drawer" hidden></nav><header data-v2="Bar head"><button data-v2="Nav.Primary">Neu</button></header></div>';
  expect(await shoot("drawer-create", frame, "default", "1024")).not.toContain("drawer create:");
  expect(await shoot("drawer-no-create", frame.replace('data-v2="Nav.Primary"', "hidden"), "default", "1024")).toContain(
    "drawer create: no visible create action in the head row",
  );
}, 120_000);

test("shoot warns when a standalone phone has no menu or navigation sheet", async () => {
  const frame =
    '<div data-v2="Workspace standalone"><header data-v2="Bar head"><button data-v2="Nav.Toggle">Menü</button></header><dialog data-v2="Sheet navigation"></dialog></div>';
  expect(await shoot("phone-nav", frame)).not.toContain("standalone navigation:");
  expect(await shoot("phone-no-nav", frame.replace('data-v2="Nav.Toggle"', "hidden"))).toContain(
    "standalone navigation: missing visible head menu or navigation sheet",
  );
  expect(await shoot("phone-no-sheet", frame.replace('data-v2="Sheet navigation"', ""))).toContain(
    "standalone navigation: missing visible head menu or navigation sheet",
  );
}, 120_000);

test("shoot measures aligned and shifted text baselines in flex rows", async () => {
  const row = `<div data-v2="Row" style="position:fixed;top:100px;display:flex;align-items:baseline;gap:12px;font:var(--k2-t-row)">
    <span>Vorgang</span><span style="font:var(--k2-t-meta)">09:42</span>
    <span style="position:relative;display:inline-flex;align-items:center;padding-inline-start:14px"><i style="position:absolute;left:0;top:50%;transform:translateY(-50%);width:7px;height:7px"></i>Status</span></div>`;
  expect(await shoot("baseline-aligned", row)).not.toContain("text baselines differ");
  const shifted = row.replace('style="font:var(--k2-t-meta)"', 'style="font:var(--k2-t-meta);position:relative;top:1px"');
  expect(await shoot("baseline-shifted", shifted)).toContain("text baselines differ");
}, 120_000);

test("shoot compares a row across its marked parts", async () => {
  const row = (amount: string, meta = "") =>
    `<div data-v2="Row" style="position:fixed;top:100px;display:flex;align-items:baseline;gap:12px;font:var(--k2-t-row)">
      <span data-v2="Row.Title">Vorgang</span><span data-v2="Row.Amount" style="${amount}">12,00 €</span>${meta}</div>`;
  expect(await shoot("parts-aligned", row(""))).not.toContain("row type:");
  expect(await shoot("parts-shifted", row("position:relative;top:2px"))).toContain("text baselines differ");
  expect(
    await shoot("parts-styles", row("font-weight:600", '<span data-v2="Row.Action" style="font:var(--k2-t-meta)">Beleg</span>')),
  ).toContain("3 type styles");
}, 120_000);

// A row as `Table` draws it (chip-amount-tokens.browser.test.ts holds the real one to the same three looks).
test("shoot takes the three type styles of a table row, and no other three", async () => {
  type Looks = { name?: string; line?: string; amount?: string };
  const cells = ({ name = "500", line = "400", amount = "400" }: Looks) => [
    `<span style="display:block;font-weight:${name}">Oak shelf</span><span style="display:block;font:var(--k2-t-meta);font-weight:${line}">Northwind Studio</span>`,
    `<span style="font-weight:${amount}">240.00</span>`,
  ];
  const place = "position:fixed;top:100px;left:0;background:var(--k2-surface);font:var(--k2-t-row)";
  const columns = (looks: Looks, mark = "") => {
    const [first, last] = cells(looks);
    return `<table data-v2="Table" style="${place}"><tbody><tr ${mark}><td style="vertical-align:baseline">${first}</td><td style="vertical-align:baseline">${last}</td></tr></tbody></table>`;
  };
  const compact = (holder: string) => {
    const [first, last] = cells({});
    return `<div data-v2="${holder}" style="${place}"><div data-v2="Row" style="display:flex;align-items:baseline;gap:12px"><div data-v2="Row.Title">${first}</div>${last}</div></div>`;
  };
  const look = (name: string, row: string) => shoot(name, row, "default", "1440");
  const right = await Promise.all([
    look("table-looks", columns({})),
    look("table-looks-marked", columns({}, 'data-v2="Row"')),
    look("table-looks-phone", compact("Table")),
  ]);
  const wrong = await Promise.all([
    look("table-strong-amount", columns({ amount: "600" })),
    look("table-heavy-line", columns({ line: "500" })),
    look("table-strong-name", columns({ name: "600" })),
    look("list-three-looks", compact("List")),
  ]);
  for (const output of right) expect(output).not.toContain("row type:");
  for (const output of wrong) expect(output).toContain("3 type styles");
  expect(wrong[0]).toContain("keep the three of a table");
  expect(wrong.at(-1)).toContain("keep two");
}, 120_000);

test("the starter's table sets the name of a row like Table", async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(starter);
    await settled(page);
    const found = await page.locator(".positions tbody tr").evaluateAll((rows) =>
      rows.map((row) =>
        [...row.querySelectorAll("td")].slice(0, 3).map((cell) => {
          const style = getComputedStyle(cell.querySelector(".part, .num, a")!);
          return `${style.fontSize}/${style.fontWeight}`;
        }),
      ),
    );
    expect(found).toEqual(Array(2).fill(["13px/500", "13px/400", "13px/400"]));
  } finally {
    await browser.close();
  }
}, 30_000);

test("shoot allows the marked create and menu labels in a loading pane, not other content", async () => {
  const pane = (content: string) => `<div data-v2="Pane" style="position:fixed;top:0;left:0"><div class="tools">${content}</div></div>`;
  const chrome = '<button data-v2="Nav.Toggle"><span>Menü</span></button><button data-v2="Nav.Primary"><span>Neue Anfrage</span></button>';
  expect(await shoot("loading-chrome", pane(chrome), "loading")).not.toContain("real content in loading pane");
  expect(await shoot("loading-content", pane(`${chrome}<span>Offene Anfragen</span>`), "loading")).toContain(
    "real content in loading pane",
  );
}, 120_000);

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
    await shoot(
      "starter",
      "",
      "default,empty,loading,failed,worst,detail,empty-detail,loading-detail,failed-detail,worst-detail",
      "390,1024,1440",
    ),
  ).toBe("");
}, 120_000);

test("the standalone starter menu opens and returns focus without moving its panes", async () => {
  const browser = await launchBrowser();
  try {
    for (const width of [390, 1024]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.route("http://mockup.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return path.startsWith("/dist/")
          ? route.fulfill({ path: resolve(import.meta.dir, "../dist", path.slice(6)) })
          : route.fulfill({ contentType: "text/html", body: starter.replaceAll(assets.url.href, "/dist/") });
      });
      await page.goto("http://mockup.test/#worst");
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await settled(page);
      const toggle = page.locator(width === 390 ? '.phonebar [data-v2="Nav.Toggle"]' : '.tools [data-v2="Nav.Toggle"]');
      const pane = await page.locator(".list").boundingBox();
      if (width === 1024) await page.locator('[data-v2="Nav.Primary"]').waitFor({ state: "visible" });
      await toggle.click();
      await settled(page);
      await page.locator("#nav-sheet").waitFor({ state: "visible" });
      expect(await page.locator("#nav-sheet .nav a").count()).toBe(7);
      expect(await page.locator(".list").boundingBox()).toEqual(pane);
      expect(await page.locator(".fab:visible").count()).toBe(0);
      await page.keyboard.press("Escape");
      await settled(page);
      await page.locator("#nav-sheet").waitFor({ state: "hidden" });
      expect(await toggle.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(await page.locator(".list").boundingBox()).toEqual(pane);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}, 120_000);

test("shoot warns on a FAB covering the composer", async () => {
  const output = await shoot(
    "fab-composer",
    '<div data-v2="Thread.Composer" style="position:fixed;inset:auto 0 0;height:80px">Antwort an Nora Weber</div><button data-v2="Button primary floats" style="position:fixed;right:20px;bottom:20px">Neuer Chat</button>',
  );
  expect(output).toContain("floating action: overlaps");
  expect(output).toContain("composer");
}, 120_000);

test("shoot warns on links inside a linked row", async () => {
  const output = await shoot(
    "nested-links",
    `<div style="position:fixed;inset:100px 20px auto;background:var(--k2-surface)">
      <a href="/record"><span data-v2="Row"><span role="link" tabindex="0">Kontakt</span></span></a>
      <div data-v2="Row href=/record"><a href="/record" class="k2-row-open">Vorgang</a><a href="/person">Person</a></div>
      <div data-v2="Row"><a data-v2="Row.Link" href="/record">Vorgang</a><button data-v2="Button href=/person">Person</button></div>
      <div data-v2="Row"><a class="whole" href="/record">Vorgang</a><a href="/contract">Vertrag</a></div>
      <div data-v2="Row" data-href="/record"><a href="/person">Person</a></div>
      <style>.whole::after{content:"";position:absolute;inset:0}</style>
    </div>`,
  );
  expect(output.match(/links: link inside a linked row/g)).toHaveLength(20);
  const clear = await shoot(
    "single-row-link",
    `<div data-v2="Row"><a class="k2-row-open" href="/record">Vorgang</a><button>Bearbeiten</button></div>
     <div data-v2="Row"><a href="/person">Person</a><a href="/contract">Vertrag</a></div>
     <div data-v2="Row" hidden><a class="k2-row-open" href="/record">Vorgang</a><a href="/person">Person</a></div>`,
  );
  expect(clear).not.toContain("links:");
}, 120_000);

test("shoot warns on overview chevrons to an existing same-page target", async () => {
  const output = await shoot(
    "same-page-figures",
    `<div data-v2="Figures"><a href="#rows">6 <span aria-hidden="true">›</span></a></div>
     <a data-v2="Figure.Link" href="#open-title">Offen ›</a>
     <a href="#missing">Andere Seite ›</a><a href="/records#rows">Archiv ›</a>`,
  );
  expect(output.match(/links: overview chevron points to a same-page target/g)).toHaveLength(8);
  expect(await shoot("same-page-reference", '<a href="#rows">Anfragen</a><a href="/records">6 ›</a>')).not.toContain("links:");
}, 120_000);

test("shoot allows amount chips in table rows only with an approved direction language", async () => {
  const plain = await shoot("table-amount", '<table><tr><td><span data-v2="Chip amount=out">−42,00 €</span></td></tr></table>');
  expect(plain.match(/amount chip in a table row/g)).toHaveLength(4);
  const approved = await shoot(
    "table-amount-approved",
    `<table><tr><td><span data-v2="Chip amount=out direction-language">−42,00 €</span></td></tr></table>
     <table data-v2="Table direction-language"><tr><td><span data-v2="Chip amount=in">42,00 €</span></td></tr></table>
     <div data-v2="Table direction-language"><div data-v2="Row"><span data-v2="Chip amount=out">−42,00 €</span></div></div>`,
  );
  expect(approved).not.toContain("amount chip in a table row");
  expect(plain).toContain("direction-language");
}, 120_000);

for (const [name, change, finding] of [
  ["fewer-rows", 'document.querySelector(".row").remove()', "row count"],
  ["row-height", 'document.querySelector(".row").style.minHeight = "80px"', "row 1 height"],
  ["missing-lead", 'document.querySelector(".row .mk").remove()', "lead count"],
  ["column-width", 'document.querySelector(".positions th:nth-child(2)").style.width = "64px"', "column 2"],
  ["late-band", 'document.querySelector(".sec").remove()', "band count"],
]) {
  test(`shoot warns on later-load geometry: ${name}`, async () => {
    const output = await shoot(
      `later-${name}`,
      `<script>if (document.body.dataset.state.includes("loading")) { ${change} }</script>`,
      "default,loading,detail,loading-detail",
    );
    expect(output).toContain(`later-load geometry: ${finding}`);
  }, 120_000);
}

// Keep probes outside the starter's Pane marks: its font-ready fitting blanks every Pane during a replacement load.
const moreScene = (
  change = "",
) => `<section data-v2="List" data-v2-anchor="more-result" style="position:fixed;inset:100px 20px auto;background:var(--k2-surface)">
  <div data-v2="Row" data-v2-row-key="one" style="height:40px">Erster Eintrag</div>
  <div data-v2="Row" data-v2-row-key="two" style="height:40px">Zweiter Eintrag</div>
</section><script>
  const result = document.querySelector('[data-v2-anchor="more-result"]');
  if (document.body.dataset.state.includes("loading")) {
    result.dataset.v2Load = "more";
    result.insertAdjacentHTML("beforeend", '<div data-v2="Row" data-v2-placeholder aria-hidden="true" style="height:40px;background:var(--k2-n100)"></div>');
    ${change}
  }
</script>`;

test("shoot allows appended placeholders without blanking or moving retained rows", async () => {
  for (const states of ["default,loading-more", "loading-more,default"]) expect(await shoot("more-stable", moreScene(), states)).toBe("");
}, 120_000);

for (const [name, change, finding] of [
  ["shifted", 'result.firstElementChild.style.transform = "translateY(3px)"', "row one y"],
  ["resized", 'result.firstElementChild.style.height = "44px"', "row one height"],
  ["replaced", 'result.querySelector("[data-v2-row-key]").remove()', "retained row keys"],
  ["hidden", 'result.querySelector("[data-v2-row-key]").style.visibility = "hidden"', "retained row keys"],
  ["prepended", 'result.prepend(result.querySelector("[data-v2-placeholder]"))', "placeholders must follow retained rows"],
  [
    "overlaid",
    'result.querySelector("[data-v2-placeholder]").style.cssText += ";position:absolute;top:0;width:100%"',
    "placeholder overlaps retained rows",
  ],
]) {
  test(`shoot warns on load-more geometry: ${name}`, async () => {
    expect(await shoot(`more-${name}`, moreScene(change), "default,loading-more")).toContain(`load-more geometry: ${finding}`);
  }, 120_000);
}

// a row box drawn with the part's own classes, as a mockup copies it from the rendered recipe
const rowBoxScene = (style: string, box = "") => `<style>${style}</style>
  <div class="k2-rowbox" data-v2="RowBox" style="position:fixed;inset:100px 20px auto"><div class="k2-rowbox-in">
    <div class="k2-rowbox-grid" style="grid-template-columns:minmax(0,1fr) 80px 80px">
      <div class="k2-rowbox-row"><div class="k2-rowbox-box" ${box}><div class="k2-rowbox-c">Regal</div><div class="k2-rowbox-c" data-align="end" data-state="missing">2</div><div class="k2-rowbox-c" data-align="end" data-state="error">14,50</div></div></div>
      <div class="k2-rowbox-row"><div class="k2-rowbox-box"><div class="k2-rowbox-c" data-state="ai">Bank</div><div class="k2-rowbox-c" data-align="end">1</div><div class="k2-rowbox-c" data-align="end">260,00</div></div></div>
    </div>
  </div></div>`;

test("shoot accepts the row box and warns where a state, a line or a corner is wrong", async () => {
  expect(await shoot("rowbox", rowBoxScene(""))).not.toContain("row box:");
  expect(await shoot("rowbox-state", rowBoxScene("", 'data-state="error"'))).toContain("row box: a state on the box or row");
  expect(await shoot("rowbox-line", rowBoxScene(".k2-rowbox-row { border-bottom: 1px solid red; }"))).toContain(
    "row box: a line between rows",
  );
  expect(await shoot("rowbox-corner", rowBoxScene(".k2-rowbox-box > .k2-rowbox-c { border-radius: 0 !important; }"))).toContain(
    "row box: a corner cell without the box's inner radius of 7 px",
  );
}, 120_000);

test("shoot keeps an empty result empty during a later load", async () => {
  const empty = `<section data-v2="List" data-v2-load="later" data-v2-result="empty" style="position:fixed;inset:100px 20px auto">
    <p data-v2="Empty">Keine Einträge.</p>PLACEHOLDERS</section>`;
  expect(await shoot("empty-reload", empty.replace("PLACEHOLDERS", ""), "loading-empty")).toBe("");
  const guessed = await shoot(
    "empty-guessed",
    empty.replace("PLACEHOLDERS", '<div data-v2="Row" data-v2-placeholder style="height:40px;background:var(--k2-n100)"></div>'),
    "loading-empty",
  );
  expect(guessed).toContain("empty reload: row placeholders in an empty result");
}, 120_000);
