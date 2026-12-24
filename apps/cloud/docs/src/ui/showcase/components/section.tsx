import { Empty, Illustration, Loading, Row, Section } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Section, {
  lead: "Groups what belongs to one topic under a title.",
  start: { title: "Open invoices", content: "rows", count: true, meta: false, summary: false, actions: "one", more: true, fold: "no" },
  options: [
    "title",
    { name: "content", values: { rows: "Rows", empty: "Empty", loading: "Loading" } },
    "count",
    { name: "meta", label: "Note" },
    { name: "summary", label: "Summary" },
    { name: "actions", values: { none: "None", one: "One", two: "Two" } },
    { name: "more", label: "Link to all" },
    { name: "fold", label: "Folds", values: { no: "No", open: "Open", closed: "Closed" } },
  ],
  variants: {
    Standard: {},
    "Title only": { count: false, actions: "none", more: false },
    "Two actions": { actions: "two", more: false },
    "With a summary": { summary: true, meta: true, actions: "none" },
    "Folded away": { fold: "closed", actions: "none" },
    Empty: { content: "empty", actions: "none", more: false },
    Loading: { content: "loading", more: false },
  },
  place: "pane",
  height: 290,
  example: (p) => {
    const [open, setOpen] = createSignal(p.fold !== "closed");
    return (
      <Section
        title={p.title}
        count={p.count && p.content === "rows" ? 3 : undefined}
        meta={p.meta ? "December" : undefined}
        summary={p.summary ? "€2,219.50 in total. One invoice is overdue." : undefined}
        actions={
          p.actions === "none"
            ? undefined
            : p.actions === "one"
              ? [{ label: "New invoice", icon: "plus", onClick: () => {} }]
              : [
                  { label: "Export", icon: "download", onClick: () => {} },
                  { label: "New invoice", icon: "plus", onClick: () => {} },
                ]
        }
        more={p.more ? { label: "All invoices", href: "/invoices" } : undefined}
        open={p.fold === "no" ? undefined : open()}
        onOpenChange={p.fold === "no" ? undefined : setOpen}
      >
        {p.content === "loading" ? (
          <Loading rows={3} lines={2} />
        ) : p.content === "empty" ? (
          <Empty
            illustration={<Illustration name="welcome" />}
            text="No open invoices."
            action={{ label: "New invoice", icon: "plus", onClick: () => {} }}
          />
        ) : (
          <>
            <Row icon="receipt" lines={["Falk & Sons", "IN-1840 · due 12 Dec"]} time="€1,240.00" href="/invoices/IN-1840" />
            <Row icon="receipt" lines={["Haus am Park", "IN-1835 · due 20 Dec"]} time="€907.50" href="/invoices/IN-1835" />
            <Row icon="receipt" lines={["Henrik Vogel", "IN-1838 · due 16 Dec"]} time="€72.00" href="/invoices/IN-1838" />
          </>
        )}
      </Section>
    );
  },
});
