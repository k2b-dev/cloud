// Recipe: a record whose head scrolls away (`Pane headScrolls`). The tinted head with its facts stands first in the
// column and scrolls with it; once it has gone, its line stays over the pane's top: the sign, the name, the facts that
// fit and the same deeds, and the tabs stick under it; the problem stays in the head. Nothing jumps: the head never
// changes its height. On the phone the head scrolls away whole and no line comes: the way back stays and carries the
// head's deeds at its end, room for two and "…". A deed or a fact the phone does without is not there
// (`Button wideOnly`, `Menu wideOnly`, `RecordFact.wideOnly`), and the app keeps it in its "…" or its foot.
// `paged`: opened from a filtered list of 17, the head pages through it (`RecordHead pager`): "‹ 3 von 17 ›" before the
// deeds, "3 von 17" back to the list, ← and → as well; the line of the head that scrolled away carries it too.
// `way`: the service request's progress under its facts (`RecordHead steps`), across on a wide screen and down on the phone.
import { Button, Facts, Menu, Nav, Pane, RecordHead, Row, Section, Tabs, Text, Workspace } from "@k2b/ui/v2";

const lists = { done: "#4f46e5" };
const stacks = [
  { title: "Zentrale · 14 Geräte", state: "Installiert am 23. Nov.", lists: ["Büro 101", "Büro 102", "Büro 103", "Büro 104"] },
  { title: "Außenstelle · 11 Geräte", state: "Installation geplant", lists: ["Büro 201", "Büro 202", "Büro 203", "Büro 204"] },
];

export default function DeliveryRecord(props: { paged?: boolean; way?: boolean }) {
  return (
    <Workspace
      sidebar={
        <Nav
          title="IT-Service"
          icon="device-tablet"
          groups={[
            {
              label: "Service",
              items: [
                { label: "Serviceanfragen", icon: "package", current: true, count: 10 },
                { label: "Abrechnen", icon: "calculator", count: 6 },
                { label: "Standorte", icon: "list-details", count: 10 },
                { label: "Geräte", icon: "tag" },
              ],
            },
          ]}
        />
      }
    >
      <Pane
        detail
        headScrolls
        label="Serviceanfrage SR-2611-00038"
        back={{ label: "Serviceanfragen", href: "#serviceanfragen" }}
        head={
          <RecordHead
            mark={{ icon: "package", color: "#0e7490" }}
            name="Serviceanfrage SR-2611-00038"
            meta="Erika Brandl · IT-Team"
            facts={[
              { label: "Stand", value: "In Bearbeitung" },
              { label: "Voraussichtlich", value: "ca. 612,40 €" },
              { label: "Standorte", value: "1 von 2 fertig" },
              // the contract also stands under "Angaben": on the phone the head leaves it out
              { label: "Vertrag", value: <Text href="#vertrag">VT-2610-00012</Text>, wideOnly: true },
            ]}
            steps={
              props.way
                ? {
                    label: "Weg der Serviceanfrage SR-2611-00038",
                    items: [
                      { label: "Erfasst", meta: "12. Nov.", state: "done" },
                      { label: "Geplant", meta: "1 von 2 Standorten", state: "partial", share: 1 / 2 },
                      { label: "Installiert", state: "next" },
                      { label: "Abgerechnet", state: "next" },
                      { label: "Bezahlt", state: "next" },
                    ],
                  }
                : undefined
            }
            problem={
              <>
                Einem Gerät fehlt noch der Standort. <Text href="#klaeren">Klären</Text>
              </>
            }
            pager={
              props.paged
                ? {
                    index: 3,
                    total: 17,
                    list: { href: "#serviceanfragen" },
                    prev: { href: "#SR-2611-00037" },
                    next: { href: "#SR-2611-00039" },
                  }
                : undefined
            }
            // in place, not a made element: the line draws its own copy of the deeds
            actions={
              <>
                <Button icon="printer">Einsatzplan</Button>
                <Menu label="Weitere Aktionen" items={[{ label: "Stornieren", icon: "x" }]} />
              </>
            }
            tabs={
              <Tabs
                label="Bereiche"
                items={[
                  { label: "Übersicht", icon: "layout-grid", current: true },
                  { label: "Geräte", icon: "tag", count: 25 },
                  { label: "Abrechnung", icon: "receipt", count: 1 },
                  { label: "Rückfragen", icon: "arrow-back-up", count: 5 },
                ]}
              />
            }
          />
        }
      >
        {stacks.map((stack) => (
          <Section title={stack.title} count={stack.lists.length} actions={[{ label: "Einsatzplan", icon: "printer" }]}>
            {stack.lists.map((name) => (
              <Row mark={{ icon: "list", color: lists.done }} lines={[name, stack.state]} href={`#${name}`} />
            ))}
          </Section>
        ))}
        <Section title="Angaben">
          <Facts
            items={[
              { label: "Erstellt", value: "Do., 12.11.2026, bei uns" },
              { label: "Vertrag", value: "VT-2610-00012" },
              { label: "Zahlungsart", value: "Überweisung" },
              { label: "Kontakt", value: "Erika Brandl, IT-Team" },
              { label: "Umfang", value: "2 Standorte, 25 Geräte" },
              { label: "Einsatzorte", value: "Zentrale, Außenstelle" },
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
