import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Locator, Page } from "playwright";
import { z } from "zod";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { stubRailSnapshot } from "../../../../../tests/fixtures/rail-snapshot";
import { buildIslands } from "../../../../ssr/src/build";
import { browserName, launchBrowser, launchHookMs, pageErrors } from "../../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";

// The example in a real browser with its real pages, routes and database, on a wide screen and on a phone: a manager
// gives two programs a key each, replaces one and deletes the board; an editor sees nothing of it. With a folder in
// CLOUD_SERVICE_ACCOUNT_SHOTS each run is also a video with pictures.
if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("notice_boards_flow");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");
const example = resolve(import.meta.dir, "..");
const cloud = resolve(example, "../..");
registerSsrTestPlugin({ dev: true, rootDir: example, componentRoots: [] });
const runtime = await import("../../../src/_internal/runtime-watcher");
const { mountExample, person, programOf, share, useExampleApp } = await import("./cloud");
const { getAvatar } = await import("../../../src/services/accounts/avatar");
const { app } = await import("../src/config");
const { router } = await import("../src/routes");
type Person = Awaited<ReturnType<typeof person>>;

setDefaultTimeout(120_000);
const film = process.env.CLOUD_SERVICE_ACCOUNT_SHOTS;
const logo = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="9" fill="#0f766e"/></svg>';
const type = (path: string) => (path.endsWith(".css") ? "text/css" : path.endsWith(".js") ? "text/javascript" : "font/woff2");

suiteFor(
  "database",
  "valkey",
  "nats",
)("the notice boards example in a browser", () => {
  useExampleApp();
  const { fetch: answer, send } = mountExample(router);
  const islands = mkdtempSync(join(tmpdir(), "notice-boards-islands-"));
  const files = new Map<string, string | Blob>();
  const stubs = [
    stubRailSnapshot(),
    spyOn(runtime, "ensureRuntimeWatcher").mockResolvedValue(undefined),
    spyOn(runtime, "getCurrentRuntime").mockReturnValue({ apps: [app.meta] }),
  ];
  let browser: Browser;
  let server: ReturnType<typeof Bun.serve>;

  beforeAll(async () => {
    const iconsUrl = import.meta.resolve("@k2b/ui/icons/tabler.css");
    const icons = await Bun.file(fileURLToPath(iconsUrl)).text();
    const font = icons.match(/url\((\.\/[^)"']+\.woff2(?:[?#][^)"']*)?)\)/)?.[1];
    if (!font) throw new Error("The icon font is missing");
    const [styles, started] = await Promise.all([
      Bun.build({ entrypoints: [resolve(cloud, "src/styles/global.css")], plugins: [tailwind] }),
      launchBrowser(),
      buildIslands({
        pattern: "**/*.{island,client}.tsx",
        cwd: example,
        componentRoots: [resolve(example, "src"), resolve(cloud, "src")],
        outdir: islands,
        dev: false,
        verbose: false,
      }),
    ]);
    browser = started;
    if (!styles.success) throw new AggregateError(styles.logs, "The styles did not build");
    files.set("/test/global.css", await styles.outputs[0]!.text());
    files.set("/test/icons.css", icons.replace(font, "/test/icons.woff2"));
    files.set("/test/icons.woff2", Bun.file(fileURLToPath(new URL(font, iconsUrl))));
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const { pathname } = new URL(request.url);
        const file = files.get(pathname);
        if (file) return new Response(file, { headers: { "content-type": type(pathname) } });
        if (pathname.includes("/_ssr/")) return new Response(Bun.file(join(islands, pathname.split("/").at(-1) ?? "")));
        if (pathname === "/branding/logo") return new Response(logo, { headers: { "content-type": "image/svg+xml" } });
        const face = /^\/api\/accounts\/users\/([^/]+)\/avatar$/.exec(pathname)?.[1];
        // The application Accounts serves the pictures in a real Cloud, from this same function.
        const picture = face ? await getAvatar({ id: face }) : null;
        if (picture) return new Response(new Uint8Array(picture.bytes), { headers: { "content-type": picture.contentType } });
        const response = await answer(request);
        if (!response.headers.get("content-type")?.includes("text/html")) return response;
        // The page as the app renders it, with the files of this test in place of those of a build.
        const html = (await response.text())
          .replace(/<script type="module"(?![^>]*data-ssr-assets)[^>]*>[\s\S]*?<\/script>/g, "")
          .replace(/<link\b[^>]*rel="stylesheet"[^>]*>/g, "")
          .replace("</head>", '<link rel="stylesheet" href="/test/global.css"><link rel="stylesheet" href="/test/icons.css"></head>');
        return new Response(html, { status: response.status, headers: response.headers });
      },
    });
    if (film) mkdirSync(film, { recursive: true });
  }, launchHookMs);
  afterAll(async () => {
    await browser?.close();
    await server?.stop(true);
    for (const stub of stubs) stub.mockRestore();
    rmSync(islands, { recursive: true, force: true });
  });

  const signIn = async (who: Person, width: number, record = false): Promise<{ context: BrowserContext; tab: Page }> => {
    const viewport = { width, height: 900 };
    const context = await browser.newContext({
      viewport,
      locale: "en-GB",
      timezoneId: "Europe/Berlin",
      colorScheme: "light",
      reducedMotion: "reduce",
      extraHTTPHeaders: { "x-forwarded-for": uniqueCallerAddress() },
      ...(record && film ? { recordVideo: { dir: film, size: viewport } } : {}),
    });
    await context.addCookies([
      { name: "session_token", value: who.token, url: server.url.origin },
      { name: "cloud.timezone", value: "Europe%2FBerlin", url: server.url.origin },
    ]);
    // A browser without a window may refuse the clipboard of the machine, so the page gets one of its own.
    await context.addInitScript(() => {
      let copied = "";
      const own = {
        writeText: async (text: string) => {
          copied = text;
        },
        readText: async () => copied,
      };
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: own });
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(20_000);
    return { context, tab };
  };
  /** Only the video has captions and waits for its readers. With a name the page is also a picture. */
  const say = async (tab: Page, words: string, picture?: string) => {
    if (!film) return;
    if (picture) {
      await tab.evaluate(() => document.getElementById("test-caption")?.remove());
      await tab.screenshot({ path: join(film, `${picture}-${browserName}-${tab.viewportSize()?.width}.png`), animations: "disabled" });
    }
    await tab.evaluate((text) => {
      const known = document.getElementById("test-caption");
      const caption = known ?? document.createElement("div");
      caption.id = "test-caption";
      caption.textContent = text;
      caption.style.cssText =
        "position:fixed;left:16px;bottom:16px;z-index:2147483647;padding:10px 16px;border-radius:8px;background:#111;color:#fff;font:16px system-ui;pointer-events:none";
      // A modal dialog lies above the page, so the caption goes into the one on top.
      (Array.from(document.querySelectorAll("dialog[open]")).at(-1) ?? document.body).append(caption);
    }, words);
    // fixed wait: a reader of the video needs the time; without a video this line does not run
    await new Promise((done) => setTimeout(done, 2_000));
  };
  const clipboard = (tab: Page) => tab.evaluate(() => navigator.clipboard.readText());
  /** The drawing of the first robot in a dialog: in the page itself before the account exists, then as a file. */
  const robotIn = async (dialog: Locator) => {
    const source = (await dialog.locator("img").first().getAttribute("src")) ?? "";
    if (source.startsWith("data:")) return decodeURIComponent(source.slice(source.indexOf(",") + 1));
    return (await fetch(new URL(source, server.url))).text();
  };
  /** What this key can do at a board: read it, and write its notice. */
  const reach = async (key: string, boardId: string, notice = "This does not arrive.") => {
    const path = `/api/notice-boards/boards/${boardId}`;
    const read = await send({ bearer: key }, "GET", path);
    return [read.status, (await send({ bearer: key }, "PUT", `${path}/notice`, { notice })).status];
  };

  test.each([1440, 390])("a manager gives programs access to one board and takes it away, %i px wide", async (width) => {
    const manager = await person("Anna Muster");
    const editor = await person("Ben Beispiel");
    // Another board of the same person, which no key of the first one may reach.
    const made = await send(manager.session, "POST", "/api/notice-boards/boards", { title: "Boat shed" });
    const { id: otherId } = z.object({ id: z.uuid() }).parse(await made.json());
    const { context, tab } = await signIn(manager, width, true);
    const errors = pageErrors(tab);
    await tab.goto(`${server.url.origin}/app/notice-boards`);
    await tab.getByRole("textbox", { name: "Title" }).fill("Harbour office");
    await say(tab, "Anna creates a notice board", "boards");
    await tab.getByRole("button", { name: "Create board" }).click();
    await tab.getByRole("heading", { name: "Service accounts" }).waitFor();
    const boardId = new URL(tab.url()).pathname.split("/").at(-1) ?? "";
    // The account that the app keeps itself stands in the list from the start.
    await tab.getByRole("button", { name: "Board helper" }).waitFor();
    await say(tab, "The app keeps one account of its own, and nobody can change it");

    const create = tab.getByRole("dialog", { name: "New service account" });
    const keyIn = async (dialog: Locator) => {
      const key = /cld_[\w-]+/.exec(await dialog.innerText())?.[0];
      if (!key) throw new Error("The dialog shows no key");
      return key;
    };
    const copyAndClose = async (dialog: Locator, key: string) => {
      await dialog.getByRole("button", { name: "Copy" }).click();
      await dialog.getByRole("button", { name: "Copied" }).waitFor();
      expect(await clipboard(tab)).toBe(key);
      // With a copy nothing asks.
      await dialog.getByRole("button", { name: "Done" }).click();
    };
    await tab.getByRole("button", { name: "New service account" }).click();
    await create.getByRole("textbox", { name: "Name" }).fill("Website form");
    await create.getByRole("radio", { name: /Edit/ }).check();
    await say(tab, "A new account for a program that may edit, with an API key for 90 days", "new-account");
    const chosen = await robotIn(create);
    await create.getByRole("button", { name: "Create", exact: true }).click();
    const ready = tab.getByRole("dialog", { name: "Website form is ready" });
    await ready.waitFor();
    // The robot that the dialog showed before the account existed is the one that the account has.
    expect(await robotIn(ready)).toBe(chosen);
    const first = await keyIn(ready);
    await say(tab, "The key is there this one time", "key-once");
    await tab.keyboard.press("Escape");
    const question = tab.getByRole("alertdialog");
    await question.getByText("You have not copied the key yet").waitFor();
    await say(tab, "Closing without a copy asks first");
    await question.getByRole("button", { name: "Back to the key" }).click();
    await copyAndClose(ready, first);
    await tab.getByRole("dialog").first().waitFor({ state: "detached" });

    await tab.getByRole("button", { name: "New service account" }).click();
    await create.getByRole("textbox", { name: "Name" }).fill("Wall screen");
    await create.getByRole("radio", { name: /View/ }).check();
    await say(tab, "A second program gets an account and a key of its own, and may only view");
    await create.getByRole("button", { name: "Create", exact: true }).click();
    const screenReady = tab.getByRole("dialog", { name: "Wall screen is ready" });
    await screenReady.waitFor();
    const screen = await keyIn(screenReady);
    expect(screen).not.toBe(first);
    await copyAndClose(screenReady, screen);
    await tab.getByRole("dialog").first().waitFor({ state: "detached" });

    // Each key has its own level at this board, and neither knows the other board.
    expect(await reach(screen, boardId)).toEqual([200, 403]);
    expect(await reach(first, boardId, "The harbour office opens at 9.")).toEqual([200, 200]);
    for (const key of [first, screen]) expect(await reach(key, otherId)).toEqual([404, 404]);
    await tab.reload();
    await tab.getByText("Written by Website form").waitFor();
    await tab.getByText("last used today at", { exact: false }).first().waitFor();
    for (const key of [first, screen]) expect(await tab.getByText(key).count()).toBe(0);
    await say(tab, "Website form wrote here: 200. Wall screen may not: 403. At another board both get 404", "accounts");

    await tab.getByRole("button", { name: "Website form" }).click();
    const opened = tab.getByRole("dialog", { name: "Service account" });
    await opened.getByRole("button", { name: "Replace" }).click();
    const ask = tab.getByRole("dialog", { name: "Replace the API key?" });
    await ask.waitFor();
    await say(tab, "Replacing says what stops", "replace");
    await ask.getByRole("button", { name: "Replace key" }).click();
    const shown = tab.getByRole("dialog", { name: "New API key" });
    await shown.waitFor();
    const second = await keyIn(shown);
    expect(second).not.toBe(first);
    expect(await reach(first, boardId)).toEqual([401, 401]);
    expect(await reach(second, boardId, "The harbour office opens at 8 now.")).toEqual([200, 200]);
    expect(await reach(second, otherId)).toEqual([404, 404]);
    await say(tab, "The old key: 401. The new key: 200");
    await copyAndClose(shown, second);
    await opened.getByRole("button", { name: "Cancel" }).click();
    await tab.getByRole("dialog").first().waitFor({ state: "detached" });
    // An address with the ID in capitals opens the same board, with its accounts.
    await tab.goto(`${server.url.origin}/app/notice-boards/${boardId.toUpperCase()}`);
    await tab.getByRole("button", { name: "Website form" }).waitFor();
    expect(await tab.getByRole("textbox", { name: "Text" }).inputValue()).toBe("The harbour office opens at 8 now.");

    // Somebody who may only edit gets the page without the section, the routes refuse, and the page of the app takes no key.
    await share(boardId, editor, "write");
    const other = await signIn(editor, width);
    await other.tab.goto(`${server.url.origin}/app/notice-boards/${boardId}`);
    await other.tab.getByRole("button", { name: "Save" }).waitFor();
    expect(await other.tab.getByRole("heading", { name: "Service accounts" }).count()).toBe(0);
    expect(await other.tab.getByRole("button", { name: "Delete board" }).count()).toBe(0);
    await say(other.tab, "Ben may only edit, so the section is not there", "editor");
    await other.context.close();
    // The page offers no more than the sign-in allows, also to the person who manages the board.
    const { bearer } = await programOf(manager, "read write");
    const limited = await browser.newContext({
      timezoneId: "Europe/Berlin",
      extraHTTPHeaders: { authorization: `Bearer ${bearer}` },
    });
    // A browser whose time zone is not in the cookie loads the page a second time. A look in between finds nothing.
    await limited.addCookies([{ name: "cloud.timezone", value: "Europe%2FBerlin", url: server.url.origin }]);
    const page = await limited.newPage();
    await page.goto(`${server.url.origin}/app/notice-boards/${boardId}`);
    await page.getByRole("button", { name: "Save" }).waitFor();
    expect(await page.getByRole("heading", { name: "Service accounts" }).count()).toBe(0);
    expect(await page.getByRole("button", { name: "Delete board" }).count()).toBe(0);
    await limited.close();
    const accounts = `/api/notice-boards/_cloud/service-accounts/board/${boardId}`;
    expect((await send(editor.session, "GET", accounts)).status).toBe(403);
    expect((await send(editor.session, "POST", accounts, { name: "Mine", level: "read", key: null })).status).toBe(403);
    expect((await send({ bearer: second }, "GET", `/app/notice-boards/${boardId}`)).status).not.toBe(200);

    await tab.getByRole("button", { name: "Delete board" }).click();
    await question.getByText("Its service accounts end with it", { exact: false }).waitFor();
    await say(tab, "Deleting the board ends its service accounts", "delete");
    await question.getByRole("button", { name: "Delete board" }).click();
    await tab.getByRole("link", { name: "Boat shed" }).waitFor();
    expect(await tab.getByText("Harbour office").count()).toBe(0);
    for (const key of [second, screen]) expect(await reach(key, boardId)).toEqual([401, 401]);
    await say(tab, "Both keys after that: 401");
    expect(errors).toEqual([]);
    const video = tab.video();
    await context.close();
    if (film) await video?.saveAs(join(film, `flow-${browserName}-${width}.webm`));
  });
});
