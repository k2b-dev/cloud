import { afterAll, beforeAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "bun-plugin-tailwind";
import type { Browser, BrowserContext, Locator, Page } from "playwright";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { stubRailSnapshot } from "../../../../../tests/fixtures/rail-snapshot";
import { buildIslands } from "../../../../ssr/src/build";
import { launchBrowser, launchHookMs, pageErrors } from "../../../../ui/test/browser";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";

// The example in a real browser with its real pages, routes and database: a manager lets a program write on a board,
// replaces its key and deletes the board; an editor sees nothing of it. With a folder in CLOUD_SERVICE_ACCOUNT_SHOTS
// the run is also a video.
if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("notice_boards_flow");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");
const example = resolve(import.meta.dir, "..");
const cloud = resolve(example, "../..");
registerSsrTestPlugin({ dev: true, rootDir: example, componentRoots: [] });
const runtime = await import("../../../src/_internal/runtime-watcher");
const { mountExample, person, share, useExampleApp } = await import("./cloud");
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
  let manager: Person;
  let editor: Person;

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
    manager = await person("Mia Muster");
    editor = await person("Ben Beispiel");
    if (film) mkdirSync(film, { recursive: true });
  }, launchHookMs);
  afterAll(async () => {
    await browser?.close();
    await server?.stop(true);
    for (const stub of stubs) stub.mockRestore();
    rmSync(islands, { recursive: true, force: true });
  });

  const signIn = async (who: Person, record = false): Promise<{ context: BrowserContext; tab: Page }> => {
    const viewport = { width: 1440, height: 900 };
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
  /** Only the video has captions and waits for its readers. */
  const say = async (tab: Page, words: string) => {
    if (!film) return;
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
  const program = async (key: string, boardId: string, notice: string) =>
    (await send({ bearer: key }, "PUT", `/api/notice-boards/boards/${boardId}/notice`, { notice })).status;

  test("a manager creates an account, uses its key, replaces it and deletes the board; an editor sees no accounts", async () => {
    const { context, tab } = await signIn(manager, true);
    const errors = pageErrors(tab);
    await tab.goto(`${server.url.origin}/app/notice-boards`);
    await tab.getByRole("textbox", { name: "Title" }).fill("Harbour office");
    await say(tab, "Mia creates a notice board");
    await tab.getByRole("button", { name: "Create board" }).click();
    await tab.getByRole("heading", { name: "Service accounts" }).waitFor();
    const boardId = new URL(tab.url()).pathname.split("/").at(-1) ?? "";
    // The account that the app keeps itself stands in the list from the start.
    await tab.getByRole("button", { name: "Board helper" }).waitFor();
    await say(tab, "The app keeps one account of its own, and nobody can change it");

    await tab.getByRole("button", { name: "New service account" }).click();
    const create = tab.getByRole("dialog", { name: "New service account" });
    await create.getByRole("textbox", { name: "Name" }).fill("Website form");
    await create.getByRole("radio", { name: /Edit/ }).check();
    await say(tab, "A new account for a program, with an API key for 90 days");
    const chosen = await robotIn(create);
    await create.getByRole("button", { name: "Create", exact: true }).click();
    const ready = tab.getByRole("dialog", { name: "Website form is ready" });
    const keyIn = async (dialog: typeof ready) => {
      const key = /cld_[\w-]+/.exec(await dialog.innerText())?.[0];
      if (!key) throw new Error("The dialog shows no key");
      return key;
    };
    await ready.waitFor();
    // The robot that the dialog showed before the account existed is the one that the account has.
    expect(await robotIn(ready)).toBe(chosen);
    const first = await keyIn(ready);
    await say(tab, "The key is there this one time");
    await tab.keyboard.press("Escape");
    const question = tab.getByRole("alertdialog");
    await question.getByText("You have not copied the key yet").waitFor();
    await say(tab, "Closing without a copy asks first");
    await question.getByRole("button", { name: "Back to the key" }).click();
    await ready.getByRole("button", { name: "Copy" }).click();
    await ready.getByRole("button", { name: "Copied" }).waitFor();
    expect(await clipboard(tab)).toBe(first);
    // With a copy nothing asks.
    await ready.getByRole("button", { name: "Done" }).click();
    await tab.getByRole("dialog").first().waitFor({ state: "detached" });

    expect(await program(first, boardId, "The harbour office opens at 9.")).toBe(200);
    await tab.reload();
    await tab.getByText("Written by Website form").waitFor();
    await tab.getByText("last used today at", { exact: false }).waitFor();
    expect(await tab.getByText(first).count()).toBe(0);
    await say(tab, "The program wrote on the board with its key: 200");

    await tab.getByRole("button", { name: "Website form" }).click();
    const opened = tab.getByRole("dialog", { name: "Service account" });
    await opened.getByRole("button", { name: "Replace" }).click();
    const ask = tab.getByRole("dialog", { name: "Replace the API key?" });
    await ask.waitFor();
    await say(tab, "Replacing says what stops");
    await ask.getByRole("button", { name: "Replace key" }).click();
    const shown = tab.getByRole("dialog", { name: "New API key" });
    await shown.waitFor();
    const second = await keyIn(shown);
    expect(second).not.toBe(first);
    const old = await program(first, boardId, "This does not arrive.");
    expect(old).toBe(401);
    expect(await program(second, boardId, "The harbour office opens at 8 now.")).toBe(200);
    await say(tab, `The old key: ${old}. The new key: 200`);
    await shown.getByRole("button", { name: "Copy" }).click();
    await shown.getByRole("button", { name: "Copied" }).waitFor();
    expect(await clipboard(tab)).toBe(second);
    // With a copy nothing asks.
    await shown.getByRole("button", { name: "Done" }).click();
    await opened.getByRole("button", { name: "Cancel" }).click();
    await tab.getByRole("dialog").first().waitFor({ state: "detached" });
    await tab.reload();
    await tab.getByRole("textbox", { name: "Text" }).waitFor();
    expect(await tab.getByRole("textbox", { name: "Text" }).inputValue()).toBe("The harbour office opens at 8 now.");

    // Somebody who may only edit gets the page without the section, and the page of the app takes no key.
    await share(boardId, editor, "write");
    const other = await signIn(editor);
    await other.tab.goto(`${server.url.origin}/app/notice-boards/${boardId}`);
    await other.tab.getByRole("button", { name: "Save" }).waitFor();
    expect(await other.tab.getByRole("heading", { name: "Service accounts" }).count()).toBe(0);
    expect(await other.tab.getByRole("button", { name: "Delete board" }).count()).toBe(0);
    await other.context.close();
    expect((await send({ bearer: second }, "GET", `/app/notice-boards/${boardId}`)).status).not.toBe(200);

    await tab.getByRole("button", { name: "Delete board" }).click();
    await question.getByText("Its service accounts end with it", { exact: false }).waitFor();
    await say(tab, "Deleting the board ends its service accounts");
    await question.getByRole("button", { name: "Delete board" }).click();
    await tab.getByText("Boards that you create", { exact: false }).waitFor();
    const ended = await program(second, boardId, "Nobody reads this.");
    expect(ended).toBe(401);
    await say(tab, `The key after that: ${ended}`);
    expect(errors).toEqual([]);
    await context.close();
  });
});
