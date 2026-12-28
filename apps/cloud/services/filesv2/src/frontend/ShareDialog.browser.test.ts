import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Locator, Page, Request } from "playwright";
import { launchBrowser, launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../packages/ui/test/dialog-places";
import { inSmallWindow } from "../../../../../../packages/ui/test/dialog-small-window";
import { buildFilesDialogs, openFilesDialogs } from "./files-dialogs.fixture";

let harness: string;
let browser: Browser;
beforeAll(async () => {
  [harness, browser] = await Promise.all([buildFilesDialogs(), launchBrowser()]);
}, launchHookMs);
afterAll(async () => {
  await browser?.close();
});

const widths = [1440, 390];
const all = { write: true, move: true, share: true };
const folder = { baseId: "base-1", entries: [{ path: "Projects/Photos", directory: true, actions: all }], defaultTitle: "Photos" };
const made = { url: "https://cloud.example/share/files/s/abc", passwordProtected: false };

/** The dialog, open; `sent` holds what it posted, `answers` what the server says, the last one again and again. */
const open = async (
  request: Parameters<typeof window.openShare>[0] = folder,
  options: { lang?: "en" | "de"; width?: number; answers?: ({ status?: number; json: unknown } | "offline")[] } = {},
) => {
  const sent: Record<string, unknown>[] = [];
  const answers = [...(options.answers ?? [{ json: made }])];
  const { page, errors } = await openFilesDialogs(browser, harness, {
    ...options,
    post: (posted: Request) => {
      sent.push(posted.postDataJSON());
      return answers.length > 1 ? answers.shift()! : answers[0]!;
    },
  });
  await page.evaluate((value) => window.openShare(value), request);
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await settled(page);
  return { page, dialog, sent, errors };
};
const card = (dialog: Locator, name: string) => dialog.getByRole("radio", { name: new RegExp(`^${name}`) });
const create = (dialog: Locator) => dialog.getByRole("button", { name: "Create link" });
const answer = (page: Page) => page.evaluate(() => window.answer);
const status = (dialog: Locator) => dialog.locator(".k2-dialog-status").innerText();

/** Whether every word of the element shows: no part of it is wider than its place. */
const whole = (place: Locator) =>
  place.evaluate((element) =>
    [element, ...element.querySelectorAll("*")].every((part) => part.scrollWidth <= part.clientWidth + 1 || part.clientWidth === 0),
  );

// Whoever shares a file publicly has to read how long the link stays valid. A tooltip does not open on touch, so no word
// of the five values may be cut on a phone.
for (const [lang, name, values] of [
  ["en", "Valid for", ["1 day", "7 days", "30 days", "90 days", "No expiry"]],
  ["de", "Gültig", ["1 Tag", "7 Tage", "30 Tage", "90 Tage", "Unbegrenzt"]],
] as const)
  for (const width of widths)
    test(`${lang}, ${width} px: every validity of a link can be read in full, open and chosen`, async () => {
      const { page, dialog, sent, errors } = await open(folder, { lang, width });
      try {
        const field = dialog.getByRole("combobox", { name });
        expect(await field.innerText()).toContain(values[2]);
        expect(await whole(field)).toBe(true);
        const before = await dialogPlaces(dialog);
        for (const value of values) {
          await field.click();
          const options = page.getByRole("option");
          await options.first().waitFor();
          expect((await options.allInnerTexts()).map((text) => text.trim())).toEqual([...values]);
          for (const option of await options.all()) expect(await whole(option)).toBe(true);
          await page.getByRole("option", { name: value, exact: true }).click();
          await options.first().waitFor({ state: "detached" });
          expect(await field.innerText()).toContain(value);
          expect(await whole(field), value).toBe(true);
          // the browser scrolls a field with the focus into view, also as its list closes
          await dialog.locator(".k2-dialog-body").evaluate((body) => body.scrollTo(0, 0));
          expect(await dialogPlaces(dialog)).toEqual(before);
        }
        await dialog.locator('button[type="submit"]').click();
        await page.waitForFunction(() => document.querySelector('[role="dialog"] dl'));
        expect(sent[0]!.expiresIn).toBe("unlimited");
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    }, 30_000);

const plain = {
  title: "Photos",
  expiresIn: "30d",
  maxFileSize: 104857600,
  maxTotalSize: 1073741824,
  showUploadNames: false,
};
test("each choice sends what it sent before, untouched and filled in", async () => {
  for (const width of widths) {
    // untouched
    for (const [choice, body] of [
      ["Download", { ...plain, kind: "download", paths: ["Projects/Photos"], folder: "" }],
      ["Upload", { ...plain, kind: "inbox", paths: [], folder: "Projects/Photos" }],
    ] as const) {
      const { page, dialog, sent, errors } = await open(folder, { width });
      expect(await card(dialog, "Download").isChecked()).toBe(true);
      await card(dialog, choice).check();
      await create(dialog).click();
      await dialog.getByText(made.url).waitFor();
      expect(sent).toEqual([body]);
      expect(errors).toEqual([]);
      await page.close();
    }
    // filled in; what was set for uploads stays out of a download
    const { page, dialog, sent } = await open(folder, { width, answers: [{ status: 503, json: { code: "unavailable", message: "No." } }] });
    await card(dialog, "Upload").check();
    await dialog.getByRole("textbox", { name: "Name" }).fill("  Site photos ");
    await dialog.getByLabel("Password").fill("not a secret");
    await dialog.getByRole("textbox", { name: "Note" }).fill("One\ntwo");
    await dialog.getByRole("spinbutton", { name: "Per file up to" }).fill("5");
    await dialog.getByRole("spinbutton", { name: "In total up to" }).fill("50");
    await dialog.getByRole("checkbox").check();
    const filled = { title: "Site photos", publicNote: "One\ntwo", password: "not a secret", expiresIn: "30d" };
    await create(dialog).click();
    await page.waitForFunction(() => document.querySelector(".k2-dialog-status")?.textContent?.includes("failed"));
    await card(dialog, "Download").check();
    await create(dialog).click();
    await page.waitForFunction(() => document.querySelector(".k2-dialog-status")?.textContent?.includes("failed"));
    expect(sent).toEqual([
      {
        ...filled,
        kind: "inbox",
        paths: [],
        folder: "Projects/Photos",
        maxFileSize: 5 * 1024 ** 2,
        maxTotalSize: 50 * 1024 ** 2,
        showUploadNames: true,
      },
      { ...plain, ...filled, kind: "download", paths: ["Projects/Photos"], folder: "" },
    ]);
    await page.close();
  }
}, 60_000);

test("a limit with a decimal part is sent in whole bytes and stays as it was typed", async () => {
  const away = { status: 503, json: { code: "unavailable", message: "No." } };
  const { page, dialog, sent } = await open(folder, { answers: [away, away, away, away, away] });
  try {
    await card(dialog, "Upload").check();
    const file = dialog.getByRole("spinbutton", { name: "Per file up to" });
    const total = dialog.getByRole("spinbutton", { name: "In total up to" });
    for (const [each, all, eachBytes, allBytes] of [
      ["1.1", "2.7", 1153434, 2831155],
      ["0.3", "0.3", 314573, 314573],
      ["1.5", "10.2", 1572864, 10695475],
      ["0.0000001", "1", 1, 1048576],
    ] as const) {
      await file.fill(each);
      await total.fill(all);
      const count = sent.length;
      await create(dialog).click();
      while (sent.length === count) await settled(page);
      expect(sent.at(-1)).toMatchObject({ maxFileSize: eachBytes, maxTotalSize: allBytes });
      await page.waitForFunction(() => document.querySelector(".k2-dialog-status")?.textContent?.includes("failed"));
      expect([await file.inputValue(), await total.inputValue()]).toEqual([each, all]);
    }
    // the total is compared as it is sent
    await file.fill("1.2");
    await total.fill("1.1");
    await create(dialog).click();
    await dialog.getByText("Must be at least the limit per file.").waitFor();
    expect(sent).toHaveLength(4);
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of widths)
  test(`${width} px: nothing moves while a person chooses, types, errs and tries again`, async () => {
    const { page, dialog, sent, errors } = await open(folder, {
      width,
      answers: [
        { status: 400, json: { code: "inbox_invalid_limits", message: "x" } },
        { status: 503, json: { code: "unavailable", message: "Files is not available." } },
      ],
    });
    try {
      const before = await dialogPlaces(dialog);
      const still = async (at: string) => {
        // a field that takes the focus may scroll the sheet; the boxes are compared where the content stood at first
        await dialog.locator(".k2-dialog-body").evaluate((body) => body.scrollTo(0, 0));
        expect({ at, ...(await dialogPlaces(dialog)) }).toEqual({ at, ...before });
      };
      await card(dialog, "Upload").check();
      await still("upload");
      expect(await status(dialog)).toBe("Uploads never replace existing files.");
      expect(await dialog.getByText("Others put files into it. They do not see a list of the files.").count()).toBe(1);
      await dialog.getByRole("checkbox").check();
      expect(await dialog.getByText("Others put files into it and see the names of uploads.").count()).toBe(1);
      await still("names shown");
      await dialog.getByRole("textbox", { name: "Note" }).fill(Array.from({ length: 12 }, (_, line) => `Line ${line}`).join("\n"));
      await still("a long note");
      // each mistake stands at its field, which has the focus, and nothing is sent
      const file = dialog.getByRole("spinbutton", { name: "Per file up to" });
      const total = dialog.getByRole("spinbutton", { name: "In total up to" });
      const password = dialog.getByLabel("Password");
      for (const [field, value, right, says] of [
        [password, "short", "long enough", "The password needs at least 8 characters."],
        [file, "0", "100", "Enter a number above 0."],
        [file, "", "100", "Enter a number above 0."],
        [file, "99999999999999", "100", "This number is too large."],
        [total, "99", "1024", "Must be at least the limit per file."],
      ] as const) {
        await field.fill(value);
        await create(dialog).click();
        await dialog.getByText(says, { exact: true }).waitFor();
        expect(await field.evaluate((element) => element === document.activeElement)).toBe(true);
        expect(await field.getAttribute("aria-invalid")).toBe("true");
        await still(says);
        await field.fill(right);
        expect(await dialog.getByText(says, { exact: true }).count()).toBe(0);
        await still(`${says} corrected`);
      }
      expect(sent).toEqual([]);
      // what the server refuses: at its field where it has one, else in the foot
      await create(dialog).click();
      await dialog.getByText("Must be at least the limit per file.").waitFor();
      await still("refused limits");
      await create(dialog).click();
      await page.waitForFunction(() => document.querySelector(".k2-dialog-status")?.textContent?.includes("not available"));
      expect(await status(dialog)).toBe("Creating the link failed. Files is not available.");
      await still("server away");
      expect(await password.inputValue()).toBe("long enough");
      await card(dialog, "Download").check();
      await still("download");
      expect(await status(dialog)).toBe("");
      expect(errors.filter((error) => !error.includes("status of"))).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

test("each failure says what did not work and what to do, keeps the input and can be tried again", async () => {
  const { page, dialog, sent } = await open(folder, {
    answers: [
      "offline",
      { status: 403, json: { code: "forbidden", message: "You do not have permission to read this path." } },
      { status: 409, json: { code: "storage_changed", message: "The storage changed. Reload the page." } },
      { json: made },
    ],
  });
  try {
    await dialog.getByRole("textbox", { name: "Name" }).fill("Site photos");
    const said = async (words: string) => {
      await create(dialog).click();
      await page.waitForFunction((text) => document.querySelector(".k2-dialog-status")?.textContent === text, words);
      expect(await dialog.getByRole("textbox", { name: "Name" }).inputValue()).toBe("Site photos");
    };
    await said("Creating the link failed. Try again.");
    await said("Creating a link is not possible because you may not share here. Ask someone who manages this storage.");
    await said("Creating the link failed. The storage changed. Reload the page.");
    await create(dialog).click();
    await dialog.getByText(made.url).waitFor();
    expect(sent.map((body) => body.title)).toEqual(Array(4).fill("Site photos"));
  } finally {
    await page.close();
  }
}, 30_000);

test("the keyboard: the name has the focus first, the arrows choose, Enter goes on and creates, Escape closes", async () => {
  const { page, dialog, sent, errors } = await open();
  const focused = () => page.evaluate(() => (document.activeElement as HTMLInputElement).value || document.activeElement?.textContent);
  try {
    expect(await focused()).toBe("Photos");
    await page.keyboard.press("Shift+Tab");
    expect(await focused()).toBe("download");
    await page.keyboard.press("ArrowRight");
    expect(await card(dialog, "Upload").isChecked()).toBe(true);
    await page.keyboard.press("Enter");
    expect(sent).toEqual([]);
    expect(await focused()).toBe("Photos");
    // a note has lines of its own
    await dialog.getByRole("textbox", { name: "Note" }).focus();
    await page.keyboard.type("One");
    await page.keyboard.press("Enter");
    await page.keyboard.type("two");
    expect(sent).toEqual([]);
    await dialog.getByRole("textbox", { name: "Name" }).press("Enter");
    await dialog.getByText(made.url).waitFor();
    expect(sent[0]).toMatchObject({ kind: "inbox", publicNote: "One\ntwo" });
    expect(await focused()).toBe("Copy link");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(await answer(page)).toBe("shared");
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("opener");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

test("Escape, the X, Cancel and a press beside close it without a link, also with something entered", async () => {
  const { page, dialog, sent } = await open();
  try {
    for (const leave of [
      () => page.keyboard.press("Escape"),
      () => dialog.getByRole("button", { name: "Close" }).click(),
      () => dialog.getByRole("button", { name: "Cancel" }).click(),
      () => page.mouse.click(5, 5),
    ]) {
      if (!(await dialog.count())) {
        await page.evaluate((value) => window.openShare(value), folder);
        await dialog.waitFor();
      }
      await dialog.getByRole("textbox", { name: "Name" }).fill("Something");
      await leave();
      await dialog.waitFor({ state: "detached" });
      expect(await answer(page)).toBeNull();
    }
    expect(sent).toEqual([]);
  } finally {
    await page.close();
  }
}, 30_000);

for (const width of widths)
  test(`${width} px: in a small window the content scrolls and the buttons stay in view`, async () => {
    const { page, dialog } = await open(folder, { width });
    try {
      for (const choice of ["Download", "Upload"]) {
        await card(dialog, choice).check();
        expect(await inSmallWindow(dialog)).toEqual({ buttons: true, end: true });
      }
    } finally {
      await page.close();
    }
  }, 30_000);

for (const lang of ["en", "de"] as const)
  test(`${lang}: the sentence of the upload card changes with the names and keeps the card's height at every width`, async () => {
    const { page, dialog } = await open(folder, { lang });
    try {
      await dialog.getByRole("radio").nth(1).check();
      const sentence = () => dialog.locator(".k2-tile-button").nth(1).innerText();
      for (const width of [320, 340, 360, 375, 390, 412, 430, 600, 768, 1024, 1440]) {
        await page.setViewportSize({ width, height: 844 });
        const [before, words] = [await dialogPlaces(dialog), await sentence()];
        await dialog.getByRole("checkbox").check();
        await dialog.locator(".k2-dialog-body").evaluate((body, top) => body.scrollTo(0, top), before.scrolled);
        expect({ width, ...(await dialogPlaces(dialog)) }).toEqual({ width, ...before });
        expect(await sentence()).not.toBe(words);
        await dialog.getByRole("checkbox").uncheck();
        await dialog.locator(".k2-dialog-body").evaluate((body) => body.scrollTo(0, 0));
      }
    } finally {
      await page.close();
    }
  }, 60_000);

test("only a folder that takes files offers uploads; everything else is shared for download as before", async () => {
  const photo = { path: "Projects/Plan.pdf", directory: false, actions: all };
  for (const [entries, title, sentence] of [
    [[photo], "Share file", "Whoever has it can download the file without an account."],
    [[photo, ...folder.entries], "Share 2 entries", "Whoever has it can download these entries without an account."],
    [
      [{ ...folder.entries[0]!, actions: { ...all, write: false } }],
      "Share folder",
      "Whoever has it reaches the folder without an account, including everything added to it later.",
    ],
  ] as const) {
    const { page, dialog, sent } = await open({ baseId: "base-1", entries, defaultTitle: "Plan" });
    try {
      expect(await dialog.getByRole("heading").first().innerText()).toBe(title);
      expect(await dialog.getByRole("radio").count()).toBe(0);
      expect(await dialog.getByText(sentence).count()).toBe(1);
      await create(dialog).click();
      await dialog.getByText(made.url).waitFor();
      expect(sent).toEqual([{ ...plain, title: "Plan", kind: "download", paths: entries.map((entry) => entry.path), folder: "" }]);
    } finally {
      await page.close();
    }
  }
}, 30_000);
