import { describe, test } from "bun:test";
import type { Page, Route } from "playwright";
import { hoverInPlace, settled } from "../../../../../../../packages/ui/test/browser";
import { type Device, type Fault, type Request, recordingOf, walk, walksOf } from "../draft-walk.test-fixture";
import { FIXTURE_QUEUE, open, type StoredDraft, until, wide } from "./AssistantV2.browser.test-fixture";
import { FIXTURE_OPEN_ID } from "./assistant-v2.fixture";

const QUOTE = { type: "quote", messageId: "m2", from: "assistant", text: "Ich habe Rechnung und Angebot verglichen." };
const CHAT = "/app/assistant";
const OTHER_CHAT = "Yes001";
const words = (text: string) => [{ type: "text", text }];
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
  const store = (content: unknown[]) => Object.assign(draft, { content, revision: draft.revision + 1 });
  const refuse = (route: Route) => route.fulfill({ status: 409, json: { code: "draft_conflict", message: "Der Entwurf wurde geändert." } });
  const kindOf = (method: string, path: string): Request | undefined => {
    if (method === "PUT" && path.endsWith("/draft")) return "Save";
    if (method !== "POST") return undefined;
    if (path.endsWith("/apply")) return "Insert";
    if (path.endsWith("/turns")) return "Send";
    if (path.endsWith("/files")) return "Upload";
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
          store([]);
        }
        return reply({ turn: { id: "turn9", status: "queued" }, message: null });
      }
      case "Upload":
        return reply({ file: { path: "/Angebot.txt", mediaType: "text/plain", size: 4, version: 1 } });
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
    if (path.endsWith("/queue")) return reply(queue);
    if (path.endsWith("/dictations") && request.method() === "POST") {
      recording = recordingOf(/name="operationId"\r\n\r\n([^\r]+)/.exec(request.postDataBuffer()!.toString("latin1"))![1]!);
      return reply(recording);
    }
    if (path.endsWith("/dictations")) return reply({ items: recording ? [recording] : [], nextCursor: null });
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
  return {
    read: async () => {
      const text = await page.evaluate(() => document.body.innerText);
      return {
        field: await field.inputValue(),
        stored: textOf(draft.content),
        sent: [...server.sent.values()].map(textOf),
        queue: queue.map((entry) => entry.text),
        unsent: [],
        card: text.includes("Der gespeicherte Entwurf wurde geändert."),
        notice: /nicht gespeichert werden|Sendestatus|Nicht angenommen|nicht bestätigt/.test(text),
        recording: (await page.locator(".assistant-dictation-error, .assistant-dictation-ready").count()) > 0,
      };
    },
    field,
    other: async (text, quote) => {
      server.store([...words(text), ...(quote ? [QUOTE] : [])]);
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
    steps: {
      photo: async () => {
        await page
          .locator("input[type=file]")
          .last()
          .setInputFiles([{ name: "Angebot.txt", mimeType: "text/plain", buffer: Buffer.from("Text") }]);
        await page.locator(".k2b-chat-composer__attachment").first().waitFor();
        return true;
      },
      removePhoto: async () => {
        const attachment = page.locator(".k2b-chat-composer__attachment").first();
        await hoverInPlace(attachment);
        await attachment.locator("button").last().click();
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
  for (const { name, steps } of walksOf("computer", [24, 38, 53, 102]))
    test(`every word stays in one place: ${name}`, async () => {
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
