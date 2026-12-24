import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../packages/ui/test/browser";
import { fixture } from "./Pagination.browser-fixture";

let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: fixture });
  browser = await launchBrowser();
}, 30_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

test("an unsaved document asks before Back, Forward or a link closes it, and a declined one keeps the entries around it", async () => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10_000);
  const errors = pageErrors(tab);
  const documents: string[] = [];
  try {
    const address = (search: string) => new URL(`/app/filesv2?base=demo${search}`, server.url).href;
    const editing = address("&file=Besprechung.md&view=edit");
    const [folder, later] = [address(""), address("&sort=modified")];
    await tab.goto(editing);
    const text = tab.locator("textarea");
    await tab.waitForFunction(() => document.querySelector("textarea")?.value === "Besprechung am Montag");
    const length = await tab.evaluate(
      ([folder, editing, later]) => {
        history.replaceState(null, "", folder);
        history.pushState(null, "", editing);
        history.pushState(null, "", later);
        history.back();
        return history.length;
      },
      [folder, editing, later] as const,
    );
    await tab.waitForURL(editing);
    tab.on("request", (request) => {
      if (request.isNavigationRequest() || request.headers()["x-ssr-nav"]) documents.push(request.url());
    });
    await text.fill("Besprechung am Dienstag");
    const question = tab.locator("dialog[open]", { hasText: "Ungespeicherte Änderungen verwerfen?" });
    const kept = async () => {
      await question.waitFor();
      expect(await question.count()).toBe(1);
      await question.getByRole("button", { name: "Abbrechen", exact: true }).click();
      await question.waitFor({ state: "detached" });
      expect(tab.url()).toBe(editing);
      expect(await text.inputValue()).toBe("Besprechung am Dienstag");
      expect(await tab.evaluate(() => history.length)).toBe(length);
    };
    await tab.evaluate(() => history.back());
    await kept();
    await tab.evaluate(() => history.forward());
    await kept();
    // Its own way back changes the workspace in place; the link after it loads the start page.
    await tab.getByRole("button", { name: "Schließen", exact: true }).click();
    await kept();
    await tab.evaluate(() => {
      const link = document.createElement("a");
      link.href = "/app/filesv2";
      document.getElementById("root")!.append(link);
      link.click();
      link.remove();
    });
    await kept();
    expect(documents).toEqual([]);
    await tab.evaluate(() => history.back());
    await question.getByRole("button", { name: "Bestätigen", exact: true }).click();
    await tab.waitForURL(folder);
    await tab.getByText("Angebot.pdf", { exact: true }).first().waitFor();
    expect(await tab.evaluate(() => history.length)).toBe(length);
    await tab.evaluate(() => history.forward());
    await tab.waitForURL(editing);
    await tab.waitForFunction(() => document.querySelector("textarea")?.value === "Besprechung am Montag");
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
