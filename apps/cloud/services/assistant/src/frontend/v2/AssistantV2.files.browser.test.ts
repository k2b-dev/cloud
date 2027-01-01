import { describe, expect, test } from "bun:test";
import type { AiFileStat, AiRecording } from "@k2b/cloud/ai";
import type { Locator, Page, Route } from "playwright";
import { settled } from "../../../../../../../packages/ui/test/browser";
import { toneFixture } from "../../../../../../../packages/ui/test/tone-fixture";
import { withoutText } from "../recording.browser-fixture";
import { layoutProblems, ORIGIN, open, phone, type StoredDraft, shoot, until, wide } from "./AssistantV2.browser.test-fixture";
import { FIXTURE_OPEN_ID } from "./assistant-v2.fixture";

/** The files that a person attaches in a chat, from the choice of a file until the message. */
const CHAT = "/app/assistant";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const FILES = `**/api/ai/conversations/${FIXTURE_OPEN_ID}/draft/files`;

type Upload = { type: "upload"; id: string; name: string; mediaType: string; size: number };
/** The words of the real server. */
const FULL =
  "In diesem Chat ist nicht genug Platz. Zusammen dürfen seine Dateien 250 MB groß sein. Auch Aufnahmen und nicht gesendete Dateien zählen mit.";
const uploadsIn = (content: readonly unknown[]) => content.filter((part): part is Upload => (part as Upload).type === "upload");
const namesIn = (content: readonly unknown[]) => uploadsIn(content).map(({ name }) => name);
const field = (page: Page) => page.locator(".assistant-chat-composer__column textarea").first();
const attachment = (page: Page, name: string) => page.locator(".k2b-chat-composer__attachment", { hasText: name });
const attach = (page: Page, ...names: string[]) =>
  page
    .locator("input[type=file]")
    .last()
    .setInputFiles(
      names.map((name) =>
        name.endsWith(".png")
          ? { name, mimeType: "image/png", buffer: PNG }
          : { name, mimeType: "text/plain", buffer: Buffer.from(`Inhalt von ${name}`) },
      ),
    );

/** The person's files of drafts on the server. It holds back the file `slow` and refuses the file `refused`. */
const storageOf = async (page: Page, draft: StoredDraft, held: { slow?: string; refused?: string } = {}) => {
  const files = new Map<string, { file: Upload; bytes: Buffer }>();
  const sent: unknown[][] = [];
  const release = Promise.withResolvers<void>();
  await page.route(`${FILES}/*`, async (route) => {
    const form = route.request().postDataBuffer()!.toString("latin1");
    const name = /filename="([^"]+)"/.exec(form)![1]!;
    const mediaType = /Content-Type: (\S+)/i.exec(form)![1]!;
    if (name === held.slow) await release.promise;
    if (name === held.refused) return route.fulfill({ status: 400, json: { code: "BAD_INPUT", message: FULL } });
    const id = new URL(route.request().url()).pathname.split("/").at(-1)!;
    const bytes = mediaType === "image/png" ? PNG : Buffer.from(`Inhalt von ${name}`);
    const file: Upload = { type: "upload", id, name, mediaType, size: bytes.length };
    files.set(id, { file, bytes });
    await route.fulfill({ json: { file } });
  });
  await page.route(`${FILES}/*/content`, (route) => {
    const stored = files.get(new URL(route.request().url()).pathname.split("/").at(-2)!);
    return stored
      ? route.fulfill({ contentType: stored.file.mediaType, body: stored.bytes })
      : route.fulfill({ status: 404, json: { code: "draft_file_missing", message: "Diese Datei gibt es nicht mehr." } });
  });
  await page.route("**/api/ai/conversations/*/turns", (route) => {
    sent.push(draft.content);
    Object.assign(draft, { content: [], revision: draft.revision + 1 });
    return route.fulfill({ json: { turn: { id: "turn9", status: "queued" }, message: null } });
  });
  return { files, sent, held, release: () => release.resolve() };
};

describe("A file that a person attaches", () => {
  for (const view of [wide, phone])
    test(`${view.name}: the field shows which file uploads, which one failed and why, and saves each once it is stored`, async () => {
      const draft: StoredDraft = { content: [], revision: 0 };
      const { context, page } = await open(view, CHAT, { draft });
      try {
        const server = await storageOf(page, draft, { slow: "Etikett.png", refused: "Rechnung.txt" });
        await field(page).fill("Bitte vergleiche die drei Dateien.");
        await attach(page, "Angebot.txt", "Rechnung.txt", "Etikett.png");
        const again = attachment(page, "Rechnung.txt").getByRole("button", { name: "Erneut hochladen" });
        await again.waitFor();
        expect(await attachment(page, "Etikett.png").getByRole("progressbar").getAttribute("aria-label")).toBe(
          "Etikett.png wird hochgeladen",
        );
        await page.getByText(FULL).first().waitFor();
        // The stored file belongs to the draft at once, so every device of the person has it. The others follow.
        await until(() => namesIn(draft.content).length === 1);
        expect(namesIn(draft.content)).toEqual(["Angebot.txt"]);
        await settled(page);
        expect(await layoutProblems(page)).toEqual([]);
        await shoot(page, `${view.name}-uploads`);

        server.held.refused = undefined;
        await again.click();
        await page.getByText(FULL).waitFor({ state: "detached" });
        server.release();
        await until(() => namesIn(draft.content).length === 3);
        expect(namesIn(draft.content)).toEqual(["Angebot.txt", "Rechnung.txt", "Etikett.png"]);
        expect(await page.locator(".k2b-chat-composer__attachment-progress").count()).toBe(0);
        await settled(page);
        await shoot(page, `${view.name}-uploads-finished`);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("attached on the computer, it stands in the field of the phone and goes out from there", async () => {
    const draft: StoredDraft = { content: [], revision: 0 };
    const computer = await open(wide, CHAT, { draft });
    const other = await open(phone, CHAT, { draft });
    try {
      await storageOf(computer.page, draft);
      const { sent } = await storageOf(other.page, draft);
      await field(computer.page).fill("Was steht hier?");
      await attach(computer.page, "Angebot.txt");
      await until(() => namesIn(draft.content).length === 1);
      const [stored] = uploadsIn(draft.content);
      await other.page.evaluate((event) => window.assistantV2DraftChanged(event), {
        type: "ai.draft_changed" as const,
        conversationId: FIXTURE_OPEN_ID,
        revision: draft.revision,
      });
      await attachment(other.page, "Angebot.txt").waitFor();
      expect(await field(other.page).inputValue()).toBe("Was steht hier?");
      await other.page.locator("button.k2b-chat-composer__send:visible").click();
      await until(() => sent.length === 1);
      expect(sent).toEqual([[{ type: "text", text: "Was steht hier?" }, stored]]);
    } finally {
      await Promise.all([computer.context.close(), other.context.close()]);
    }
  }, 60_000);

  test("an upload that ends after the person opened another chat is saved with its own chat", async () => {
    const draft: StoredDraft = { content: [], revision: 0 };
    const { context, page } = await open(wide, `${CHAT}?conversation=${FIXTURE_OPEN_ID}`, { draft });
    try {
      const server = await storageOf(page, draft, { slow: "Angebot.txt" });
      const saves: string[] = [];
      page.on("request", (request) => {
        const [, chat] = /conversations\/(\w+)\/draft$/.exec(new URL(request.url()).pathname) ?? [];
        if (chat && request.method() === "PUT") saves.push(`${chat}: ${namesIn(request.postDataJSON().content)}`);
      });
      await attach(page, "Angebot.txt");
      await attachment(page, "Angebot.txt").getByRole("progressbar").waitFor();
      await page.locator('[data-k2-part="Nav"] a[href$="conversation=Yes001"]').first().click();
      await page.waitForURL(/conversation=Yes001/);
      await attachment(page, "Angebot.txt").waitFor({ state: "detached" });
      server.release();
      await until(() => namesIn(draft.content).length === 1);
      expect(saves.filter((save) => save.includes("Angebot.txt"))).toEqual([`${FIXTURE_OPEN_ID}: Angebot.txt`]);
      expect(page.url()).toContain("conversation=Yes001");
    } finally {
      await context.close();
    }
  }, 60_000);

  test("after a reload its picture and its text can still be seen before the message goes out", async () => {
    const draft: StoredDraft = { content: [], revision: 0 };
    const { context, page } = await open(wide, CHAT, { draft });
    try {
      await storageOf(page, draft);
      await attach(page, "Etikett.png", "Angebot.txt");
      await until(() => namesIn(draft.content).length === 2);
      await page.reload();
      await attachment(page, "Etikett.png").waitFor();
      await page.waitForFunction(
        (path) => {
          const picture = document.querySelector<HTMLImageElement>(".k2b-chat-composer__attachment img");
          return picture?.src.includes(path) && picture.naturalWidth === 1;
        },
        `/draft/files/${uploadsIn(draft.content)[0]!.id}/content`,
      );
      await attachment(page, "Angebot.txt").getByRole("button", { name: "Im Textfeld anzeigen" }).click();
      await page.waitForFunction(() =>
        document.querySelector<HTMLTextAreaElement>(".assistant-chat-composer__column textarea")?.value.includes("Inhalt von Angebot.txt"),
      );
      await until(() => namesIn(draft.content).length === 1);
      expect(namesIn(draft.content)).toEqual(["Etikett.png"]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("opened from Mail with a text, the mail and a file, the field holds all three and sends them", async () => {
    const content = [
      { type: "text", text: "Fasse die E-Mail und ihren Anhang zusammen." },
      { type: "resource", ref: { type: "mail.draft", id: "DrA123" }, title: "Angebot Steinwerk" },
      { type: "upload", id: "0b6f3c5e-7d0a-4a51-9a39-8b0e6f1c2d3e", name: "Angebot.txt", mediaType: "text/plain", size: 22 },
    ];
    const draft: StoredDraft = { content, revision: 1 };
    const { context, page } = await open(wide, `${CHAT}?conversation=${FIXTURE_OPEN_ID}`, { draft });
    try {
      const { sent } = await storageOf(page, draft);
      expect(await field(page).inputValue()).toBe("Fasse die E-Mail und ihren Anhang zusammen.");
      await attachment(page, "Angebot Steinwerk").waitFor();
      await attachment(page, "Angebot.txt").waitFor();
      await page.locator("button.k2b-chat-composer__send:visible").click();
      await until(() => sent.length === 1);
      expect(uploadsIn(sent[0]!)).toEqual([content[2] as Upload]);
      expect(sent[0]).toContainEqual(expect.objectContaining({ type: "resource", ref: { type: "mail.draft", id: "DrA123" } }));
      expect(await page.locator(".k2b-chat-composer__attachment").count()).toBe(0);
    } finally {
      await context.close();
    }
  }, 60_000);
});

/** The list of the chat's files as a tab of its own. */
const LIST = `${CHAT}?conversation=${FIXTURE_OPEN_ID}&workspace=${encodeURIComponent(JSON.stringify(["context", FIXTURE_OPEN_ID, "files"]))}`;
const RECORDING = { id: "Rec001", name: "Aufnahme.wav", mediaType: "audio/wav", size: 48_044 };
/** When they were recorded, in the words of the list. */
const NOW_SPOKEN = "26.11.26, 10:25:00";
const SPOKEN_BEFORE = "25.11.26, 09:15:00";

/** The server of a person who records once. A recording from before the change is a file of the chat. */
const voiceServer = async (page: Page, draft: StoredDraft, voiceRecordings: { recordings: AiRecording[]; files: AiFileStat[] }) => {
  const asked: string[] = [];
  const dictation = { id: RECORDING.id, operationId: "", status: "succeeded", disposition: "pending", text: "Danke dir." };
  const hear = () =>
    page.evaluate((conversationId) => window.assistantV2DraftChanged({ type: "ai.recordings_changed", conversationId }), FIXTURE_OPEN_ID);
  await page.route("**/dictations", (route) => {
    if (route.request().method() !== "POST")
      return route.fulfill({
        json: { items: dictation.operationId && dictation.disposition === "pending" ? [withoutText(dictation)] : [], nextCursor: null },
      });
    dictation.operationId = /name="operationId"\r\n\r\n([^\r]+)/.exec(route.request().postDataBuffer()!.toString("latin1"))![1]!;
    voiceRecordings.recordings.push({ ...RECORDING, recordedAt: "2026-11-26T09:25:00.000Z" });
    return route.fulfill({ json: withoutText(dictation) });
  });
  await page.route(`**/dictations/${RECORDING.id}`, (route) => route.fulfill({ json: dictation }));
  await page.route(`**/dictations/${RECORDING.id}/apply`, (route) => {
    dictation.disposition = "applied";
    Object.assign(draft, { content: [{ type: "text", text: dictation.text }], revision: draft.revision + 1 });
    return route.fulfill({ json: { disposition: "applied", draft: { ...draft, updatedAt: null } } });
  });
  await page.route("**/turns", (route) => {
    Object.assign(draft, { content: [], revision: draft.revision + 1 });
    return route.fulfill({ json: { turn: { id: "turn9", status: "queued" }, message: null } });
  });
  const at = (route: Route) => {
    const url = new URL(route.request().url());
    asked.push(`${route.request().method()} ${url.pathname.split(`${FIXTURE_OPEN_ID}/`)[1]}${decodeURIComponent(url.search)}`);
  };
  const sound = (route: Route) => route.fulfill({ contentType: "audio/wav", body: Buffer.from(toneFixture()) });
  await page.route(`**/recordings/${RECORDING.id}/content`, (route) => {
    at(route);
    return sound(route);
  });
  await page.route(`**/recordings/${RECORDING.id}`, (route) => {
    at(route);
    voiceRecordings.recordings.length = 0;
    return route.fulfill({ json: { deleted: true } });
  });
  await page.route("**/files/content?**", (route) => {
    at(route);
    return sound(route);
  });
  await page.route("**/files?**", (route) => {
    at(route);
    voiceRecordings.files.length = 0;
    return route.fulfill({ json: { deleted: true } });
  });
  return { asked, hear };
};

describe("What a person recorded in a chat", () => {
  for (const view of [wide, phone])
    test(`${view.name}: "Voice recordings" has it before and after the message, to listen to, save and delete`, async () => {
      const draft: StoredDraft = { content: [], revision: 0 };
      const voiceRecordings: { recordings: AiRecording[]; files: AiFileStat[] } = {
        recordings: [],
        files: [
          {
            path: "/dictations/Aufnahme.wav",
            size: 48_044,
            mediaType: "audio/wav",
            origin: "user",
            dictationRecordedAt: "2026-11-25T08:15:00.000Z",
            updatedAt: "2026-11-25T08:15:00.000Z",
            version: 1,
          },
        ],
      };
      // Beside the chat on the computer; on the phone the list takes the place of the chat.
      const beside = view === wide;
      const { context, page, errors } = await open(view, beside ? LIST : CHAT, { draft, recording: true, voiceRecordings });
      const server = await voiceServer(page, draft, voiceRecordings);
      const toggle = page.getByRole("button", { name: /^Sprachaufnahmen/ });
      const group = page.locator(".assistant-sidebar-group", { has: toggle });
      const row = (name: string) => group.locator(".k2b-detail-panel__action-row", { hasText: name });
      const names = () => group.locator(".k2b-detail-panel__action-title").allTextContents();
      const unfold = async () => {
        await toggle.waitFor();
        if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
      };
      const reopenList = async () => {
        await page.goto(`${ORIGIN}${LIST}`);
        await unfold();
      };
      const showList = () => (beside ? unfold() : reopenList());
      const showChat = () => (beside ? Promise.resolve() : page.goto(`${ORIGIN}${CHAT}`).then(() => undefined));
      try {
        await page.getByRole("button", { name: "Diktieren" }).click();
        await page.locator(".assistant-recording-wave [style]").first().waitFor({ state: "attached" });
        await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
        await until(() => draft.revision === 1);
        await server.hear();
        await showList();
        await row(NOW_SPOKEN).waitFor();
        expect(await names()).toEqual([NOW_SPOKEN, SPOKEN_BEFORE]);
        await shoot(page, `${view.name}-voice-recordings-before-sending`);

        await showChat();
        await page.waitForFunction(
          () => document.querySelector<HTMLTextAreaElement>(".assistant-chat-composer__column textarea")?.value === "Danke dir.",
        );
        await page.locator("button.k2b-chat-composer__send:visible").click();
        await until(() => draft.revision === 2);
        await showList();
        await row(NOW_SPOKEN).waitFor();
        expect(await names()).toEqual([NOW_SPOKEN, SPOKEN_BEFORE]);
        expect(await layoutProblems(page)).toEqual([]);
        await settled(page);
        await shoot(page, `${view.name}-voice-recordings-after-sending`);

        // Both kinds can be listened to and saved.
        for (const [name, address] of [
          [NOW_SPOKEN, `recordings/${RECORDING.id}/content`],
          [SPOKEN_BEFORE, "files/content?path=/dictations/Aufnahme.wav"],
        ] as const) {
          await row(name).locator(".k2b-detail-panel__action").click();
          // In a narrow window the file opens as a tab behind the list.
          await page.getByRole("tab", { name }).click();
          const href = `/api/ai/conversations/${FIXTURE_OPEN_ID}/${address}`;
          const addressOf = async (attribute: "src" | "href", of: Locator) => decodeURIComponent((await of.getAttribute(attribute))!);
          const player = page.locator("audio:visible");
          await player.waitFor();
          expect(await addressOf("src", player)).toBe(href);
          await page.waitForFunction(() => [...document.querySelectorAll("audio")].some((audio) => audio.duration > 0));
          const save = page.locator("a[download]:visible", { has: page.locator(".ti-download") });
          expect(await addressOf("href", save)).toBe(href);
          expect(await save.getAttribute("download")).toBe("Aufnahme.wav");
          if (name === NOW_SPOKEN) await shoot(page, `${view.name}-voice-recording-player`);
          // The address keeps the tab in front.
          await page.reload();
          await player.waitFor();
          expect(await addressOf("src", player)).toBe(href);
          await reopenList();
          await row(name).waitFor();
        }

        for (const name of [NOW_SPOKEN, SPOKEN_BEFORE]) {
          await row(name).hover();
          await page.getByRole("button", { name: `${name} löschen` }).click();
          await page.getByRole("dialog").getByRole("button", { name: "Löschen", exact: true }).click();
          await row(name).waitFor({ state: "detached" });
        }
        expect(server.asked.filter((request) => request.startsWith("DELETE"))).toEqual([
          `DELETE recordings/${RECORDING.id}`,
          "DELETE files?path=/dictations/Aufnahme.wav",
        ]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 90_000);
});
