import { expect, test } from "bun:test";
import "../../../../ui/test/solid-ssr-preload";
import { Chat, LocaleProvider } from "@k2b/ui";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { AiActiveTurn } from "../client/projection";
import type { AiStoredMessage } from "../types";
import { truncatedAnswer } from "./stop-notice.test-fixture";

const { createAiChatTimeline, AiChatActionsProvider } = await import("./presentation");

const renderHistory = (messages: AiStoredMessage[], activeTurn: AiActiveTurn | null = null) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(AiChatActionsProvider, {
          actions: { onContinueTurn: () => {}, onRetryMessage: () => {} },
          get children() {
            const timeline = createAiChatTimeline({ messages: () => messages, activeTurn: () => activeTurn });
            return createComponent(Chat.Timeline, {
              get items() {
                return timeline();
              },
            });
          },
        });
      },
    }),
  );

test("reload SSR shows a completed max_tokens answer with the reasoning clause and continue action", () => {
  // The canonical persisted fields, as delivered by the history API; no live events or client state exist here.
  const messages = structuredClone([truncatedAnswer]);
  const html = renderHistory(messages);
  expect(html).toContain("Die Antwort wurde abgeschnitten");
  expect(html).toContain("Das Nachdenken hat den größten Teil davon verbraucht.");
  expect(html).toContain("Weiterschreiben");
  // v12 05: the notice has its sign, says what stays, and continuing is a real button, not a bare text link.
  expect(html).toContain("ti-alert-triangle");
  expect(html).toMatch(/<button[^>]*data-variant="secondary"[^>]*>[\s\S]*?Weiterschreiben/);
  expect(html).not.toContain("max_tokens");
  expect(messages[0]?.loopDoneReason).toBe("stop");
});

test("legacy null-loop messages cannot continue while a turn runs or after a newer message", () => {
  const legacy = { ...truncatedAnswer, loopId: null };
  const active: AiActiveTurn = { turnId: "new", seq: 1, attempt: 1, status: "running", blocks: [], modelId: null };
  expect(renderHistory([legacy], active)).not.toContain("Weiterschreiben");
  const next: AiStoredMessage = { ...legacy, id: "next", seq: 3, message: { role: "user", content: ["Next question"] } };
  expect(renderHistory([legacy, next])).not.toContain("Weiterschreiben");
  expect(renderHistory([legacy])).toContain("Weiterschreiben");
});

test("an answer with no visible text still renders the truncation notice", () => {
  const html = renderHistory([{ ...truncatedAnswer, message: { role: "assistant", content: [], stopReason: "max_tokens" } }]);
  expect(html).toContain("Die Antwort wurde abgeschnitten");
  expect(html).toContain("Das Nachdenken hat den größten Teil davon verbraucht.");
});

test("an automatic review start keeps an early model failure visible without offering another automatic continuation", () => {
  const start: AiStoredMessage = {
    ...truncatedAnswer,
    id: "review-start",
    seq: 1,
    message: { role: "user", content: ["Gustav startet von selbst, einmal."] },
    stopReason: null,
    usage: null,
    meta: {
      codeReviewStart: { codeId: "c_review", versionId: "11111111-1111-4111-8111-111111111111" },
      turnError: { code: "model_unavailable" },
    },
  };
  const html = renderHistory([start]);
  expect(html).toContain("Gustav startet von selbst");
  expect(html).toContain("Der KI-Dienst hat nicht geantwortet.");
  expect(html).not.toContain("Weiterschreiben");
  const truncated = renderHistory([{ ...start, meta: { codeReviewStart: start.meta!.codeReviewStart } }, truncatedAnswer]);
  expect(truncated).toContain("Die Antwort wurde abgeschnitten");
  expect(truncated).not.toContain("Weiterschreiben");
});

test("a turn the person stopped shows only the quiet stopped line, never the abort notice; Cloud's own end keeps it", () => {
  const stopped = renderHistory([
    {
      ...truncatedAnswer,
      message: { role: "assistant", content: [{ type: "text", text: "Teil" }], stopReason: "aborted" },
      stopReason: "aborted",
      loopDoneReason: "aborted",
      usage: null,
    },
  ]);
  expect(stopped).not.toContain("Die Antwort wurde abgebrochen.");
  expect(stopped).not.toContain("Weiterschreiben");
  // Cloud's own end of an answer keeps its notice: here the output limit, with continuing as a button.
  expect(renderHistory([truncatedAnswer])).toContain("Weiterschreiben");
});

test("a stopped automatic review cannot offer to answer an earlier personal message again", () => {
  const prompt: AiStoredMessage = {
    ...truncatedAnswer,
    id: "previous-question",
    loopId: "previous-turn",
    seq: 1,
    message: { role: "user", content: ["Prüfe meine Version."] },
    meta: { turnError: { code: "model_unavailable" } },
  };
  const start: AiStoredMessage = {
    ...truncatedAnswer,
    id: "review-start",
    seq: 2,
    message: { role: "user", content: ["Gustav überarbeitet jetzt Version 5."] },
    meta: { codeReviewStart: { codeId: "c_review", versionId: "11111111-1111-4111-8111-111111111111" } },
  };
  const stopped: AiStoredMessage = {
    ...truncatedAnswer,
    seq: 3,
    message: { role: "assistant", content: [{ type: "text", text: "Ich prüfe die Version." }], stopReason: "interrupted" },
    stopReason: "interrupted",
    loopDoneReason: "aborted",
  };
  expect(renderHistory([prompt, { ...stopped, loopId: prompt.loopId }])).toContain("Neu antworten");
  const review = renderHistory([prompt, start, stopped]);
  expect(review).toContain("Manuell gestoppt");
  expect(review).not.toContain("Neu antworten");
});
test("an automatic budget stop survives reload as a grey pause and offers only explicit continuation", () => {
  const paused: AiStoredMessage = {
    ...truncatedAnswer,
    stopReason: "stop",
    message: { role: "assistant", content: [] },
    meta: { automationTurnStop: { reason: "model_calls" } },
  };
  const html = renderHistory([paused]);
  expect(html).toContain("Die Arbeit pausiert, weil die Grenze für diesen Lauf erreicht ist.");
  expect(html).toContain("Was bis hier steht, bleibt erhalten.");
  // Pause v10: a note from Cloud, grey with the pause sign, never the warning colour or its triangle.
  expect(html).toMatch(
    /class="k2b-notice-card[^"]*ai-turn__notice[^"]*"[^>]*data-tone="neutral"|data-tone="neutral"[^>]*class="[^"]*ai-turn__notice/,
  );
  expect(html).toContain("ti-player-pause");
  expect(html).not.toContain("ti-alert-triangle");
  expect(html).not.toContain('data-tone="warning"');
  expect(html).toMatch(/<button[^>]*data-variant="secondary"[^>]*>[\s\S]*?Weiterarbeiten/);
  expect(html).not.toContain("Mit einer neuen Nachricht geht es weiter.");
  expect(html).not.toContain("code_authoring");
  // Once a newer message follows, the button is gone and one sentence says how the work goes on.
  const next: AiStoredMessage = {
    ...paused,
    id: "next",
    seq: 3,
    loopId: "next-turn",
    message: { role: "user", content: ["Danke"] },
    meta: {},
  };
  const overtaken = renderHistory([paused, next]);
  expect(overtaken).toContain("Was bis hier steht, bleibt erhalten. Mit einer neuen Nachricht geht es weiter.");
  expect(overtaken).not.toContain("Weiterarbeiten");
  expect(overtaken).not.toContain("ti-alert-triangle");
});

test("an answer that Cloud interrupted offers Try again, also when nothing of it was stored yet", () => {
  const question: AiStoredMessage = {
    ...truncatedAnswer,
    id: "question",
    seq: 1,
    message: { role: "user", content: ["Prüfe meine Version."] },
    stopReason: null,
    usage: null,
    loopDoneReason: null,
    meta: {},
  };
  const begun: AiStoredMessage = {
    ...truncatedAnswer,
    seq: 2,
    message: { role: "assistant", content: [{ type: "text", text: "Ich prüfe" }] },
    stopReason: null,
    loopDoneReason: "error",
    meta: { turnError: { code: "interrupted" } },
  };
  for (const history of [[question, begun], [{ ...question, meta: { turnError: { code: "interrupted" as const } } }]]) {
    const html = renderHistory(history);
    expect(html).toContain("Cloud konnte diese Antwort nicht fertigstellen");
    expect(html).toContain("Noch einmal versuchen");
    // Trying again would delete what came after the question, so only the newest answer offers it.
    const later: AiStoredMessage = {
      ...question,
      id: "later",
      seq: 3,
      loopId: "later-turn",
      message: { role: "user", content: ["Und jetzt?"] },
    };
    const answer: AiStoredMessage = { ...truncatedAnswer, id: "later-answer", seq: 4, loopId: "later-turn", stopReason: null };
    for (const after of [[later], [later, answer]]) {
      const older = renderHistory([...history, ...after]);
      expect(older).toContain("Cloud konnte diese Antwort nicht fertigstellen");
      expect(older).not.toContain("Noch einmal versuchen");
    }
    const running: AiActiveTurn = { turnId: "new", seq: 5, attempt: 1, status: "running", blocks: [], modelId: null };
    expect(renderHistory(history, running)).not.toContain("Noch einmal versuchen");
  }
  // A form already ran its action, so its answer is not started again.
  const form = { ...question, meta: { form: { cardId: "card" }, turnError: { code: "interrupted" } } } as unknown as AiStoredMessage;
  expect(renderHistory([form])).not.toContain("Noch einmal versuchen");
  // Another failure keeps its own way out.
  expect(renderHistory([question, { ...begun, meta: { turnError: { code: "model_unavailable" } } }])).not.toContain(
    "Noch einmal versuchen",
  );
});
