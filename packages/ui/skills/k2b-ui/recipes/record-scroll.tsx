// Recipe: a record whose head scrolls away (`Pane headScrolls`). The tinted head with its facts stands first in the
// column and scrolls with it; once it has gone, its line stays over the pane's top: the sign, the name, the facts that
// fit and the same deeds, and the tabs stick under it; the problem stays in the head. Nothing jumps: the head never
// changes its height. On the phone the head scrolls away whole and no line comes: the way back stays and carries the
// head's deeds at its end, room for two and "…". A deed or a fact the phone does without is not there
// (`Button wideOnly`, `Menu wideOnly`, `RecordFact.wideOnly`), and the app keeps it in its "…" or its foot.
// `paged`: opened from a filtered list of 17, the head pages through it (`RecordHead pager`): "‹ 3 von 17 ›" before the
// deeds, "3 von 17" back to the list, ← and → as well; the line of the head that scrolled away carries it too.
// `way`: the delivery's way under its facts (`RecordHead steps`), across on a wide screen and down on the phone.
import { Button, Facts, Menu, Nav, Pane, RecordHead, Row, Section, Tabs, Text, Workspace } from "@k2b/ui/v2";

const lists = { done: "#4f46e5" };
const stacks = [
  { title: "Stapel 1", state: "Fertig · 14 Artikel · eingestellt 23.11.", lists: ["BR4A", "BR4B", "BR4C", "BR4D"] },
  { title: "Stapel 2", state: "Offen · 11 Artikel · Teil 1", lists: ["BR4E", "BR4F", "BR4G", "BR4H"] },
];

export default function DeliveryRecord(props: { paged?: boolean; way?: boolean }) {
  return (
    <Workspace
      sidebar={
        <Nav
          title="Waren"
          icon="building-warehouse"
          groups={[
            {
              label: "Ware",
              items: [
                { label: "Einlieferungen", icon: "package", current: true, count: 10 },
                { label: "Abrechnen", icon: "calculator", count: 6 },
                { label: "Listen", icon: "list-details", count: 10 },
                { label: "Artikel", icon: "tag" },
              ],
            },
          ]}
        />
      }
    >
      <Pane
        detail
        headScrolls
        label="Einlieferung EL-2611-00038"
        back={{ label: "Einlieferungen", href: "#einlieferungen" }}
        head={
          <RecordHead
            mark={{ icon: "package", color: "#0e7490" }}
            name="Einlieferung EL-2611-00038"
            meta="Erika Brandl · Kundin 10482"
            facts={[
              { label: "Stand", value: "Teilweise im Verkauf" },
              { label: "Voraussichtlich", value: "ca. 612,40 €" },
              { label: "Listen", value: "2 von 3 fertig" },
              // the contract also stands under "Angaben": on the phone the head leaves it out
              { label: "Vertrag", value: <Text href="#vertrag">VT-2610-00012</Text>, wideOnly: true },
            ]}
            steps={
              props.way
                ? {
                    label: "Weg der Einlieferung EL-2611-00038",
                    items: [
                      { label: "Angekommen", meta: "12. Nov.", state: "done" },
                      { label: "Eingestellt", meta: "2 von 3 Listen", state: "partial", share: 2 / 3 },
                      { label: "Ausgelaufen", state: "next" },
                      { label: "Abgerechnet", state: "next" },
                      { label: "Ausgezahlt", state: "next" },
                    ],
                  }
                : undefined
            }
            problem={
              <>
                1 Nummer nicht zuzuordnen: Sie passt zu keiner Liste dieser Kundin. <Text href="#klaeren">Klären</Text>
              </>
            }
            pager={
              props.paged
                ? {
                    index: 3,
                    total: 17,
                    list: { href: "#einlieferungen" },
                    prev: { href: "#EL-2611-00037" },
                    next: { href: "#EL-2611-00039" },
                  }
                : undefined
            }
            // in place, not a made element: the line draws its own copy of the deeds
            actions={
              <>
                <Button icon="printer">Laufzettel</Button>
                <Menu label="Weitere Aktionen" items={[{ label: "Stornieren", icon: "x" }]} />
              </>
            }
            tabs={
              <Tabs
                label="Bereiche"
                items={[
                  { label: "Übersicht", icon: "layout-grid", current: true },
                  { label: "Artikel", icon: "tag", count: 34 },
                  { label: "Abrechnung", icon: "receipt", count: 1 },
                  { label: "Retouren", icon: "arrow-back-up", count: 5 },
                ]}
              />
            }
          />
        }
      >
        {stacks.map((stack) => (
          <Section title={stack.title} count={stack.lists.length} actions={[{ label: "Laufzettel", icon: "printer" }]}>
            {stack.lists.map((name) => (
              <Row mark={{ icon: "list", color: lists.done }} lines={[name, stack.state]} href={`#${name}`} />
            ))}
          </Section>
        ))}
        <Section title="Angaben">
          <Facts
            items={[
              { label: "Abgegeben", value: "Do., 12.11.2026, bei uns" },
              { label: "Vertrag", value: "VT-2610-00012" },
              { label: "Auszahlung", value: "Überweisung" },
              { label: "Übergeben durch", value: "Erika Brandl, kein Bote" },
              { label: "Umfang", value: "2 Stapel, etwa 6 Kartons" },
              { label: "Verkaufswege", value: "eBay-Auktion, eBay Live" },
            ]}
          />
        </Section>
      </Pane>
    </Workspace>
  );
}

export const states = {
  paged: () => <DeliveryRecord paged />,
  way: () => <DeliveryRecord way />,
};
