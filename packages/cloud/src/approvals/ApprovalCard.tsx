import type { ChatDecisionState } from "@k2b/ui";
import { createEffect, createSignal, type JSX, on, onCleanup, onMount, Show } from "solid-js";
import { type ActionCard, type ActionText, actionPlainText } from "../ai/chat/action-card";
import { actionMessages } from "../ai/chat/action-messages";
import type { ActionLine } from "../ai/chat/action-question";
import type { BlockDraftState } from "../blocks/BlockTree";
import type { Block } from "../blocks/schema";
import { ApprovalFrame, type ApprovalFrameStatus } from "./ApprovalFrame";
import { type ChatProposal, ChatProposalContext } from "./chat-proposal";

/**
 * Shared decision and draft state. Chat tools also show the bound proposal in the conversation.
 */
export type ApprovalCardProps = {
  card: ActionCard;
  /** `open` asks; every other state shows the head with the outcome's state and one outcome line. */
  state: ChatDecisionState;
  /** Every line one flow can reach, the current one, and whether this person's accepted answer here led to it. */
  outcome: { lines: Readonly<Record<string, ActionLine>>; current: string; own?: boolean };
  timeZone: string;
  onConfirm: () => void | Promise<void>;
  onDecline: () => void | Promise<void>;
  /** Offers remembering this approval for the chat in its detail dialog. */
  remember?: { website?: boolean; onSelect: () => void | Promise<void> };
  /**
   * Sends a draft's edited fields so Cloud reviews the Action again; resolves `true` once the card shows the new
   * review. Without it, or where the card's draft is not editable, the draft is shown as the approval at once.
   */
  onEditDraft?: (values: Record<string, string>) => Promise<boolean>;
  /** When the open request expires, if Cloud knows it. */
  expiresAt?: string;
  /** Turns the confirming answers off; this reason replaces the asking reason in its place. */
  unavailable?: string;
  /** Turns every answer off until it clears, such as without a connection. */
  waiting?: string;
  chat?: {
    anchorId: string;
    proposal: (props: ChatProposal) => JSX.Element;
    /** The proposal's code could not load; the shared row then asks. */
    failed?: () => boolean;
  };
};

let ActionDetails: typeof import("../ai/chat/action-details")["ActionDetails"];

const confirmIcon = (card: ActionCard): string | undefined => (card.reason.code === "sends" ? "ti ti-send" : undefined);

/** The exact time until `expiresAt`, read once a minute, so the server render and the first browser render agree. */
function useTimeLeft(expiresAt: () => string | undefined) {
  const [now, setNow] = createSignal(Date.now());
  onMount(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    onCleanup(() => clearInterval(timer));
  });
  return () => {
    const at = expiresAt();
    if (!at) return undefined;
    const left = Date.parse(at) - now();
    return Number.isFinite(left) ? Math.max(0, left) : undefined;
  };
}

/** The field values a draft shows, from its blocks. */
const draftValues = (blocks: readonly Block[] | undefined): Record<string, string> => {
  const values: Record<string, string> = {};
  const visit = (block: Block) => {
    if (block.kind === "Section") block.children.forEach(visit);
    if (block.kind === "Draft")
      for (const field of block.fields) values[field.name] = typeof field.value === "string" ? field.value : String(field.value ?? "");
  };
  (blocks ?? []).forEach(visit);
  return values;
};

/** The intent of a draft as one statement: the app's short sentence, ending like a sentence. */
const intent = (card: ActionCard): ActionText => [{ kind: "text", text: /[.!?…]$/.test(card.short) ? card.short : `${card.short}.` }];

export function ApprovalCard(props: ApprovalCardProps): JSX.Element {
  const t = () => actionMessages(props.card.locale);
  const timeLeft = useTimeLeft(() => props.expiresAt);
  const editable = () => Boolean(props.card.draft?.editable && props.onEditDraft);
  // Chat starts with the reviewed content. An edit must go through review again before it can be approved.
  const [editing, setEditing] = createSignal(!props.chat && editable());
  const [values, setValues] = createSignal(draftValues(props.card.view));
  const [sending, setSending] = createSignal(false);
  // A new review, such as the one Cloud returns for the edited draft, brings its own values.
  createEffect(
    on(
      () => props.card.view,
      (view) => setValues(draftValues(view)),
      { defer: true },
    ),
  );
  const meta = () => {
    const left = timeLeft();
    return left === undefined
      ? []
      : [{ icon: "ti ti-clock", text: left < 60_000 ? t().expiresSoon : t().expiresIn({ milliseconds: left }) }];
  };
  /** The head names the kind and the app; while it asks, it also says when the request expires. */
  const head = () => {
    const expires = open() && !editing() ? meta()[0]?.text : undefined;
    return expires ? { expires } : {};
  };
  // A complete proposal that is not inline must be read before it can be approved.
  const [loadedContent, setLoadedContent] = createSignal<string>();
  const unavailable = () =>
    props.unavailable ??
    (props.card.contentRef && loadedContent() !== `${props.card.contentRef.href}:${props.card.contentRef.digest}`
      ? t().fullReviewRequired
      : undefined);
  const reason = () => ({ text: props.waiting ?? (editing() ? t().draftNote : (unavailable() ?? props.card.reason.text)) });
  const currentLine = () => props.outcome.lines[props.outcome.current];
  const open = () => props.state === "open";
  const resultSentence = () => {
    const line = currentLine();
    const text = actionPlainText(line?.text ?? props.card.forms.unknown);
    return line?.detail && !/[.!?…]["“”»«]?\s*$/.test(text) ? `${text}.` : text;
  };
  const status = (): ApprovalFrameStatus | undefined =>
    open()
      ? undefined
      : {
          tone: props.state === "expired" ? "expired" : (currentLine()?.tone ?? "running"),
          label: resultSentence(),
        };
  const resultQuiet = () => (props.state === "expired" ? undefined : currentLine()?.detail);
  const moveOn = async () => {
    if (sending()) return;
    const original = draftValues(props.card.view);
    const changed = Object.keys(values()).some((name) => values()[name] !== original[name]);
    if (!changed || !props.onEditDraft) return void setEditing(false);
    setSending(true);
    const accepted = await props.onEditDraft(values()).catch(() => false);
    setSending(false);
    if (accepted) setEditing(false);
    else if (props.chat && open()) throw new Error("Draft review failed");
  };
  const draft: BlockDraftState = {
    get editable() {
      return editing();
    },
    get values() {
      return values();
    },
    onChange: (name, value) => setValues((current) => ({ ...current, [name]: value })),
  };
  const cancel = () => {
    setValues(draftValues(props.card.view));
    setEditing(false);
  };
  // A decision elsewhere can arrive while a local edit is still open. Receipts show only the stored review.
  createEffect(() => {
    if (props.chat && !open() && editing()) cancel();
  });
  const frame = () => (
    <ApprovalFrame
      locale={props.card.locale}
      state={props.state}
      mode={editing() ? "edit" : "approve"}
      anchorId={props.chat?.anchorId}
      source={props.card.app}
      status={status()}
      own={props.outcome.own}
      sentence={open() ? (editing() ? intent(props.card) : props.card.question) : resultSentence()}
      reason={
        open()
          ? { text: reason().text }
          : {
              text: (
                <>
                  {resultQuiet()}
                  <Show when={currentLine()?.time}>
                    {(time) => (
                      <>
                        {resultQuiet() ? " · " : ""}
                        {time()}
                      </>
                    )}
                  </Show>
                </>
              ),
            }
      }
      quietTitle={
        !open() && typeof resultQuiet() === "string" ? [resultQuiet(), currentLine()?.time].filter(Boolean).join(" · ") : undefined
      }
      alert={currentLine()?.tone === "error" && !open()}
      unavailable={open() && ((!editing() && unavailable()) || sending()) ? reason() : undefined}
      waiting={props.waiting ? reason() : undefined}
      details={
        // A proposal loads its renderer; a decision-only dialog still gets the pure reason, without repeating meta.
        currentLine()?.actions ||
        (props.card.view?.length ?? 0) > 0 ||
        props.card.readMore ||
        props.card.contentRef ||
        props.card.links.length > 0 ||
        (props.card.consequences ?? []).length > 0
          ? {
              label: t().detailsFrom({ app: props.card.app.name }),
              reason: props.card.reason.text,
              load: async () => {
                ActionDetails = (await import("../ai/chat/action-details")).ActionDetails;
              },
              content: () => (
                <>
                  {!open() ? currentLine()?.actions : undefined}
                  <ActionDetails card={props.card} onContentLoaded={setLoadedContent} draft={draft} />
                </>
              ),
            }
          : open() || meta().length > 0
            ? { label: t().detailsFrom({ app: props.card.app.name }), reason: props.card.reason.text, content: null }
            : undefined
      }
      detailsPlacement="quiet"
      secondary={open() ? { label: props.card.decline, onSelect: props.onDecline } : undefined}
      meta={editing() ? [] : meta()}
      head={head()}
      confirm={
        !open()
          ? currentLine()?.action
            ? { ...currentLine()!.action!, filled: currentLine()?.tone === "error" }
            : undefined
          : editing()
            ? { label: `${props.card.confirm.label} …`, icon: confirmIcon(props.card), onSelect: moveOn }
            : { label: props.card.confirm.label, onSelect: props.onConfirm }
      }
      decline={open() ? { label: editing() ? t().discard : props.card.decline, onSelect: props.onDecline } : undefined}
      back={
        open() && !editing() && editable()
          ? {
              label: t().change,
              onSelect: () => {
                setEditing(true);
              },
            }
          : undefined
      }
      remember={
        open() && props.remember
          ? { label: props.remember.website ? t().rememberWebsite : t().remember, onSelect: props.remember.onSelect }
          : undefined
      }
    />
  );
  const chat = props.chat;
  if (!chat) return frame();
  const proposal = (controls: ChatProposal["controls"]) => (
    <chat.proposal card={props.card} draft={draft} cancel={cancel} controls={controls} />
  );
  // Older reviews may contain raw tool input. Keep it behind the existing detail control.
  return (
    <ChatProposalContext.Provider value={() => (props.card.slotValues && !chat.failed?.() ? proposal : undefined)}>
      {frame()}
    </ChatProposalContext.Provider>
  );
}
