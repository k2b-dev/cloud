import { Button, Chat } from "@k2b/ui";
import { createMemo, createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { render } from "solid-js/web";
import { emptyProjection, reduceProjection, visibleMessages } from "../client/projection";
import type { AiTurnBlock, AiWireEvent } from "../protocol";
import { AiChatActionsProvider, createAiChatTimeline } from "./presentation";

/**
 * The live chat timeline for a browser test, folded from wire events like the
 * controller does. `window.emit(event)` applies one event,
 * `window.steer(text)` appends a pending steer as the controller does,
 * `window.reconnect(on)` sets whether the stream reconnects,
 * `window.continued` lists the messages that **Continue** sent,
 * `window.approvals` lists the approval decisions, `window.revoked` the websites a receipt revoked, and
 * `window.forms` lists the values the forms sent, and `window.opened` lists the chat files the timeline opened. Chat files load from `/files?path=`.
 */
const [state, setState] = createStore(emptyProjection());
const [reconnecting, setReconnecting] = createSignal(false);
const continued: string[] = [];
const opened: string[] = [];
const forms: unknown[] = [];
const approvals: unknown[] = [];
const revoked: string[] = [];
const checks: string[] = [];
const shownQuestions: string[] = [];
Object.assign(window, {
  continued,
  checks,
  shownQuestions,
  approvals,
  revoked,
  opened,
  forms,
  reconnect: (on: boolean) => setReconnecting(on),
  emit: (event: AiWireEvent) => setState(reconcile(reduceProjection(state, event), { key: "id", merge: true })),
  steer: (text: string) =>
    setState("activeTurn", "blocks", (blocks): AiTurnBlock[] => [
      ...blocks,
      { id: `steer-request-${blocks.length}`, kind: "steer_message", steerId: String(blocks.length), text, status: "pending" },
    ]),
});

const root = document.createElement("main");
root.style.cssText = "display: flex; flex-direction: column; height: 100dvh; max-width: 48rem; margin: 0 auto;";
document.body.append(root);
render(
  () => (
    <AiChatActionsProvider
      actions={{
        onShowQuestion: (anchor) => void shownQuestions.push(anchor),
        onCheckAction: async (request) => {
          checks.push(request.callId);
          return { state: "done", at: "2026-10-07T10:00:00Z" };
        },
        onContinueTurn: (message) => void continued.push(message),
        onApproval: async (request, input) => void approvals.push({ callId: request.callId, ...input }),
        onRevokeWebsite: async (origin) => void revoked.push(origin),
        onForm: async (_request, _block, values) => {
          forms.push(values);
          return { status: "failed" };
        },
        fileUrl: (path) => `/files?path=${encodeURIComponent(path)}`,
        onOpenFile: (path) => void opened.push(path),
        // A host's decision line as Gustav draws it: sign, sentence, one small secondary action at the end.
        renderCodeDecision: (entry) => (
          <div
            class="harness-decision"
            style="display:grid;grid-template-columns:1rem minmax(0,1fr) auto;align-items:center;gap:.5rem;width:100%"
          >
            <i class="ti ti-circle-check" aria-hidden="true" />
            <p style="margin:0">Jana Probe hat Version {entry.meta?.codeDecision?.number} freigegeben</p>
            <Button type="button" size="sm" variant="secondary">
              Zur Karte
            </Button>
          </div>
        ),
      }}
    >
      {(() => {
        const items = createAiChatTimeline({
          messages: createMemo(() => visibleMessages(state)),
          activeTurn: () => state.activeTurn,
          reconnecting,
        });
        return <Chat.Timeline items={items()} />;
      })()}
    </AiChatActionsProvider>
  ),
  root,
);
