import { createMemo } from "solid-js";
import type { SearchItem } from "../api/search/schemas";
import { ApprovalCard } from "../approvals/ApprovalCard";
import { approvalCard } from "../approvals/approval-card";
import type { CapabilityActionReviewData } from "../contracts/capabilities";

export type ResultActionPhase = "open" | "running" | "done" | "failed";

/**
 * Cloud's one approval for an Action a person chose on a search result whose policy asks: the app's review as the card,
 * answered only by a click. Loaded on demand, so the search carries no approval code until an Action asks.
 */
export default function GlobalSearchApproval(props: {
  item: SearchItem;
  label: string;
  review: CapabilityActionReviewData;
  locale: string;
  timeZone: string;
  phase: ResultActionPhase;
  error?: string;
  onConfirm: () => void;
  onDecline: () => void;
}) {
  const card = createMemo(() =>
    approvalCard(
      { sentence: props.label, action: props.label, appName: props.item.appName, appIcon: props.item.appIcon, review: props.review },
      props.locale,
      props.timeZone,
    ),
  );
  return (
    <ApprovalCard
      card={card()}
      state={props.phase === "open" ? "open" : "decided"}
      timeZone={props.timeZone}
      onConfirm={props.onConfirm}
      onDecline={props.onDecline}
      outcome={{
        lines: {
          running: { tone: "running", text: card().forms.running },
          done: { tone: "done", text: card().forms.done },
          failed: {
            tone: "warning",
            icon: "ti ti-alert-triangle",
            text: card().forms.notRun,
            ...(props.error ? { detail: props.error } : {}),
            action: { label: card().confirm.label, onSelect: props.onConfirm },
          },
        },
        current: props.phase === "open" ? "running" : props.phase,
        own: props.phase === "done",
      }}
    />
  );
}
