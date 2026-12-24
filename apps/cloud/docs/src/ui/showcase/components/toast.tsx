import { Button, type ToastOptions, useToast } from "@k2b/ui/v2";
import { onMount } from "solid-js";
import { showcase } from "../showcase";

// A toast is a call, not a component: the options are those of the call.
export default showcase((_: ToastOptions) => null, {
  lead: "Says for a moment what just happened, and offers the way back.",
  start: { text: "Archive invoice", message: "Invoice IN-1840 archived", title: "", status: "", offers: "undo", keep: false },
  options: [
    "title",
    { name: "status", values: { "": "None", ok: "ok", bad: "bad" } },
    { name: "offers", values: { none: "Nothing", undo: "undo", retry: "retry", action: "action", link: "Link" } },
    "keep",
  ],
  variants: {
    Undo: {},
    Done: { text: "Copy link", message: "Link copied", status: "ok", offers: "none" },
    Failed: { text: "Send invoice", message: "Invoice IN-1840 was not sent.", status: "bad", offers: "retry" },
    "With title": {
      text: "Match payments",
      title: "2 pairs matched",
      message: "The remaining payment is shown above.",
      status: "ok",
      offers: "undo",
    },
    Link: { text: "Move file", message: "Contract.pdf moved to Northwind", status: "ok", offers: "link" },
    "Stays open": { text: "Send comment", message: "Your comment was not sent.", status: "bad", offers: "retry", keep: true },
  },
  height: 260,
  screen: true,
  example: (p) => {
    const toast = useToast();
    const options: ToastOptions = {
      title: p.title || undefined,
      status: p.status || undefined,
      undo: p.offers === "undo" ? () => toast("Undone") : undefined,
      retry: p.offers === "retry" ? () => toast("Sent", { status: "ok" }) : undefined,
      action:
        p.offers === "action"
          ? { label: "Show", onClick: () => {} }
          : p.offers === "link"
            ? { label: "Open folder", href: "/files/northwind" }
            : undefined,
      keep: p.keep || undefined,
    };
    const report = () => toast(p.message, options);
    onMount(report);
    return <Button onClick={report}>{p.text}</Button>;
  },
});
