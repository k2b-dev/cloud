import { Button, type ConfirmOptions, Dialog, useToast } from "@k2b/ui/v2";
import type { JSX } from "solid-js";
import { showcase } from "../showcase";

/** A button that asks first. Its props are the question, so a changed option changes the open question too. */
const AskButton = (props: ConfirmOptions & { onAgree: () => void; children: JSX.Element }) => {
  const ask = async () => {
    if (await Dialog.confirm(props)) props.onAgree();
  };
  return <Button onClick={ask}>{props.children}</Button>;
};

export default showcase(AskButton, {
  lead: "Asks before something that cannot be undone, and waits for the answer.",
  start: {
    title: "Delete invoice IN-1840?",
    description: "The invoice and its two attachments are deleted for everyone.",
    confirm: "Delete invoice",
    cancel: "",
    danger: true,
    action: "Delete invoice",
    done: "Invoice IN-1840 deleted",
  },
  options: ["title", "description", "confirm", "cancel", "danger"],
  variants: {
    Delete: {},
    "Not destructive": {
      title: "Send 214 invoices?",
      description: "The customers get their invoices by email right away.",
      confirm: "Send invoices",
      danger: false,
      action: "Send invoices",
      done: "214 invoices sent",
    },
    "Own words for no": {
      title: "Discard your draft?",
      description: "The message to Northwind has not been sent.",
      confirm: "Discard draft",
      danger: true,
      cancel: "Keep writing",
      action: "Discard draft",
      done: "Draft discarded",
    },
    "Question only": {
      title: "Leave this project?",
      description: "",
      confirm: "Leave",
      danger: false,
      action: "Leave project",
      done: "You left the project",
    },
  },
  screen: true,
  opens: true,
  height: 340,
  example: (p) => {
    const toast = useToast();
    return (
      <AskButton
        title={p.title}
        description={p.description}
        confirm={p.confirm}
        cancel={p.cancel || undefined}
        danger={p.danger}
        onAgree={() => toast(p.done, { status: "ok" })}
      >
        {p.action}
      </AskButton>
    );
  },
});
