import { createMemo } from "solid-js";
import { ApprovalCard } from "../approvals/ApprovalCard";
import { approvalCard } from "../approvals/approval-card";
import type { ViewFormApprovalProps } from "./forms";

/**
 * Cloud's one approval for the Action a form sends, when its policy asks: the app's review as the card, answered only
 * by a click. Loaded on demand, so a view carries no approval code until a form asks.
 */
export default function FormApproval(props: ViewFormApprovalProps) {
  const card = createMemo(() =>
    approvalCard(
      {
        sentence: props.review.label,
        action: props.review.label,
        appName: props.review.appName,
        appIcon: props.review.appIcon,
        review: props.review.review,
      },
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
        },
        current: props.phase === "open" ? "running" : props.phase,
        own: props.phase === "done",
      }}
    />
  );
}
