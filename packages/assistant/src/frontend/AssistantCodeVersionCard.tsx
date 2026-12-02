import { useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { useAssistantLive } from "./assistant-live";
import {
  type CodeVersionActivation,
  pendingCodeVersionActivation,
  readCodeVersionActivation,
  requestCodeVersionAgain,
  startCodeVersionActivation,
  stopCodeReviewRevision,
  withdrawCodeVersion,
} from "./code-activation";
import { codeVersionCardMessages } from "./code-version-card-messages";
import { type CodeVersionCardAction, type CodeVersionCardActivation, describeCodeVersionCard } from "./code-version-card-state";
import { type CodeVersionCardStore, createCodeVersionCardStore } from "./code-version-card-store";
import { CodeVersionCardView } from "./code-version-card-view";

const POLLS = 90;
const POLL_MS = 1_000;
const RECHECK_MS = 30_000;

/** The stable anchor also survives asking for approval again. */
export const codeVersionCardAnchor = (versionId: string) => `code-version-${versionId}`;

/** One saved version, one calm form; Core remains the authority for review, activation and openable pages. */
export default function AssistantCodeVersionCard(props: {
  codeId: string;
  versionId: string;
  number: number;
  timeZone: string;
  store?: CodeVersionCardStore;
  initialAction?: CodeVersionCardAction["id"];
  onActivated?: () => void;
  onAsk?: (text: string) => void;
  /** Set by the deferred card: the version was already a fixed receipt when the chat first drew it. */
  receipt?: boolean;
}) {
  const locale = useLocale();
  const live = useAssistantLive();
  const t = () => codeVersionCardMessages.resolve([locale()]).t;
  const store = props.store ?? createCodeVersionCardStore(live);
  const [activation, setActivation] = createSignal<CodeVersionCardActivation>({ kind: "idle" });
  const [versionId, setVersionId] = createSignal(props.versionId);
  const [number, setNumber] = createSignal(props.number);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [actionBusy, setActionBusy] = createSignal(false);
  const [withdrew, setWithdrew] = createSignal(false);
  let host: HTMLDivElement | undefined;
  let restorePrimary: (() => void) | undefined;
  let releaseFocus: (() => void) | undefined;
  /** Holds the focus of the control the person used until `restorePrimary`, unless they moved on meanwhile. */
  const holdFocus = () => {
    releaseFocus?.();
    const doc = host?.ownerDocument;
    const origin = doc?.activeElement;
    if (!doc || !(origin instanceof HTMLElement) || !host?.contains(origin)) return;
    const label = origin.textContent;
    let moved = false;
    const focus = (event: FocusEvent) => {
      if (
        event.target instanceof HTMLElement &&
        event.target !== doc.body &&
        event.target !== origin &&
        !(host?.contains(event.target) && event.target.hasAttribute("data-code-version-primary"))
      )
        moved = true;
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Tab") moved = true;
    };
    const pointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-code-version-primary]") || !host?.contains(event.target))
        moved = true;
    };
    const release = () => {
      doc.removeEventListener("focusin", focus);
      doc.removeEventListener("keydown", key);
      doc.removeEventListener("pointerdown", pointer);
      restorePrimary = undefined;
      releaseFocus = undefined;
    };
    releaseFocus = release;
    restorePrimary = () => {
      const active = doc.activeElement;
      release();
      if (
        moved ||
        !(
          active === doc.body ||
          active === origin ||
          (active instanceof Element && host?.contains(active) && active.hasAttribute("data-code-version-primary"))
        )
      )
        return;
      const receipt = host?.querySelector<HTMLElement>(".cloud-approval-frame");
      const primary = host?.querySelector<HTMLElement>("[data-code-version-primary]:not(:disabled)");
      // After a withdrawal the receipt; otherwise the control the person used, which the card may have drawn anew, or the
      // main one that took its place.
      const same = [...(host?.querySelectorAll<HTMLElement>("button:not(:disabled), a") ?? [])].find(
        (control) => control.textContent === label,
      );
      const target = withdrew() ? receipt : (same ?? primary);
      (target ?? receipt)?.focus();
    };
    doc.addEventListener("focusin", focus);
    doc.addEventListener("keydown", key);
    doc.addEventListener("pointerdown", pointer);
  };
  let disposed = false;
  let recheck: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    disposed = true;
    releaseFocus?.();
    clearTimeout(recheck);
  });

  const ref = () => ({ codeId: props.codeId, versionId: versionId() });
  const loaded = () => store.read(ref());
  const load = () => store.refresh(ref());
  createEffect(() => onCleanup(store.retain(ref())));

  // Lost responses resume the same durable attempt, including after a reload.
  let pending = pendingCodeVersionActivation(props.codeId, versionId());
  let activationId = pending.read() ?? crypto.randomUUID();
  const finish = () => {
    pending.write(null);
    activationId = crypto.randomUUID();
  };
  const settle = (status: CodeVersionActivation): boolean => {
    if (disposed) return true;
    if (status.state === "active") {
      props.onActivated?.();
      void load().then((ok) => {
        if (disposed) return;
        const current = loaded();
        const confirmed =
          ok &&
          current &&
          typeof current === "object" &&
          current.preview.running === number() &&
          current.code?.state === "active" &&
          current.code.activeVersionId === versionId();
        if (confirmed) {
          finish();
          setActivation({ kind: "idle" });
        } else setActivation({ kind: "unknown" });
        restorePrimary?.();
      });
      return true;
    }
    if (status.state === "failed" || status.state === "cancelled") {
      finish();
      setActivation({ kind: "failed" });
      restorePrimary?.();
      return true;
    }
    setActivation({ kind: "progress" });
    return false;
  };
  const follow = async () => {
    for (let poll = 0; poll < POLLS && !disposed; poll++) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (disposed) return;
      const read = await readCodeVersionActivation(props.codeId, activationId);
      if (read.ok && settle(read.status)) return;
    }
    if (!disposed) setActivation({ kind: "unknown" });
  };
  const check = async () => {
    clearTimeout(recheck);
    setActivation({ kind: "checking" });
    const read = await readCodeVersionActivation(props.codeId, activationId);
    if (disposed) return;
    if (read.ok) {
      if (!settle(read.status)) await follow();
      return;
    }
    if (read.notFound) {
      pending.write(null);
      setActivation({ kind: "failed" });
      return;
    }
    setActivation({ kind: "unreadable" });
    recheck = setTimeout(() => void check(), RECHECK_MS);
  };
  const start = async () => {
    if (activation().kind === "progress" || activation().kind === "checking" || actionBusy()) return;
    holdFocus();
    setActivation({ kind: "progress" });
    pending.write(activationId);
    const started = await startCodeVersionActivation(props.codeId, versionId(), activationId);
    if (disposed) return;
    if (started.ok) {
      if (!settle(started.status)) await follow();
    } else if (started.definite) {
      finish();
      setActivation({ kind: "failed" });
    } else await check();
    if (activation().kind === "failed") restorePrimary?.();
  };
  const mutate = async (kind: "stop" | "askAgain" | "withdraw") => {
    if (actionBusy() || activation().kind === "progress" || activation().kind === "checking") return;
    holdFocus();
    setActionBusy(true);
    setActionError(null);
    try {
      if (kind === "stop") {
        const answer = await stopCodeReviewRevision(props.codeId, versionId());
        if (!answer) {
          setActionError(t().stopFailed);
          return;
        }
        if (answer.status === "too_late" && answer.submittedNumber) setActionError(t().tooLate({ version: answer.submittedNumber }));
      } else if (kind === "askAgain") {
        const next = await requestCodeVersionAgain(props.codeId, versionId());
        if (!next) {
          setActionError(t().askAgainFailed);
          return;
        }
        pending = pendingCodeVersionActivation(props.codeId, next.id);
        activationId = pending.read() ?? crypto.randomUUID();
        setVersionId(next.id);
        setNumber(next.number);
        setActivation({ kind: "idle" });
      } else if (!(await withdrawCodeVersion(props.codeId, versionId()))) {
        setActionError(t().withdrawFailed);
        return;
      } else setWithdrew(true);
      await load();
    } finally {
      if (!disposed) {
        setActionBusy(false);
        restorePrimary?.();
      }
    }
  };
  const onAction = (action: CodeVersionCardAction["id"]) => {
    if (action === "activate" || action === "retry") void start();
    else if (action === "check") void check();
    else if (action === "load") void load();
    else if (action === "stop" || action === "askAgain" || action === "withdraw") void mutate(action);
    else if (action === "rework" || action === "different") {
      const current = loaded();
      const name = current && typeof current === "object" ? (current.review?.decidedBy?.name ?? null) : null;
      props.onAsk?.(action === "rework" ? t().askRework({ version: number(), name }) : t().askDifferently({ version: number() }));
    }
  };
  onMount(() => {
    if (pending.read()) void check();
    else if (props.initialAction) onAction(props.initialAction);
  });
  const model = createMemo(() =>
    describeCodeVersionCard({
      value: loaded(),
      version: number(),
      versionId: versionId(),
      locale: locale(),
      timeZone: props.timeZone,
      activation: activation(),
      nextRun: null,
      canAsk: Boolean(props.onAsk),
      actionError: actionError(),
      actionBusy: actionBusy(),
    }),
  );
  return (
    <CodeVersionCardView
      ref={(element) => {
        host = element;
      }}
      model={model()}
      anchorId={codeVersionCardAnchor(props.versionId)}
      onAction={onAction}
      receipt={props.receipt || withdrew()}
    />
  );
}
