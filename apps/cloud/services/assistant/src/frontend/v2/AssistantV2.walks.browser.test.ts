import { describe, test } from "bun:test";
import type { Page, Route } from "playwright";
import { hoverInPlace, settled } from "../../../../../../../packages/ui/test/browser";
import { type Device, type Fault, type Request, recordingOf, type Seen, walk, walksOf, withFiles } from "../draft-walk.test-fixture";
import { withoutText } from "../recording.browser-fixture";
import { FIXTURE_QUEUE, open, type StoredDraft, until, wide } from "./AssistantV2.browser.test-fixture";
import { FIXTURE_OPEN_ID } from "./assistant-v2.fixture";

const QUOTE = { type: "quote", messageId: "m2", from: "assistant", text: "Ich habe Rechnung und Angebot verglichen." };
const CHAT = "/app/assistant";
const OTHER_CHAT = "Yes001";
const words = (text: string) => [{ type: "text", text }];
type Upload = { type: "upload"; id: string; name: string; mediaType: string; size: number };
const uploadsOf = (content: readonly unknown[]) => content.filter((part): part is Upload => (part as { type: string }).type === "upload");
const uploadOf = (name: string, id: string): Upload => ({ type: "upload", id, name, mediaType: "text/plain", size: 4 });
const seenOf = (content: readonly unknown[]) =>
  withFiles(
    textOf(content),
    uploadsOf(content).map(({ name }) => name),
  );
const textOf = (content: readonly unknown[]) =>
  content.map((part) => ((part as { type: string }).type === "text" ? (part as { text: string }).text : "")).join("");

/** What the server holds for the open chat, and the rules by which it takes or refuses a version. */
const serverOf = async (page: Page, draft: StoredDraft, queue: typeof FIXTURE_QUEUE) => {
  const sent = new Map<string, readonly unknown[]>();
  let recording: ReturnType<typeof recordingOf> | undefined;
  let fault: { kind: Fault; request: Request } | undefined;
  let reached = false;
  let release = Promise.withResolvers<void>();
  let open = 0;
  /** The files of the person's drafts, by the ID of their upload. */
  const files = new Map<string, Upload>();
  const store = (content: unknown[]) => {
    for (const file of uploadsOf(content)) files.set(file.id, file);
    return Object.assign(draft, { content, revision: draft.revision + 1 });
  };
  const missing = (route: Route, content: readonly unknown[]) => {
    const names = uploadsOf(content).flatMap((file) => (files.has(file.id) ? [] : [file.name]));
    return names.length
      ? route.fulfill({ status: 400, json: { code: "draft_file_missing", message: `Diese Dateien fehlen: ${names.join(", ")}` } })
      : null;
  };
  const refuse = (route: Route) => route.fulfill({ status: 409, json: { code: "draft_conflict", message: "Der Entwurf wurde geändert." } });
  const kindOf = (method: string, path: string): Request | undefined => {
    if (method === "PUT" && path.endsWith("/draft")) return "Save";
    if (method === "PUT" && path.includes("/draft/files/")) return "Upload";
    if (method !== "POST") return undefined;
    if (path.endsWith("/apply")) return "Insert";
    if (path.endsWith("/turns")) return "Send";
    return path.endsWith("/take-back") ? "TakeBack" : undefined;
  };
  const answer = async (route: Route, reply: (json: unknown) => Promise<void>): Promise<void> => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const current = () => ({ ...draft, updatedAt: null });
    if (path.includes(`/conversations/${OTHER_CHAT}/`))
      return path.endsWith("/draft")
        ? reply({ content: [], revision: 0, updatedAt: null })
        : path.endsWith("/queue")
          ? reply([])
          : route.fallback();
    switch (kindOf(request.method(), path)) {
      case "Save": {
        const { content, expectedRevision } = request.postDataJSON();
        if (JSON.stringify(content) !== JSON.stringify(draft.content)) {
          if (expectedRevision !== draft.revision) return refuse(route);
          const refused = missing(route, content);
          if (refused) return refused;
          store(content);
        }
        return reply(current());
      }
      case "Insert": {
        const { content, expectedRevision } = request.postDataJSON();
        if (recording!.disposition === "applied") return reply({ disposition: "applied", draft: null });
        if (expectedRevision !== draft.revision) return refuse(route);
        const text = [textOf(content), recording!.text].filter(Boolean).join("\n\n");
        store([...words(text), ...content.filter((part: { type: string }) => part.type !== "text")]);
        recording!.disposition = "applied";
        return reply({ disposition: "applied", draft: current() });
      }
      case "Send": {
        const { key, draftRevision } = request.postDataJSON();
        if (!sent.has(key)) {
          if (draftRevision !== draft.revision) return refuse(route);
          sent.set(key, draft.content);
          for (const { id } of uploadsOf(draft.content)) files.delete(id);
          store([]);
        }
        return reply({ turn: { id: "turn9", status: "queued" }, message: null });
      }
      case "Upload": {
        const name = /filename="([^"]+)"/.exec(request.postDataBuffer()!.toString("latin1"))![1]!;
        const file = uploadOf(name, path.split("/").at(-1)!);
        files.set(file.id, file);
        return reply({ file });
      }
      case "TakeBack": {
        const back = queue.shift()!;
        store([
          ...words([textOf(draft.content), back.text].filter(Boolean).join("\n\n")),
          ...draft.content.filter((part) => (part as { type: string }).type !== "text"),
        ]);
        return reply({ draft: current(), content: back.content, missingFiles: [] });
      }
    }
    if (path.endsWith("/draft")) return reply(current());
    if (path.endsWith("/draft/files")) return reply({ files: [...files.values()] });
    if (path.endsWith("/queue")) return reply(queue);
    if (path.endsWith("/dictations") && request.method() === "POST") {
      recording = recordingOf(/name="operationId"\r\n\r\n([^\r]+)/.exec(request.postDataBuffer()!.toString("latin1"))![1]!);
      return reply(withoutText(recording));
    }
    if (path.endsWith("/dictations"))
      return reply({ items: recording?.disposition === "pending" ? [withoutText(recording)] : [], nextCursor: null });
    if (path.endsWith("/dictations/d1")) return reply(recording);
    const asked = /\/sends\/([^/]+)$/.exec(path);
    if (asked) return reply({ sent: sent.has(asked[1]!) ? { turn: null, message: null } : null });
    return route.fallback();
  };
  await page.route("**/api/ai/conversations/**", async (route) => {
    const kind = kindOf(route.request().method(), new URL(route.request().url()).pathname);
    const mode = fault && kind === fault.request ? fault.kind : undefined;
    if (mode) {
      reached = true;
      fault = undefined;
    }
    open++;
    try {
      if (mode === "refuse") return await route.fulfill({ status: 422, json: { message: "Nicht angenommen" } });
      const held = async () => {
        open--;
        await release.promise;
        open++;
      };
      if (mode === "hold") await held();
      await answer(route, async (json) => {
        // What the server says now is what it says later, whatever happens to the draft meanwhile.
        const body = JSON.stringify(json);
        if (mode === "slow") await held();
        if (mode === "lose") return route.abort("failed");
        await route.fulfill({ contentType: "application/json", body });
      });
    } finally {
      open--;
    }
  });
  return {
    sent,
    store,
    quiet: () => until(() => open === 0),
    fault: (kind: Fault, request: Request) => {
      fault = { kind, request };
    },
    reached: () => reached,
    recorded: () => Boolean(recording),
    release: () => {
      release.resolve();
      release = Promise.withResolvers<void>();
    },
  };
};

const computer = (page: Page, draft: StoredDraft, queue: typeof FIXTURE_QUEUE, server: Awaited<ReturnType<typeof serverOf>>): Device => {
  const field = page.locator(".assistant-chat-composer__column textarea").first();
  const press = async (name: string) => {
    const button = page.getByRole("button", { name, exact: true }).first();
    if (!(await button.isVisible()) || !(await button.isEnabled())) return false;
    await button.click();
    return true;
  };
  const settle = async () => {
    // A request can lead to the next one, such as the save of a file after its upload.
    for (let turn = 0; turn < 2; turn++) {
      await page.clock.runFor(100);
      await settled(page);
      await server.quiet();
    }
  };
  const visit = async (chat: string) => {
    await page.evaluate((chat) => {
      history.pushState(null, "", `/app/assistant?conversation=${chat}`);
      dispatchEvent(new PopStateEvent("popstate"));
    }, chat);
    await settle();
    await field.waitFor();
  };
  const read = async (): Promise<Seen> => {
    const text = await page.evaluate(() => document.body.innerText);
    return {
      field: withFiles(
        await field.inputValue(),
        await page
          .locator(".k2b-chat-composer__attachment strong")
          .evaluateAll((names) => names.map((name) => name.getAttribute("title")!)),
      ),
      stored: seenOf(draft.content),
      lost: "",
      sent: [...server.sent.values()].map(seenOf),
      queue: queue.map((entry) => entry.text),
      unsent: [],
      card: text.includes("Der gespeicherte Entwurf wurde geändert."),
      notice: /nicht gespeichert werden|Sendestatus|Nicht angenommen|nicht bestätigt/.test(text),
      recording: (await page.locator(".assistant-dictation-error, .assistant-dictation-ready").count()) > 0,
    };
  };
  return {
    read,
    field,
    other: async (text, { quote, file }) => {
      server.store([...words(text), ...(quote ? [QUOTE] : []), ...(file ? [uploadOf(`${file}.txt`, crypto.randomUUID())] : [])]);
      await page.evaluate((event) => void window.assistantV2DraftChanged(event), {
        type: "ai.draft_changed" as const,
        conversationId: FIXTURE_OPEN_ID,
        revision: draft.revision,
      });
    },
    fault: async (fault, request) => server.fault(fault, request),
    reached: async () => server.reached(),
    release: async () => server.release(),
    wait: async () => {
      await page.clock.runFor(3_000);
      await settle();
    },
    settle,
    attach: async (name) => {
      await page
        .locator("input[type=file]")
        .last()
        .setInputFiles([{ name: `${name}.txt`, mimeType: "text/plain", buffer: Buffer.from("Text") }]);
      await page.locator(`.k2b-chat-composer__attachment strong[title="${name}.txt"]`).waitFor();
    },
    steps: {
      removePhoto: async () => {
        const attachment = page.locator(".k2b-chat-composer__attachment").last();
        // Nobody can change the field while the page asks whether a message arrived.
        if (!(await attachment.count()) || !(await field.isEditable())) return false;
        await hoverInPlace(attachment);
        await attachment.locator("button").last().click();
        return true;
      },
      uploadAgain: () => press("Erneut hochladen"),
      restart: async () => {
        // The computer keeps what it saved, and nothing else.
        const { field: shown, stored } = await read();
        if (shown !== stored) return false;
        await page.reload();
        await settle();
        await field.waitFor();
        return true;
      },
      quote: async () => {
        const own = page.locator('.k2b-chat-message[data-role="user"]').first();
        await hoverInPlace(own);
        await own.getByRole("button", { name: "Mehr" }).click();
        await page.getByRole("menuitem", { name: "Zitieren" }).click();
        await page.locator(".k2b-chat-composer__quote").first().waitFor();
        return true;
      },
      removeQuote: () => press("Zitat entfernen"),
      record: async () => {
        await page.getByRole("button", { name: "Diktieren" }).click();
        await settle();
        await page.locator(".assistant-recording-wave [style]").first().waitFor({ state: "attached" });
        await page.getByRole("button", { name: "Aufnahme stoppen" }).click();
        for (let turn = 0; turn < 20 && !server.recorded(); turn++) await settle();
        return true;
      },
      insert: async () => {
        const problem = page.locator(".assistant-dictation-error").first();
        if (!(await problem.count())) return false;
        await problem.click();
        await page.getByRole("menuitem", { name: "Erneut versuchen" }).click();
        return true;
      },
      send: async () => {
        if (!(await field.isEditable())) return false;
        await field.press("Enter");
        return true;
      },
      again: async () => false,
      confirm: () => press("Sendestatus prüfen"),
      leave: async () => {
        await visit(OTHER_CHAT);
        await visit(FIXTURE_OPEN_ID);
        return true;
      },
      takeBack: async () => {
        const list = page.getByRole("region", { name: "Vorgemerkte Nachrichten" });
        if ((await list.getAttribute("data-open")) === null) await list.locator(".gq-head").click();
        const edit = list.locator(".gq-deed--edit").first();
        if (!(await edit.isEnabled())) return false;
        await edit.click();
        return true;
      },
    },
  };
};

describe("Random walks through the field of a chat on the computer", () => {
  for (const { name, steps } of walksOf("computer", [24, 38, 53, 102], [7, 19, 23, 35, 40, 120, 144]))
    test(`every word and every file stays in one place: ${name}`, async () => {
      const draft: StoredDraft = { content: [], revision: 0 };
      const queue = steps.includes("takeBack") ? [{ ...FIXTURE_QUEUE[0]!, text: "W0x", content: words("W0x") }] : [];
      const { context, page } = await open(wide, CHAT, { draft, queue, recording: steps.includes("record"), clock: true });
      try {
        const server = await serverOf(page, draft, queue);
        await page.clock.pauseAt("2026-11-26T09:31:00.000Z");
        await walk(computer(page, draft, queue, server), steps);
      } finally {
        await context.close();
      }
    }, 60_000);
});
