import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { createScreenBrowser, layoutProblems, phone, wide } from "../../../../../test/v2-screen-browser";
import { spaceOpener } from "./space-screen.browser-open";
import { SPACE_NOW, spaceScreenProps } from "./space-screen.fixture";

const screen = createScreenBrowser(resolve(import.meta.dir, "space-screen.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

const shoot = async (tab: Page, name: string) => {
  const folder = process.env.SPACES_SCREENSHOTS;
  if (!folder) return;
  await tab.mouse.move(0, 0);
  await settled(tab);
  const theme = await tab.evaluate(() => document.documentElement.className);
  await tab.screenshot({
    path: resolve(import.meta.dir, "../../../../../../../../..", folder, `${name}-${theme}-${tab.viewportSize()!.width}.png`),
  });
};

for (const view of [wide, phone, { ...phone, width: 360, name: "360" }]) {
  test(`${view.name}: aligned facts and the first reaction preserve the position of the description`, async () => {
    const address = "/app/spaces/Space1?view=list&item=Item06&mail&uninvited";
    const detail = spaceScreenProps(address).state.selectedItemDetail!;
    const { tab, context, errors } = await spaceOpener(screen)(view, address, "usual", {
      api: (url) => {
        if (url.pathname.includes("/reactions/")) {
          detail.item.reactions = [{ emoji: "🍀", count: 1, own: true, people: [] }];
          return { reactions: detail.item.reactions };
        }
        if (url.pathname.endsWith("/detail")) return detail;
      },
    });
    try {
      expect(await tab.locator(".it-rows, .it-sec[aria-label=Invitations]").count()).toBe(0);
      expect(await tab.locator(".it-adds button").allTextContents()).toEqual(["Link", "Cloud resource", "Invite"]);
      const positions = () =>
        tab.locator(".it-dhead").evaluate((head) => {
          const top = head.getBoundingClientRect().top;
          const facts = [...head.querySelectorAll(".it-dfacts > div")].map((node) => {
            const box = node.getBoundingClientRect();
            return [box.x, box.y - top];
          });
          return { facts, description: document.querySelector(".it-desc")!.getBoundingClientRect().top - top };
        });
      const before = await positions();
      for (const [left, right] of [
        [2, 3],
        [4, 5],
      ] as const) {
        const a = before.facts[left]!;
        const b = before.facts[right]!;
        if (view.width === 360) {
          expect(a[0]).toBe(b[0]);
          expect(a[1]!).toBeLessThan(b[1]!);
        } else {
          expect(a[1]).toBe(b[1]);
          expect(a[0]!).toBeLessThan(b[0]!);
        }
      }
      // The name starts where the words of the facts do, and the words of two facts beside each other share one line.
      const words = await tab.locator(".it-dhead").evaluate((head) =>
        ["Team meeting", "In progress", "Add tags", "Reaction"].map((text) => {
          const node = document.createTreeWalker(head, NodeFilter.SHOW_TEXT);
          while (node.nextNode()) {
            if (node.currentNode.textContent?.trim() !== text || node.currentNode.parentElement!.closest("dt")) continue;
            const range = document.createRange();
            range.selectNodeContents(node.currentNode);
            const box = range.getBoundingClientRect();
            return { x: box.x, y: box.y };
          }
          throw new Error(`no words ${text}`);
        }),
      );
      expect(Math.abs(words[0]!.x - words[1]!.x)).toBeLessThanOrEqual(1);
      if (view.width !== 360) expect(Math.abs(words[2]!.y - words[3]!.y)).toBeLessThanOrEqual(0.5);
      await tab.locator(".it-react-add button").click();
      await tab.getByRole("searchbox", { name: "Search emoji" }).fill("four_leaf_clover");
      await tab.getByRole("gridcell").first().click();
      await tab.locator("[data-reaction-key]").first().waitFor();
      await settled(tab);
      expect(await positions()).toEqual(before);
      expect(await tab.locator(".it-reacts").evaluate((root) => root.contains(document.activeElement))).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const [name, params] of [
    ["termin", "Item06&mail&reactions&detailTags"],
    ["termin-leer", "Item06&mail&uninvited"],
    ["aufgabe", "Item05&reactions&description"],
    ["einladung-fehler", "Item06&mail&failedDraft"],
  ] as const) {
    test(`${view.name}: ${name} in light and dark`, async () => {
      const { tab, context, errors } = await screen.open(view, `/app/spaces/Space1?view=list&item=${params}`, {
        pages: ["/app/spaces/Space1"],
        now: SPACE_NOW,
        pageMenu: true,
        locale: "de",
      });
      try {
        await tab.addStyleTag({ url: "/onest.css" });
        await tab.evaluate(() => document.fonts.ready);
        const pane = tab.locator(".it-scope");
        await pane.waitFor();
        expect(await pane.locator(".it-dhead").textContent()).not.toContain("Planning");
        const field = pane.locator(".it-composer .k2-mdfield");
        for (const theme of ["light", "dark"]) {
          await tab.evaluate((mode) => {
            document.documentElement.className = mode;
          }, theme);
          await settled(tab);
          await shoot(tab, name);
          expect(await layoutProblems(tab)).toEqual([]);
          expect(await pane.evaluate((root) => root.scrollWidth <= root.clientWidth)).toBe(true);
          if (name === "termin") {
            expect(await pane.locator(".it-rows .it-rrow").count()).toBe(2);
            // the chips of the tags and of the reactions stand on one line
            if (view.width !== 360) {
              const [tag, reaction] = await Promise.all([
                pane.locator(".it-tags > *").first().boundingBox(),
                pane.locator("[data-reaction-key]").first().boundingBox(),
              ]);
              expect(Math.abs(tag!.y + tag!.height / 2 - (reaction!.y + reaction!.height / 2))).toBeLessThanOrEqual(0.5);
            }
            expect(await pane.locator(".it-rows").textContent()).toContain("Einladung an Kim Example und 3 weitere");
          }
          if (name === "einladung-fehler") {
            expect(await pane.locator(".it-rmeta.it-failed").textContent()).toBe("Fehlgeschlagen: Das Postfach ist voll.");
            expect(await pane.locator(".it-rrow").getByRole("button", { name: "Erneut versuchen" }).count()).toBe(1);
          }
        }
        if (name === "einladung-fehler") {
          await pane.getByRole("button", { name: "Einladungsaktionen" }).click();
          await tab.getByRole("menuitem", { name: "Absage vorbereiten" }).waitFor();
        }
        if (name === "termin-leer") {
          await tab.evaluate(() => {
            document.documentElement.className = "light";
          });
          await field.getByRole("textbox").focus();
          await field.locator(".cm-content").waitFor();
          await shoot(tab, "kommentar-leer");
          const arrow = field.getByRole("button");
          const empty = (await field.boundingBox())!;
          if (view.touch) expect((await arrow.boundingBox())!.width).toBe(44);
          await tab.keyboard.insertText(
            "Wir bringen mit\n- den Tourenplan\n- die Packliste\n- die Lieferzeiten\n- die Raumbelegung\nBis morgen!",
          );
          await settled(tab);
          await shoot(tab, "kommentar-sechs-zeilen");
          const full = (await field.boundingBox())!;
          expect(full.height - empty.height).toBe(4 * 22);
          const area = (await field.locator(".k2-mdfield-edit").boundingBox())!;
          expect(area.x + area.width).toBeLessThanOrEqual((await arrow.boundingBox())!.x);
          expect(area.height).toBe(full.height - 2);
        }
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }
}
