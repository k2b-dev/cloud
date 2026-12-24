import { Bar, Button, Menu, Pane, RecordHead, Row, Section, Tabs, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(RecordHead, {
  lead: "Shows which record is open, its key facts and what you can do with it.",
  start: { bar: false, name: "Invoice IN-1840", facts: true, steps: false, note: false, tabs: true, pager: false, clampName: false },
  options: [
    "name",
    "facts",
    { name: "steps", label: "Progress" },
    { name: "note", label: "Problem" },
    "tabs",
    { name: "pager", label: "Previous and next" },
    { name: "clampName", label: "Two lines at most" },
  ],
  variants: {
    "With facts": {},
    "Name only": { facts: false, tabs: false },
    "With progress": { steps: true },
    "With a problem": { note: true, tabs: false },
    "From a list": { pager: true, facts: false },
    "In a bar": { bar: true, name: "Leonie Sommer" },
  },
  place: "pane",
  height: 380,
  example: (p) => (
    <Pane
      label={p.name}
      head={
        p.bar ? (
          <Bar
            start={
              <RecordHead
                name={p.name}
                avatar={{ name: "Leonie Sommer" }}
                kinds={["Business"]}
                ids={[{ label: "Customer", value: "C1042", copy: true }]}
              />
            }
            end={<Button icon="pencil">Edit</Button>}
          />
        ) : (
          <RecordHead
            name={p.name}
            clampName={p.clampName}
            mark={{ icon: "receipt", color: "#0e7490" }}
            meta={<Text href="/customers/falk">Falk & Sons</Text>}
            facts={
              p.facts
                ? [
                    { label: "Open", value: "€1,240.00", lead: true },
                    { label: "Due", value: "12 Dec 2026", hint: "in 6 days" },
                    { label: "Status", value: "Sent", status: "warn" },
                  ]
                : undefined
            }
            steps={
              p.steps
                ? {
                    label: "Progress of invoice IN-1840",
                    items: [
                      { label: "Draft", state: "done", meta: "27 Nov" },
                      { label: "Sent", state: "now", meta: "28 Nov" },
                      { label: "Paid", state: "next" },
                    ],
                  }
                : undefined
            }
            note={
              p.note
                ? {
                    tone: "warn",
                    icon: "mail-off",
                    title: "The email did not arrive",
                    text: "Falk & Sons has a new address.",
                    action: { label: "Send again", onClick: () => {} },
                  }
                : undefined
            }
            pager={
              p.pager
                ? {
                    index: 3,
                    total: 17,
                    list: { href: "/invoices" },
                    prev: { href: "/invoices/IN-1839" },
                    next: { href: "/invoices/IN-1841" },
                  }
                : undefined
            }
            actions={
              <>
                <Button icon="download">Download</Button>
                <Menu
                  label="More actions"
                  items={[
                    { label: "Duplicate", icon: "copy", onClick: () => {} },
                    { label: "Cancel invoice", icon: "x", danger: true, onClick: () => {} },
                  ]}
                />
              </>
            }
            tabs={
              p.tabs ? (
                <Tabs
                  label="Invoice"
                  items={[
                    { label: "Overview", current: true },
                    { label: "Payments", count: 1 },
                    { label: "History", count: 4 },
                  ]}
                />
              ) : undefined
            }
          />
        )
      }
    >
      <Section title={p.bar ? "Latest orders" : "Items"} count={2}>
        <Row lines={["Maintenance visit", "2 hours"]} time="€180.00" />
        <Row lines={["Replacement filter", "4 pieces"]} time="€1,060.00" />
      </Section>
    </Pane>
  ),
});
