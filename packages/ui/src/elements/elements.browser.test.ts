import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../test/browser";

let browser: Browser;
beforeAll(async () => {
  browser = await launchBrowser();
}, 120000);
afterAll(async () => {
  await browser?.close();
});

const dist = (name: string) => resolve(import.meta.dir, "../../dist", name);
async function exercise(markup: string, check: (page: Page) => Promise<void>) {
  const page = await browser.newPage({ locale: "de-DE", viewport: { width: 390, height: 844 } });
  const errors = pageErrors(page);
  page.setDefaultTimeout(7500);
  try {
    await page.setContent(`<!doctype html><html class="k2-ui dark" lang="de"><body>${markup}</body></html>`);
    await page.addStyleTag({ path: dist("elements.css") });
    await page.addScriptTag({ path: dist("elements.js") });
    await check(page);
    expect(errors).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await page.close();
  }
}

test("plain HTML fields contribute their real values exactly once, including reset, disabled and files", async () => {
  await exercise(
    `<form>
 <k2-select label="Ort" name="place" required><option value="A">Nord</option><option value="B">Süd</option></k2-select>
 <k2-select name="tags" multiple><option selected>rot</option><option selected>blau</option></k2-select>
 <k2-date-input name="day" value="2026-12-15"></k2-date-input>
 <k2-date-time-input name="start" value="2026-12-15T12:45"></k2-date-time-input>
 <k2-combobox name="vendor"><option>Nordlicht</option></k2-combobox>
 <k2-money name="amount"></k2-money>
 <k2-file-drop name="file" accept=".txt"></k2-file-drop>
 <k2-markdown-editor name="note">Start</k2-markdown-editor>
 <fieldset disabled><k2-select name="skip" value="other"></k2-select></fieldset>
 </form>`,
    async (page) => {
      const values = () =>
        page.evaluate(() => Array.from(new FormData(document.forms[0]!), ([k, v]) => [k, typeof v === "string" ? v : v.name]));
      expect(await page.evaluate(() => document.forms[0]!.checkValidity())).toBe(false);
      await page.locator("k2-select[name=place] button").first().click();
      await page.getByText("Nord", { exact: true }).first().click();
      await settled(page);
      for (const tag of ["k2-money", "k2-markdown-editor"]) {
        expect(await page.locator(tag + " .k2-element-field > .k2b-ui").evaluate((scope) => getComputedStyle(scope).backgroundColor)).toBe(
          "rgba(0, 0, 0, 0)",
        );
      }
      await page.locator("k2-money input").fill("12,34");
      await page.locator("k2-combobox input").first().fill("Firma");
      await page
        .locator("k2-file-drop input[type=file]")
        .setInputFiles({ name: "a.txt", mimeType: "text/plain", buffer: Buffer.from("Hi") });
      const editor = page.locator("k2-markdown-editor textarea");
      await editor.fill("Eiche");
      await editor.selectText();
      await page.locator(".k2b-markdown-editor__tool").first().click();
      expect(await values()).toEqual([
        ["place", "A"],
        ["tags", "rot"],
        ["tags", "blau"],
        ["day", "2026-12-15"],
        ["start", "2026-12-15T12:45"],
        ["vendor", "Firma"],
        ["amount", "12.34"],
        ["file", "a.txt"],
        ["note", "**Eiche**"],
      ]);
      expect(
        await page.evaluate(() => {
          const form = document.forms[0]!;
          form.reset();
          return new FormData(form).get("note");
        }),
      ).toBe("Start");
      expect(await editor.inputValue()).toBe("Start");
      const box = page.locator(".k2b-markdown-editor");
      await page.mouse.move(0, 0);
      const background = () => box.evaluate((el) => getComputedStyle(el).backgroundColor);
      await settled(page);
      const idle = await background();
      await box.hover();
      await settled(page);
      await settled(page);
      expect(await background()).toBe(idle);
    },
  );
}, 30000);

test("a date and time element with only one part stops its form and asks for the other", async () => {
  await exercise(
    `<form lang="en"><k2-date-time-input label="Start" name="start" value="2026-12-15T12:45"></k2-date-time-input><button>Send</button></form>`,
    async (page) => {
      await page.evaluate(() => {
        const sent: unknown[] = [];
        Object.assign(window, { sent });
        document.forms[0]!.addEventListener("submit", (event) => {
          event.preventDefault();
          sent.push(new FormData(document.forms[0]!).get("start"));
        });
      });
      const sent = () => page.evaluate(() => (window as unknown as { sent: unknown[] }).sent.splice(0));
      const part = (index: number) => page.locator("k2-date-time-input input[type=text]").nth(index);
      const send = page.getByRole("button", { name: "Send" });
      for (const [empty, words] of [
        [1, "Enter a time too."],
        [0, "Enter a day too."],
      ] as const) {
        const filled = await part(empty).inputValue();
        await part(empty).fill("");
        await send.press("Enter");
        expect(await sent()).toEqual([]);
        expect(
          await part(empty).evaluate((input) => [input === document.activeElement, (input as HTMLInputElement).validationMessage]),
        ).toEqual([true, words]);
        await part(empty).fill(filled);
        await send.press("Enter");
        expect(await sent()).toEqual(["2026-12-15T12:45"]);
      }
      // without a day and a time it is a form without a date
      await part(0).fill("");
      await part(1).fill("");
      await send.press("Enter");
      expect(await sent()).toEqual([""]);
    },
  );
});

test("table search and stable numeric sort preserve row nodes and the original order", async () => {
  await exercise(
    `<k2-table searchable sortable><table><thead><tr><th>Name</th><th data-type="number">Stück</th></tr></thead><tbody>
 <tr><td><button>Öl</button></td><td>12</td></tr><tr><td>B</td><td data-sort="2">zwei</td></tr><tr><td>C</td><td>2</td></tr><tr><td>D</td><td></td></tr>
 </tbody></table></k2-table>`,
    async (page) => {
      const rows = () => page.locator("tbody tr:visible td:first-child").allTextContents();
      const sort = page.locator("th button").last();
      await page.locator("td button").evaluate((el) => el.addEventListener("click", () => el.setAttribute("data-hit", "yes")));
      await sort.click();
      expect(await rows()).toEqual(["B", "C", "Öl", "D"]);
      await sort.click();
      expect(await rows()).toEqual(["Öl", "B", "C", "D"]);
      await sort.click();
      expect(await rows()).toEqual(["Öl", "B", "C", "D"]);
      await page.locator("input").fill("ol");
      expect(await rows()).toEqual(["Öl"]);
      await page.locator("td button").click();
      expect(await page.locator("td button").getAttribute("data-hit")).toBe("yes");
      await page.evaluate(() => {
        const el = document.querySelector("k2-table")!;
        el.remove();
        document.body.append(el);
      });
      expect(await rows()).toHaveLength(4);
      expect(await page.locator("th button").count()).toBe(2);
    },
  );
}, 20000);

test("dialog, menu, tabs, disclosures, chart updates and notifications work with only the standalone script", async () => {
  await exercise(
    `<k2-tabs><section title="Erster">Eins</section><section title="Zweiter">Zwei</section></k2-tabs>
 <k2-disclosure label="Hilfe">Mehr Text</k2-disclosure>
 <k2-chart></k2-chart>
 <k2-menu label="Aktionen"><button onclick="ui.toast('Gespeichert')">Speichern</button></k2-menu>
 <k2-dialog title="Angaben"><p>Details</p></k2-dialog>
 <button onclick="document.querySelector('k2-dialog').showModal()">Öffnen</button>
 <button onclick="ui.prompt('Name').then(v=>this.textContent=v)">Prompt</button>
 <button onclick="ui.confirm('Weiter?',{description:'Wirklich fortfahren?'}).then(v=>this.textContent=String(v))">Frage</button>`,
    async (page) => {
      await page.addScriptTag({ path: dist("elements.js") });
      await page.getByText("Zweiter").click();
      await page.getByText("Zwei", { exact: true }).waitFor();
      await page.locator("k2-disclosure button").click();
      await page.getByText("Mehr Text").waitFor();
      await page.evaluate(() => Object.assign(document.querySelector("k2-chart")!, { data: [{ label: "A", value: 5 }] }));
      await page.locator("k2-chart svg").first().waitFor();
      await page.getByText("Aktionen").click();
      await page.getByText("Speichern").click();
      await page.getByText("Gespeichert").first().waitFor();
      await page.getByText("Öffnen").click();
      await page.getByText("Details").waitFor();
      await page.locator("[role=dialog]").getByText("Schließen", { exact: true }).first().click();
      await page.locator("[role=dialog]").waitFor({ state: "hidden" });
      await page.getByText("Prompt").click();
      await page.locator("[role=dialog] input").fill("Süd");
      await page.keyboard.press("Enter");
      await page.getByText("Süd").waitFor();
      await page.getByText("Frage").click();
      await page.getByText("Wirklich fortfahren?").waitFor();
      await page.getByText("Bestätigen", { exact: true }).click();
      await page.getByText("true").waitFor();
    },
  );
}, 30000);

test("clipboard failure selects the original text and an invalid chart recovers on replacement", async () => {
  await exercise('<k2-copy value="WE-1042">Kopieren</k2-copy><k2-chart data="invalid"></k2-chart>', async (page) => {
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
    await page.locator("k2-copy button").click();
    expect(
      await page
        .locator("k2-copy textarea")
        .evaluate((el) => el instanceof HTMLTextAreaElement && el.value.slice(el.selectionStart, el.selectionEnd)),
    ).toBe("WE-1042");
    await page.locator("k2-chart [role=alert]").waitFor();
    for (const kind of ["line", "donut"]) {
      await page.locator("k2-chart").evaluate((el, type) => {
        el.setAttribute("kind", type);
        el.setAttribute(
          "data",
          JSON.stringify([
            { label: "Mo", value: 2 },
            { label: "Di", value: 3 },
          ]),
        );
      }, kind);
      await page.locator(`k2-chart [data-chart-kind="${kind}"] svg`).first().waitFor();
    }
  });
}, 20000);
