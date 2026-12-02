import { createSignal, Show } from "solid-js";
import { Button } from "../src/actions/Button";
import { NoticeRow } from "../src/surfaces/NoticeRow";

/** A decision as `ApprovalFrame` draws it: open, its answer running, its review loading, and the short receipt after it. */
export type NoticeRowState = "open" | "busy" | "loading" | "receipt";
export type NoticeRowScene = { label: string; eyebrow: boolean; sentence?: string; start?: NoticeRowState; lines?: boolean };

export function NoticeRowFixture(props: NoticeRowScene & { expose?: (set: (state: NoticeRowState) => void) => void }) {
  const [state, setState] = createSignal<NoticeRowState>(props.start ?? "open");
  props.expose?.(setState);
  return (
    <NoticeRow
      tone="ai"
      icon="ti ti-shield-check"
      reserve={state() === "receipt" ? false : props.lines ? "lines" : true}
      aria-busy={state() === "loading" || state() === "busy" || undefined}
      eyebrow={props.eyebrow ? { label: "Approval · Mail", end: "Expires in 23 hours" } : undefined}
      detail={state() === "receipt" ? "Sent" : "Asks because Mail asks every time here."}
      actions={({ narrow }) => (
        <Show when={state() === "open" || state() === "busy"}>
          <Button size={narrow ? "md" : "sm"} variant={narrow ? "secondary" : "link"} wrap>
            Decline
          </Button>
          <Button size={narrow ? "md" : "sm"} variant="ai" wrap loading={state() === "busy"}>
            {props.label}
          </Button>
        </Show>
      )}
    >
      {state() === "receipt" ? "Question sent." : (props.sentence ?? "Send the question to Mrs Berger?")}
    </NoticeRow>
  );
}
