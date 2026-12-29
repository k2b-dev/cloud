import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
mkdirSync("tmp-shots", { recursive: true });
const server = Bun.serve({ port: 0, fetch: (r) => { const p = new URL(r.url).pathname; return new Response(Bun.file("tmp-mockup" + (p === "/" ? "/index.html" : decodeURIComponent(p)))); } });
const browser = await chromium.launch();
for (const [w, h] of [[1440, 900], [390, 844]] as const) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, ...(w === 390 ? { hasTouch: true, isMobile: true } : {}), locale: "de-DE" });
  const page = await ctx.newPage();
  await page.goto(server.url.href);
  await page.waitForTimeout(1500);
  const step = async (name: string, run: () => Promise<unknown>) => {
    try { await run(); await page.waitForTimeout(500); } catch (e) { console.log(w, name, "failed", String(e).slice(0, 200)); }
    await page.screenshot({ path: `tmp-shots/mock-${w}-${name}.png` });
    console.log(w, name, page.url(), (await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 260));
  };
  await step("0-start", async () => {});
  await step("1-folder", () => page.locator("[data-eintrag]", { hasText: "Projekte" }).first().dblclick({ timeout: 3000 }));
  await step("2-new", () => page.getByRole("button", { name: "Neu", exact: true }).first().click({ timeout: 3000 }));
  await step("3-new-blank", () => page.getByRole("menuitem", { name: "Leere Datei" }).click({ timeout: 3000 }));
  await step("4-esc", async () => { await page.keyboard.press("Escape"); await page.keyboard.press("Escape"); });
  await step("5-new-folder", async () => { await page.getByRole("button", { name: "Neu", exact: true }).first().click({ timeout: 3000 }); await page.getByRole("menuitem", { name: "Neuer Ordner" }).click({ timeout: 3000 }); });
  await step("6-title-menu", async () => { await page.keyboard.press("Escape"); await page.locator("[data-menue]").first().click({ timeout: 3000 }); });
  await ctx.close();
}
await browser.close();
server.stop(true);
