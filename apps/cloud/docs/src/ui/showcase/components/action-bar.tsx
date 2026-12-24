import { ActionBar, Facts, Section, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(ActionBar, {
  lead: "Keeps the actions for one item in reach while its content scrolls.",
  start: { icons: false, keys: true, more: true, busy: false, disabled: false },
  options: [
    { name: "icons", label: "Icons" },
    { name: "keys", label: "Shortcuts" },
    { name: "more", label: "Third action" },
    { name: "busy", label: "Opening" },
    { name: "disabled", label: "Reply disabled" },
  ],
  variants: {
    Standard: {},
    "Two actions": { more: false, keys: false },
    Busy: { busy: true },
  },
  place: "pane",
  height: 340,
  example: (p) => (
    <>
      <Section title="Offer for the harbour office">
        <Facts
          items={[
            { label: "From", value: "Lea Brandt" },
            { label: "Received", value: "18 Dec 2026, 09:42" },
            { label: "Attachment", value: "Offer 2026-118.pdf" },
          ]}
        />
      </Section>
      <Section title="Message">
        <Text>The offer now includes the shelves for the archive. Delivery is possible from 11 January.</Text>
      </Section>
      <ActionBar
        label="Actions for the message"
        actions={[
          {
            label: "Open in Mail",
            short: "Open",
            icon: p.icons ? "external-link" : undefined,
            keys: p.keys ? "↵" : undefined,
            primary: true,
            busy: p.busy || undefined,
            onClick: () => {},
          },
          {
            label: "Reply",
            icon: p.icons ? "arrow-back-up" : undefined,
            keys: p.keys ? "R" : undefined,
            disabled: p.disabled || undefined,
            onClick: () => {},
          },
          ...(p.more
            ? [{ label: "Copy link", icon: p.icons ? "link" : undefined, keys: p.keys ? "L" : undefined, folds: true, onClick: () => {} }]
            : []),
        ]}
      />
    </>
  ),
});
