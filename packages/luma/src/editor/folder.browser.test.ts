import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { browserName, launchBrowser, launchHookMs, settled } from "../../../ui/test/browser";
import type { Folder } from "../../test/editor.browser-fixture";
import { buildEditorPage, type EditorPage, type Serve } from "../../test/editor-page";
import { jpegWithExif, png } from "../../test/files";

setDefaultTimeout(60_000);
let browser: Browser;
let host: EditorPage;
beforeAll(async () => {
  [browser, host] = await Promise.all([launchBrowser(), buildEditorPage()]);
}, launchHookMs);
afterAll(() => browser?.close());

const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const numberOf = (name: string) => Number(name.split("-").at(-1));
/** The color of a photo tells which one it is. */
const colorOf = (number: number) => [(number * 37) % 200, (number * 71) % 200, 120, 255] as const;
const plain = (width: number, height: number, number: number) => png(width, height, () => colorOf(number));

/** The server of a made-up folder. It keeps what it was asked for, and can hold back, fail, and hand over other files. */
const createServer = () => {
  const photos: string[] = [];
  const small: string[] = [];
  const held = new Map<string, () => void>();
  const made = new Map<string, Uint8Array>();
  const server = {
    /** The complete photos and the small ones that the page asked for, in this order. */
    photos,
    small,
    /** Files that wait for `release`, and files that fail. */
    holds: (_name: string): boolean => false,
    fails: (_name: string): boolean => false,
    /** Another file than the usual one. */
    files: {} as Record<string, Uint8Array>,
    release: (name: string) => held.get(name)?.(),
  };
  const usual = (name: string) => {
    const file = made.get(name) ?? (name.startsWith("small/") ? plain(30, 20, numberOf(name)) : plain(300, 200, numberOf(name)));
    made.set(name, file);
    return file;
  };
  const serve: Serve = async (name) => {
    (name.startsWith("small/") ? small : photos).push(name);
    if (server.holds(name)) await new Promise<void>((resolve) => held.set(name, resolve));
    return server.fails(name) ? undefined : (server.files[name] ?? usual(name));
  };
  return { server, serve };
};
/** Waits for something that the server or the browser reports. The timeout of the test ends it. */
const until = async (met: () => boolean) => {
  while (!met()) await Bun.sleep(5);
};
type Options = Parameters<EditorPage["open"]>[2] & Partial<Folder> & { first?: string; query?: Record<string, string> };
/** Opens the editor with a folder. It does not wait for the photo. */
const open = async (count: number, { first, query, size, thumbnails, originalType, ...options }: Options = {}) => {
  const { server, serve } = createServer();
  const opened = await host.open(browser, query ?? {}, { ...options, serve });
  /** Requests that the page ended before their answer. */
  const ended: string[] = [];
  opened.page.on("requestfailed", (request) => ended.push(decodeURIComponent(new URL(request.url()).pathname.slice("/files/".length))));
  await opened.page.waitForFunction(() => "host" in window);
  const begin = () =>
    opened.page.evaluate(([folder, first]) => window.host.setPhotos(window.host.folder(folder), first), [
      { to: count, size, thumbnails, originalType },
      first && `folder/${first}`,
    ] as const);
  return { ...opened, server, ended, begin };
};
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const strip = (page: Page) => page.getByRole("navigation", { name: "Pictures" });
const list = (page: Page) => page.locator(".luma-tiles");
const tile = (page: Page, number: number) => strip(page).getByRole("button", { name: new RegExp(`^photo-${number}(,|$)`) });
const tiles = (page: Page) => page.locator(".luma-tile:not(.luma-tile-add)");
const named = (page: Page, number: number) => page.locator(".luma-name").getByText(`photo-${number}`, { exact: true }).waitFor();
/** Waits until the complete photo is there, and says its color. */
const ready = async (page: Page, number: number) => {
  await named(page, number);
  await page.locator(".luma-editor:not([data-loading], [inert]) .luma-picture canvas").first().waitFor();
};
const loading = async (page: Page, number: number) => {
  await named(page, number);
  await page.locator(".luma-editor[data-loading]").waitFor();
};
const color = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(".luma-picture canvas")!;
    return [...canvas.getContext("2d")!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data];
  });
const focusName = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
const brightness = async (page: Page) => {
  // A phone shows one setting at a time.
  if (await page.locator(".luma-editor[data-narrow]").count()) await page.locator("label", { hasText: "Brightness" }).click();
  return page.getByRole("slider", { name: "Brightness" });
};
const brighter = async (page: Page) => (await brightness(page)).press("ArrowRight");
const value = async (page: Page) => (await brightness(page)).inputValue();
const refused = "The picture could not be loaded.";
/** Whether a tile lies where a person sees it. */
const inSight = (page: Page, number: number) =>
  tile(page, number).evaluate((tile) => {
    const box = tile.getBoundingClientRect();
    return tile === document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.closest(".luma-tile");
  });
/** A new list with the same photos, made anew from the data of the caller, and more of them. */
const setFolder = (page: Page, folder: Folder) => page.evaluate((folder) => window.host.setPhotos(window.host.folder(folder)), folder);

describe(`loading the photos of a folder (${browserName})`, () => {
  test("200 photos: one complete photo at opening, the next one on going there, and only the last of ten in a hurry", async () => {
    const { page, errors, server, ended, begin } = await open(200);
    await begin();
    await ready(page, 1);
    await page.locator(".luma-tile img").nth(5).waitFor();
    await settled(page);
    expect(server.photos).toEqual(["photo-1"]);
    expect(await color(page)).toEqual([...colorOf(1)]);
    await tile(page, 2).click();
    await ready(page, 2);
    expect(server.photos).toEqual(["photo-1", "photo-2"]);
    expect(await color(page)).toEqual([...colorOf(2)]);

    server.holds = (name) => name.startsWith("photo-");
    for (let number = 3; number <= 12; number++) {
      await tile(page, number).click();
      await loading(page, number);
      await until(() => server.photos.at(-1) === `photo-${number}`);
    }
    const passed = Array.from({ length: 9 }, (_, at) => `photo-${at + 3}`);
    const endedPhotos = () => ended.filter((name) => name.startsWith("photo-"));
    await until(() => endedPhotos().length >= passed.length);
    expect(endedPhotos()).toEqual(passed);
    // Nobody hears of a request that nobody waits for any more.
    expect(await page.getByText(refused).count()).toBe(0);
    server.release("photo-12");
    await ready(page, 12);
    expect(await color(page)).toEqual([...colorOf(12)]);
    // The one that a person left can be opened again.
    server.holds = () => false;
    await tile(page, 5).click();
    await ready(page, 5);
    expect(server.photos.slice(2)).toEqual([...passed, "photo-12", "photo-5"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  for (const [first, number] of [
    ["photo-100", 100],
    ["photo-200", 200],
    ["photo-999", 1],
  ] as const)
    test(`the caller says which photo is open first: ${first} of 200`, async () => {
      const { page, errors, server, begin } = await open(200, { first });
      await begin();
      await ready(page, number);
      await settled(page);
      expect(server.photos).toEqual([`photo-${number}`]);
      expect(await page.locator(".luma-facts").innerText()).toContain(`${number}/200`);
      expect(await inSight(page, number)).toBe(true);
      expect(errors).toEqual([]);
      await page.close();
    });

  test("a photo with edits keeps the file they were made on, and one without edits is loaded again", async () => {
    const { page, errors, server, begin } = await open(4);
    await begin();
    await ready(page, 1);
    await brighter(page);
    const edited = await color(page);
    await page.keyboard.press("Control+s");
    await page.locator(".luma-state", { hasText: "Saved" }).waitFor();
    // The caller learns which of its photos to replace, and its address now delivers another picture.
    expect(await page.evaluate(() => window.host.savedFor?.id)).toBe("folder/photo-1");
    server.files = { "photo-1": plain(500, 500, 77), "photo-2": plain(400, 400, 88) };
    await tile(page, 3).click();
    await ready(page, 3);
    await tile(page, 1).click();
    await ready(page, 1);
    expect([await color(page), await value(page)]).toEqual([edited, "1"]);
    expect(await page.locator(".luma-size").first().innerText()).toBe("300 × 200 px");
    await button(page, "Undo").click();
    expect(await color(page)).toEqual([...colorOf(1)]);
    // Also while only a step to redo is left.
    await tile(page, 2).click();
    await ready(page, 2);
    await tile(page, 1).click();
    await ready(page, 1);
    await button(page, "Redo").click();
    expect(await color(page)).toEqual(edited);
    // Photo 2 had no edits, so it was let go.
    server.files["photo-2"] = plain(600, 300, 99);
    await tile(page, 2).click();
    await page.getByText("600 × 300 px").waitFor();
    expect(server.photos).toEqual(["photo-1", "photo-3", "photo-2", "photo-2"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("a setting of the file stays with its photo, and a save goes on while others are loaded", async () => {
    const { page, errors, server, begin } = await open(4, { originalType: "image/heic" });
    await begin();
    await ready(page, 1);
    // The way to load it said that the caller converted it.
    await button(page, "Export").click();
    await page.getByText("This browser cannot save HEIC.").waitFor();
    await page.getByRole("combobox", { name: "Format" }).click();
    await page.getByRole("option", { name: /^PNG/ }).click();
    await page.evaluate(() => {
      window.host.answer = "wait";
    });
    await button(page, "Adjust").click();
    await brighter(page);
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.host.saved.length === 1);
    for (const number of [2, 3]) {
      await tile(page, number).click();
      await ready(page, number);
    }
    expect(await page.evaluate(() => window.host.signal!.aborted)).toBe(false);
    await page.evaluate(() => window.host.release());
    await tile(page, 1).click();
    await ready(page, 1);
    // The caller got the photo and not the file of "Export", under a name that fits.
    expect(await page.evaluate(() => [window.host.saved[0]!.name, window.host.saved[0]!.blob.type])).toEqual(["photo-1.jpg", "image/jpeg"]);
    await page.keyboard.press("4");
    expect((await page.getByRole("combobox", { name: "Format" }).innerText()).trim()).toContain("PNG");
    expect(server.photos).toEqual(["photo-1", "photo-2", "photo-3"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  for (const place of ["wide", "phone"])
    test(`a photo that fails says so in its place, with another try, and all others stay in reach (${place})`, async () => {
      const { page, errors, server, begin } = await open(30, place === "phone" ? phone : {});
      server.fails = (name) => name === "photo-1" || name === "photo-3";
      await begin();
      await page.getByText(refused).waitFor();
      await tile(page, 2).click();
      await ready(page, 2);
      await brighter(page);
      if (place === "phone") await button(page, /2 of 30/).click();
      await tile(page, 3).click();
      await page.getByText(refused).waitFor();
      // Nothing of the photo before stays in sight.
      expect(await page.locator(".luma-picture").count()).toBe(0);
      await button(page, /^(Retry|Try again)$/).click();
      await until(() => server.photos.filter((name) => name === "photo-3").length === 2);
      await page.getByText(refused).waitFor();
      server.fails = () => false;
      await button(page, /^(Retry|Try again)$/).click();
      await ready(page, 3);
      expect(await color(page)).toEqual([...colorOf(3)]);
      if (place === "phone") await button(page, /3 of 30/).click();
      await tile(page, 2).click();
      await ready(page, 2);
      expect(await value(page)).toBe("1");
      expect(errors).toEqual([]);
      await page.close();
    });

  const edited = {
    rotated: {
      size: "200 × 300 px",
      edit: async (page: Page) => {
        for (const key of ["1", "r", "2"]) await page.keyboard.press(key);
      },
    },
    cropped: {
      size: "200 × 200 px",
      edit: async (page: Page) => {
        await page.keyboard.press("1");
        await page.getByRole("radio", { name: "1:1" }).check({ force: true });
        await page.keyboard.press("2");
      },
    },
  };
  for (const place of ["wide", "phone"])
    for (const kind of ["rotated", "cropped"] as const)
      for (const way of [
        "while another one loads",
        "after another one failed",
        "twice in a hurry",
        "from one that loads to one that is there",
      ] as const)
        test(`the way back to a ${kind} photo shows its edits at once, and nothing jumps: ${way} (${place})`, async () => {
          const { page, errors, server, begin } = await open(3, { ...(place === "phone" ? phone : {}), size: { width: 300, height: 200 } });
          if (way.endsWith("is there"))
            await page.evaluate(async () => {
              const source = await (await fetch("/files/photo-1")).blob();
              window.host.setPhotos([{ source, name: "photo-1" }, ...window.host.folder({ to: 3 }).slice(1)]);
            });
          else await begin();
          await ready(page, 1);
          await edited[kind].edit(page);
          // A narrow place has no room to show the size.
          await page.getByText(edited[kind].size).waitFor({ state: "attached" });
          await brighter(page);
          await settled(page);
          const choose = async (number: number) => {
            // On a phone, the name opens the panel, unless a photo failed: the strip has room then.
            if (place === "phone" && !(await strip(page).count())) await button(page, /\d of 3/).click();
            const inPanel = place === "phone" && (await page.locator(".luma-strip-beside").count()) === 0;
            await tile(page, number).click();
            if (inPanel) await page.locator(".k2-pop").waitFor({ state: "detached" });
          };
          /** What a person sees of the photo: place and size, the number, the dot, whether "Undo" is off, and the original. */
          await page.evaluate(() => {
            const read = () => {
              const picture = document.querySelector(".luma-picture");
              if (!picture || document.querySelector(".luma-name")?.textContent !== "photo-1") return undefined;
              const { x, y, width, height } = picture.getBoundingClientRect();
              return JSON.stringify([
                [x, y, width, height].map(Math.round),
                document.querySelector(".luma-size")?.textContent,
                document.querySelector(".luma-facts .luma-dot") !== null,
                document.querySelector<HTMLButtonElement>(".luma-view button")?.disabled,
                document.querySelector(".luma-small img") !== null,
              ]);
            };
            const watched = { before: read(), seen: [] as string[], wasLoading: false };
            Object.assign(window, { watched });
            const look = () => {
              const now = read();
              if (!now) return;
              if (document.querySelector(".luma-editor[data-loading]")) watched.wasLoading = true;
              if (!watched.seen.includes(now)) watched.seen.push(now);
            };
            // The editor measures its place just before the browser paints. This one is the newest observer in each frame, so it
            // comes last and reads what is painted.
            const frame = () => {
              const last = new ResizeObserver(() => {
                last.disconnect();
                look();
              });
              last.observe(document.body);
              requestAnimationFrame(frame);
            };
            frame();
          });
          server.holds = (name) => name === "photo-2" && !way.startsWith("after");
          server.fails = (name) => name === "photo-2";
          await choose(2);
          if (way.startsWith("after")) await page.getByText(refused).waitFor();
          else await loading(page, 2);
          await choose(1);
          if (way.startsWith("twice")) {
            await choose(2);
            await choose(1);
          }
          await ready(page, 1);
          await settled(page);
          const { before, seen, wasLoading } = await page.evaluate(
            () => (window as unknown as { watched: { before: string; seen: string[]; wasLoading: boolean } }).watched,
          );
          expect(JSON.parse(before).slice(1)).toEqual([edited[kind].size, true, false, false]);
          expect(wasLoading).toBe(true);
          expect(seen).toEqual([before]);
          expect(await value(page)).toBe("1");
          expect(server.photos.filter((name) => name === "photo-1").length).toBe(1);
          expect(errors).toEqual([]);
          await page.close();
        });

  test("while a photo loads, nothing of the one before is in sight and no tool works, but the way out does", async () => {
    const { page, errors, server, begin } = await open(3, { size: { width: 300, height: 200 } });
    await begin();
    await ready(page, 1);
    await brighter(page);
    await page.getByText("PNG", { exact: true }).waitFor();
    server.holds = (name) => name === "photo-2";
    await tile(page, 2).click();
    await loading(page, 2);
    await page.locator(".luma-stage").getByText("Opening the picture…").waitFor();
    expect(await page.locator(".luma-stage canvas, .luma-facts .luma-dot, .luma-format").count()).toBe(0);
    expect(await value(page)).toBe("0");
    for (const key of ["Control+s", "Control+z", "1", "r", "o", "+"]) await page.keyboard.press(key);
    expect(await page.locator(".luma-dock").evaluate((dock) => (dock as HTMLElement).inert)).toBe(true);
    expect(await page.locator(".luma-crop").count()).toBe(0);
    expect(await page.evaluate(() => window.host.saved.length)).toBe(0);
    // The way back is open, and needs no request.
    await tile(page, 1).click();
    await ready(page, 1);
    expect([await value(page), server.photos]).toEqual(["1", ["photo-1", "photo-2"]]);
    await tile(page, 2).click();
    await loading(page, 2);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog", { name: "Save changes?" }).getByText("“photo-1” is not saved yet.").waitFor();
    await button(page, "Keep editing").click();
    await until(() => server.photos.length === 3);
    server.release("photo-2");
    await ready(page, 2);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("photos come and go while one loads: the open one, the strip and the focus stay where they are", async () => {
    const { page, errors, server, begin } = await open(60, { first: "photo-30" });
    server.holds = (name) => name === "photo-31";
    await begin();
    await ready(page, 30);
    await tile(page, 31).focus();
    await page.keyboard.press("Enter");
    await loading(page, 31);
    await settled(page);
    const at = async () => (await tile(page, 31).boundingBox())!.x;
    const before = await at();
    // Two in front, and more behind, from data that the caller reads anew.
    await setFolder(page, { from: -1, to: 90 });
    await page.getByText("33/92").waitFor();
    await settled(page);
    expect(await at()).toBeCloseTo(before, 0);
    expect(await focusName(page)).toBe("photo-31, open");
    await setFolder(page, { from: 11, to: 90 });
    await page.getByText("21/80").waitFor();
    await settled(page);
    expect(await at()).toBeCloseTo(before, 0);
    expect(await focusName(page)).toBe("photo-31, open");
    expect(server.photos).toEqual(["photo-30", "photo-31"]);
    server.release("photo-31");
    await ready(page, 31);
    expect(await focusName(page)).toBe("photo-31, open");
    // The one that loads goes itself: its neighbor is next.
    server.holds = (name) => name === "photo-32";
    await tile(page, 32).click();
    await loading(page, 32);
    await page.evaluate(() => window.host.setPhotos(window.host.photos().filter(({ name }) => name !== "photo-32")));
    await ready(page, 33);
    expect(await page.getByText(refused).count()).toBe(0);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("photos that are there and photos of a folder stand in one list, and an address alone does not make them one photo", async () => {
    const { page, errors, server } = await open(0);
    await page.evaluate(async () => {
      const [first, second] = window.host.folder({ to: 2 });
      const source = await (await fetch("/files/photo-50")).blob();
      // Two photos that differ only in their `id`.
      window.host.setPhotos([{ source, name: "photo-50" }, first!, { ...first!, id: "copy", name: "photo-3" }, second!, first!]);
    });
    await ready(page, 50);
    expect(await tiles(page).count()).toBe(4);
    expect(server.photos).toEqual(["photo-50"]);
    await brighter(page);
    await tile(page, 1).click();
    await ready(page, 1);
    await brighter(page);
    await tile(page, 3).click();
    await ready(page, 3);
    expect(await value(page)).toBe("0");
    await tile(page, 50).click();
    await ready(page, 50);
    expect(await value(page)).toBe("1");
    expect(errors).toEqual([]);
    await page.close();
  });
});

describe(`the small picture in the place of the photo (${browserName})`, () => {
  /** Four areas of one color each, made by the browser, and a small copy of them. */
  const paint = (page: Page, width: number, height: number, type: string) =>
    page.evaluate(
      async ([width, height, type]) => {
        const draw = async (width: number, height: number) => {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext("2d")!;
          for (const [at, color] of ["#c04040", "#40a060", "#4060c0", "#c0a040"].entries()) {
            context.fillStyle = color;
            context.fillRect((at % 2) * (width / 2), Math.floor(at / 2) * (height / 2), width / 2, height / 2);
          }
          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.95));
          return [...new Uint8Array(await blob!.arrayBuffer())];
        };
        const factor = 256 / Math.max(width, height);
        return { full: await draw(width, height), small: await draw(Math.round(width * factor), Math.round(height * factor)) };
      },
      [width, height, type] as const,
    );
  /** The share of pixels that differ clearly between two pictures of the screen. */
  const differing = (page: Page, pictures: Buffer[]) =>
    page.evaluate(
      async (pictures) => {
        const [a, b] = await Promise.all(
          pictures.map(async (picture) => {
            const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(picture), (char) => char.charCodeAt(0))]));
            const canvas = document.createElement("canvas");
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const context = canvas.getContext("2d")!;
            context.drawImage(bitmap, 0, 0);
            return context.getImageData(0, 0, canvas.width, canvas.height).data;
          }),
        );
        let count = 0;
        for (let at = 0; at < a!.length; at += 4)
          if ([0, 1, 2].some((channel) => Math.abs(a![at + channel]! - b![at + channel]!) > 48)) count++;
        return count / (a!.length / 4);
      },
      pictures.map((picture) => picture.toString("base64")),
    );

  for (const place of ["wide", "phone"])
    for (const [kind, width, height, isTurned, hasSize] of [
      ["in landscape", 2400, 1600, false, true],
      ["in portrait", 1500, 2250, false, true],
      ["turned by its orientation", 1800, 1200, true, true],
      ["smaller than the place", 200, 140, false, true],
      ["of a size that nobody knows", 2400, 1601, false, false],
    ] as const)
      test(`a photo ${kind} takes over without a jump (${place})`, async () => {
        const size = isTurned ? { width: height, height: width } : { width, height };
        const { page, errors, server, begin } = await open(2, { ...(place === "phone" ? phone : {}), size: hasSize ? size : undefined });
        const { full, small } = await paint(page, width, height, isTurned ? "image/jpeg" : "image/png");
        const file = new Uint8Array(full);
        server.files = { "photo-1": isTurned ? jpegWithExif(file, 6) : file };
        if (isTurned) {
          // The small picture is upright already, as a server makes it.
          const upright = await page.evaluate(
            async (bytes) => {
              const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
              const canvas = document.createElement("canvas");
              canvas.width = 171;
              canvas.height = 256;
              canvas.getContext("2d")!.drawImage(bitmap, 0, 0, 171, 256);
              const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
              return [...new Uint8Array(await blob!.arrayBuffer())];
            },
            [...jpegWithExif(file, 6)],
          );
          server.files["small/photo-1"] = new Uint8Array(upright);
        } else server.files["small/photo-1"] = new Uint8Array(small);
        server.holds = (name) => name === "photo-1";
        // The word over the small picture is no part of it.
        await page.addStyleTag({ content: ".luma-loading { opacity: 0 }" });
        await begin();
        await page.locator(".luma-small[data-arrived]").waitFor();
        await settled(page);
        const box = async () => (await page.locator(".luma-picture").boundingBox())!;
        const before = await box();
        const clip = { x: before.x - 8, y: before.y - 8, width: before.width + 16, height: before.height + 16 };
        const shot = await page.screenshot({ clip });
        await until(() => server.photos.length === 1);
        server.release("photo-1");
        await ready(page, 1);
        await settled(page);
        const after = await box();
        // Without its size, the photo has the shape of its small picture, whose sides are rounded to whole pixels.
        const most = hasSize ? 0.5 : 2;
        for (const side of ["x", "y", "width", "height"] as const) expect(Math.abs(after[side] - before[side])).toBeLessThanOrEqual(most);
        expect(before.width).toBeLessThanOrEqual(hasSize ? size.width : Infinity);
        // Only the blurred lines between the four areas differ.
        expect(await differing(page, [shot, await page.screenshot({ clip })])).toBeLessThan(0.03);
        expect(errors).toEqual([]);
        await page.close();
      });

  test("a square from the middle of the photo stands in its middle, and a missing small picture leaves a calm place", async () => {
    const { page, errors, server, begin } = await open(3, { size: { width: 2400, height: 1600 } });
    server.files["small/photo-1"] = plain(100, 100, 1);
    server.fails = (name) => name === "small/photo-2";
    server.holds = (name) => name.startsWith("photo-");
    await begin();
    await page.locator(".luma-small[data-part]").waitFor();
    expect(await page.locator(".luma-small img").evaluate((image) => getComputedStyle(image).objectFit)).toBe("contain");
    await tile(page, 2).click();
    await loading(page, 2);
    await page.locator(".luma-small:not(:has(img))").waitFor();
    await settled(page);
    const box = (await page.locator(".luma-small").boundingBox())!;
    expect(box.width / box.height).toBeCloseTo(1.5, 2);
    expect(await page.getByText("2400 × 1600 px").count()).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("on a phone, the panel with all pictures opens while a photo loads, and stays when the photo arrives", async () => {
    const { page, errors, server, begin } = await open(200, phone);
    server.holds = (name) => name === "photo-1";
    await begin();
    await loading(page, 1);
    await button(page, /1 of 200/).click();
    await tile(page, 1).waitFor();
    await settled(page);
    const scroller = page.locator(".k2-pop, .k2-pop *").filter({ has: strip(page) });
    const scroll = (top?: number) =>
      strip(page).evaluate((strip, top) => {
        let place: HTMLElement = strip as HTMLElement;
        while (!/auto|scroll/.test(getComputedStyle(place).overflowY) || place === strip) place = place.parentElement!;
        if (top !== undefined) place.scrollTop = top;
        return place.scrollTop;
      }, top);
    expect(await scroller.count()).toBeGreaterThan(0);
    expect(await scroll(700)).toBe(700);
    server.release("photo-1");
    await page.locator(".luma-editor:not([data-loading]) .luma-picture canvas").first().waitFor();
    await settled(page);
    expect([await strip(page).count(), await scroll()]).toEqual([1, 700]);
    expect(errors).toEqual([]);
    await page.close();
  });
});

describe(`the strip of a large folder (${browserName})`, () => {
  test("it loads the small pictures in sight, ends those that a person scrolled past, and never takes a complete photo for one", async () => {
    const { page, errors, server, ended, begin } = await open(400);
    server.holds = (name) => /^small\/photo-\d$/.test(name);
    server.fails = (name) => name === "small/photo-201";
    await begin();
    await ready(page, 1);
    await until(() => server.small.includes("small/photo-9"));
    expect(server.small.length).toBeLessThan(45);
    await list(page).evaluate((list) => list.scrollTo({ left: list.scrollWidth / 2 }));
    // The tile of the open photo stays, because the Tab key arrives there.
    const passed = Array.from({ length: 8 }, (_, at) => `small/photo-${at + 2}`);
    await until(() => passed.every((name) => ended.includes(name)));
    await tile(page, 201).locator(".k2-icon").waitFor();
    await tile(page, 201).click();
    await ready(page, 201);
    expect(server.photos).toEqual(["photo-1", "photo-201"]);
    expect(server.small.length).toBeLessThan(90);
    expect(errors).toEqual([]);
    await page.close();
  });

  for (const place of ["wide", "phone"])
    test(`a new list asks again for no small picture that failed or loads, unless it has another address (${place})`, async () => {
      const { page, errors, server, ended, begin } = await open(30, place === "phone" ? phone : {});
      server.fails = (name) => /^small\/photo-[2-9]$/.test(name);
      server.holds = (name) => /^small\/photo-1[0-2]$/.test(name);
      const asked = (names = /^small\/photo-([2-9]|1[0-2]|300)$/) => server.small.filter((name) => names.test(name));
      await begin();
      await ready(page, 1);
      if (place === "phone") await button(page, /1 of 30/).click();
      const signs = page.locator(".luma-tile .k2-icon");
      await signs.nth(7).waitFor();
      await until(() => asked().length === 11);
      await settled(page);
      server.holds = (name) => name.startsWith("small/");
      for (const to of [31, 32]) {
        await setFolder(page, { to });
        await page.getByText(`1/${to}`).waitFor();
        await settled(page);
      }
      expect([asked().length, await signs.count()]).toEqual([11, 8]);
      expect(ended.filter((name) => /^small\/photo-1[0-2]$/.test(name))).toEqual([]);
      await page.evaluate(() => {
        const photos = window.host.folder({ to: 32 });
        photos[2]!.thumbnail = "/files/small/photo-300";
        window.host.setPhotos(photos);
      });
      await until(() => asked().length === 12);
      server.release("small/photo-300");
      server.release("small/photo-10");
      await tile(page, 3).locator("img").waitFor();
      await tile(page, 10).locator("img").waitFor();
      expect([asked().at(-1), asked().length, await signs.count()]).toEqual(["small/photo-300", 12, 7]);
      expect(errors).toEqual([]);
      await page.close();
    });

  test("photos that are there have their small pictures while another one is on its way", async () => {
    const { page, errors, server } = await open(0);
    server.holds = (name) => name === "photo-1";
    await page.evaluate(async () => {
      const there = [50, 51, 52].map(async (number) => ({
        source: await (await fetch(`/files/photo-${number}`)).blob(),
        name: `photo-${number}`,
      }));
      window.host.setPhotos([...window.host.folder({ to: 2 }), ...(await Promise.all(there))]);
    });
    await loading(page, 1);
    await page.locator(".luma-tile canvas").nth(2).waitFor();
    expect(await page.locator(".luma-editor[data-loading]").count()).toBe(1);
    server.release("photo-1");
    await ready(page, 1);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("photos without a small picture have a quiet sign and can be opened", async () => {
    const { page, errors, server, begin } = await open(5, { thumbnails: false });
    await begin();
    await ready(page, 1);
    expect(await page.locator(".luma-tile .k2-icon").count()).toBe(5);
    await tile(page, 4).click();
    await ready(page, 4);
    expect([server.photos, server.small]).toEqual([["photo-1", "photo-4"], []]);
    // The caller has them now.
    await setFolder(page, { to: 5 });
    await page.locator(".luma-tile img").nth(4).waitFor();
    expect(server.photos).toEqual(["photo-1", "photo-4"]);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the keys reach every one of 2,000 photos, and the focus is never lost", async () => {
    const { page, errors, begin } = await open(2000);
    await begin();
    await ready(page, 1);
    await settled(page);
    const most = 45;
    expect(await tiles(page).count()).toBeLessThan(most);
    await tile(page, 1).focus();
    for (const [key, name] of [
      ["End", "photo-2000"],
      ["ArrowLeft", "photo-1999"],
      ["Home", "photo-1, open"],
      ["ArrowRight", "photo-2"],
    ] as const) {
      await page.keyboard.press(key);
      expect(await focusName(page)).toBe(name);
      await settled(page);
      expect(await inSight(page, numberOf(name.split(",")[0]!))).toBe(true);
      expect(await tiles(page).count()).toBeLessThan(most);
    }
    // One by one through more photos than the page holds at once, and back.
    for (let step = 0; step < 60; step++) await page.keyboard.press("ArrowRight");
    expect(await focusName(page)).toBe("photo-62");
    // Assistive technology hears the place among all, not among those in the page.
    expect(
      await page.evaluate(() => ["posinset", "setsize"].map((name) => document.activeElement!.closest("li")!.getAttribute(`aria-${name}`))),
    ).toEqual(["62", "2000"]);
    // The focus stays when a person scrolls its tile away, and the keys go on from there.
    await list(page).evaluate((list) => list.scrollTo({ left: list.scrollWidth }));
    await tile(page, 2000).waitFor();
    await settled(page);
    expect(await focusName(page)).toBe("photo-62");
    await page.keyboard.press("ArrowLeft");
    await settled(page);
    expect([await focusName(page), await inSight(page, 61)]).toEqual(["photo-61", true]);
    // They stand in the page in the order of the list.
    const order = await tiles(page).evaluateAll((all) => all.map((tile) => Number(tile.closest("li")!.getAttribute("aria-posinset"))));
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(errors).toEqual([]);
    await page.close();
  });

  test("the open photo is in sight at once, and the strip stays under the finger when the folder grows", async () => {
    const { page, errors, begin } = await open(1600, { first: "photo-1500" });
    await begin();
    await ready(page, 1500);
    await settled(page);
    expect(await inSight(page, 1500)).toBe(true);
    await list(page).evaluate((list) => list.scrollTo({ left: 5000 }));
    await settled(page);
    await setFolder(page, { to: 2000 });
    await page.getByText("1500/2000").waitFor();
    await settled(page);
    expect(await list(page).evaluate((list) => list.scrollLeft)).toBe(5000);
    // Also when the strip gets another width, as with a longer number for the zoom.
    const width = () => list(page).evaluate((list) => list.clientWidth);
    const before = await width();
    await page.setViewportSize({ width: 1300, height: 900 });
    await settled(page);
    expect(await width()).toBeLessThan(before);
    expect(await list(page).evaluate((list) => list.scrollLeft)).toBe(5000);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("on a phone, the panel holds only the rows in sight, opens at the open photo, and the keys go through all rows", async () => {
    const { page, errors, begin } = await open(2000, { ...phone, first: "photo-1500" });
    await begin();
    await ready(page, 1500);
    await button(page, /1500 of 2000/).click();
    await tile(page, 1500).waitFor();
    await settled(page);
    expect(await inSight(page, 1500)).toBe(true);
    // In the middle of what is in sight, up to half a row.
    const middle = await tile(page, 1500).evaluate((tile) => {
      let panel = tile.parentElement!;
      while (!/auto|scroll/.test(getComputedStyle(panel).overflowY)) panel = panel.parentElement!;
      const [box, seen] = [tile.getBoundingClientRect(), panel.getBoundingClientRect()];
      return Math.abs(box.top + box.height / 2 - (seen.top + panel.clientHeight / 2));
    });
    expect(middle).toBeLessThan(26);
    // All rows that fit on the screen, one that is cut, two beside each end, and the tile where the Tab key arrives.
    const most = await tile(page, 1500).evaluate((tile) => {
      const each = tile.getBoundingClientRect().width + 8;
      return (Math.ceil(innerHeight / each) + 5) * Math.floor(innerWidth / each) + 1;
    });
    expect(most).toBeLessThan(200);
    expect(await tiles(page).count()).toBeLessThanOrEqual(most);
    await tile(page, 1500).focus();
    for (const [key, name] of [
      ["End", "photo-2000"],
      ["Home", "photo-1"],
      ["ArrowDown", undefined],
      ["ArrowUp", "photo-1"],
    ] as const) {
      await page.keyboard.press(key);
      await settled(page);
      if (name) expect([await focusName(page), await inSight(page, numberOf(name))]).toEqual([name, true]);
      else expect(await focusName(page)).toMatch(/^photo-[5-8]$/);
      expect(await tiles(page).count()).toBeLessThanOrEqual(most);
    }
    await page.keyboard.press("Enter");
    await ready(page, 1);
    // The panel closes.
    await strip(page).waitFor({ state: "detached" });
    expect(errors).toEqual([]);
    await page.close();
  });
});
