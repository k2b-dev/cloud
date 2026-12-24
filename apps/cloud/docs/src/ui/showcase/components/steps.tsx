import { Steps } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Steps, {
  lead: "Shows how far something has come, such as an order on its way to the customer.",
  start: { show: "order", state: "now", meta: true, href: false, vertical: false },
  options: [
    { name: "show", label: "Content", values: { order: "Order", run: "Workflow run" } },
    {
      name: "state",
      label: "Current step",
      values: { now: "Running", partial: "Partly done", late: "Late", ended: "Ended", done: "Done" },
    },
    { name: "meta", label: "Second line" },
    { name: "href", label: "Link" },
    "vertical",
  ],
  variants: {
    "In progress": {},
    "Partly done": { state: "partial" },
    Late: { state: "late" },
    Ended: { state: "ended" },
    "All done": { state: "done" },
    Vertical: { vertical: true },
    "Failed run": { show: "run", vertical: true },
  },
  place: "card",
  height: 260,
  example: (p) => (
    <Steps
      label={p.show === "run" ? "Run of the workflow Send invoices" : "Progress of order 418"}
      vertical={p.vertical}
      items={
        p.show === "run"
          ? [
              { label: "Create PDF files", state: "done", meta: "2.3 s" },
              { label: "Send emails", state: "failed", meta: "The mail server did not answer" },
              { label: "Archive", state: "skipped" },
            ]
          : p.state === "ended"
            ? [
                { label: "Packed", state: "done", meta: p.meta ? "4 Dec" : undefined },
                { label: "Cancelled", state: "ended", reason: "By the customer on 5 Dec" },
              ]
            : [
                { label: "Packed", state: "done", meta: p.meta ? "4 Dec" : undefined },
                p.state === "partial"
                  ? { label: "In transit", state: "partial", share: 12 / 30, meta: "12 of 30 items" }
                  : p.state === "late"
                    ? { label: "In transit", state: "late", reason: "3 days overdue" }
                    : p.state === "done"
                      ? { label: "In transit", state: "done", meta: p.meta ? "5 Dec" : undefined }
                      : {
                          label: "In transit",
                          state: "now",
                          meta: p.href ? "Tracking 7204" : p.meta ? "Since 5 Dec" : undefined,
                          href: p.href ? "/tracking/7204" : undefined,
                        },
                p.state === "done"
                  ? { label: "Delivered", state: "done", meta: p.meta ? "7 Dec" : undefined }
                  : { label: "Delivered", state: "next" },
              ]
      }
    />
  ),
});
