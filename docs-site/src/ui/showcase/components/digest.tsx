import { Chip, Digest, Facts, Row, Section, Text } from "@k2b/ui/v2";
import { showcase } from "../showcase";

export default showcase(Digest, {
  lead: "Sums up the latest entries or changes in a few short sentences.",
  start: { show: "entries", timeline: false, links: true, detail: false },
  options: [
    { name: "show", label: "Content", values: { entries: "Dated entries", activity: "Activity", rows: "Rows" } },
    { name: "links", label: "Open a page" },
    "timeline",
    { name: "detail", label: "Details to open" },
  ],
  variants: {
    "Dated entries": {},
    Activity: { show: "activity" },
    Timeline: { show: "activity", timeline: true },
    "With details": { show: "activity", detail: true },
    Rows: { show: "rows" },
  },
  place: "pane",
  height: 270,
  example: (p) => (
    <Section title={p.show === "entries" ? "Latest orders" : "Latest activity"} measure>
      {p.show === "entries" ? (
        <Digest
          label="Latest orders"
          items={[
            {
              icon: "package",
              color: "#c2410c",
              date: "3 Dec",
              title: "Order 418",
              state: { icon: "truck", label: "On its way" },
              text: (
                <>
                  Arrives <Text weight="strong">tomorrow</Text> before noon.
                </>
              ),
              href: p.links ? "/orders/418" : undefined,
            },
            {
              icon: "package",
              color: "#c2410c",
              date: "26 Nov",
              title: "Order 409",
              state: { icon: "alert-triangle", label: "Late", tone: "warn" },
              text: "The supplier has 4 of 12 lamps in stock.",
              href: p.links ? "/orders/409" : undefined,
            },
            {
              icon: "package",
              color: "#c2410c",
              date: "14 Nov",
              title: "Order 397",
              state: { icon: "check", label: "Paid", tone: "ok" },
              text: "Delivered in two parcels.",
              href: p.links ? "/orders/397" : undefined,
            },
          ]}
        />
      ) : p.show === "activity" ? (
        <Digest
          label="Latest activity"
          timeline={p.timeline}
          activity={[
            {
              id: "a3",
              person: { name: "Lea Brandt" },
              actor: "Lea Brandt",
              text: (
                <>
                  Changed the delivery address of <Text weight="strong">order 418</Text>
                </>
              ),
              time: "10:42",
              detail: p.detail
                ? () => (
                    <Facts
                      items={[
                        { label: "Before", value: "12 Harbour Street" },
                        { label: "Now", value: "3 Mill Lane" },
                      ]}
                    />
                  )
                : undefined,
            },
            {
              id: "a2",
              icon: "mail",
              actor: null,
              text: "Sent the order confirmation",
              time: "Yesterday, 16:05",
              tag: <Chip>Email</Chip>,
            },
            {
              id: "a1",
              person: { name: "Jonas Roth" },
              actor: "Jonas Roth",
              text: (
                <>
                  Created <Text weight="strong">order 418</Text>
                </>
              ),
              time: "Yesterday, 15:58",
              href: p.links && !p.detail ? "/orders/418" : undefined,
            },
          ]}
        />
      ) : (
        <Digest label="Latest activity">
          <Row icon="phone" lines={["Call with Lea Brandt", "She wants the lamps delivered to Mill Lane."]} time="10:30" />
          <Row icon="note" lines={["Note by Jonas Roth", "The stairs need four more lamps."]} time="Yesterday" />
        </Digest>
      )}
    </Section>
  ),
});
