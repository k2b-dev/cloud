import { test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launchBrowser, pageErrors, settled } from "../../../../../packages/ui/test/browser";
import { staticFile } from "../../../scripts/static-files";
import { startMeasurementServer } from "./test-server";

const out = resolve(import.meta.dir, "../../../../../tmp-shots");
const origin = "http://localhost:4300";

test("shots", async () => {
  let server = startMeasurementServer();
  const site = await mkdtemp(join(tmpdir(), "shots-"));
  const build = Bun.spawn([process.execPath, resolve(import.meta.dir, "../../../scripts/build.ts"), "--outdir", site], {
    env: { ...process.env, TOOLS_SPEEDTEST_SERVER: server.origin },
    stdio: ["ignore", "inherit", "inherit"],
  });
  await build.exited;
  const browser = await launchBrowser({ args: ["--disable-features=LocalNetworkAccessChecks"] });
  for (const [name, width, height, scheme] of [
    ["1440", 1440, 900, "light"],
    ["390", 390, 844, "light"],
    ["390tall", 390, 2000, "light"],
    ["1440dark", 1440, 900, "dark"],
    ["1024", 1024, 900, "light"],
  ] as const) {
    const port = server.port;
    server.stop();
    server = startMeasurementServer(port);
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme: scheme,
      reducedMotion: "reduce",
      deviceScaleFactor: 2,
    });
    await context.route(`${origin}/**`, async (route) => {
      const response = await staticFile(site, new Request(route.request().url()));
      await route.fulfill({
        status: response.status,
        contentType: response.headers.get("content-type")!,
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    const page = await context.newPage();
    const errors = pageErrors(page);
    page.on("console", (m) => console.log("console", m.text()));
    await page.goto(`${origin}/de/speedtest/`);
    await settled(page);
    await page.screenshot({ path: join(out, `idle-${name}.png`) });
    if (name !== "1024") {
      await page
        .getByRole("button", { name: /Test starten/ })
        .first()
        .click();
      await page.waitForTimeout(5000);
      await page.screenshot({ path: join(out, `running-${name}.png`) });
      await page
        .getByRole("button", { name: /Erneut testen/ })
        .first()
        .waitFor({ timeout: 30000 });
      await settled(page);
      await page.screenshot({ path: join(out, `done-${name}.png`) });
      console.log(name, await page.locator(".spd").innerText());
    }
    if (name === "1440") {
      for (let i = 0; i < 1; i++) {
        await page
          .getByRole("button", { name: /Erneut testen|Test starten/ })
          .first()
          .click();
        await page.waitForTimeout(600);
        await page
          .getByRole("button", { name: /Stoppen|Erneut testen/ })
          .first()
          .click();
        await page.waitForTimeout(300);
      }
      await page
        .getByRole("button", { name: /Erneut testen|Test starten/ })
        .first()
        .click();
      await page.getByText("Testlimit erreicht").first().waitFor();
      await page.screenshot({ path: join(out, `limit-${name}.png`) });
      console.log("LIMIT", await page.locator(".spd").innerText());
    }
    console.log(name, errors);
    await context.close();
  }
  await browser.close();
  server.stop();
}, 280_000);
