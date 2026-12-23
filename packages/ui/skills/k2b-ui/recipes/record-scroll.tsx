// Recipe: a record whose head scrolls away (`Pane headScrolls`). The tinted head with its facts stands first in the
// column and scrolls with it; once it has gone, its line stays over the pane's top: the sign, the name, the facts that
// fit and the same deeds, and the tabs stick under it; the problem stays in the head. Nothing jumps: the head never
// changes its height. On the phone the head scrolls away whole and no line comes: the way back stays and carries the
// head's deeds at its end, room for two and "…". A deed or a fact the phone does without is not there
// (`Button wideOnly`, `Menu wideOnly`, `RecordFact.wideOnly`), and the app keeps it in its "…" or its foot.
// `paged`: opened from a filtered list of 17, the head pages through it (`RecordHead pager`): "‹ 3 of 17 ›" before the
// deeds, "3 of 17" back to the list, ← and → as well; the line of the head that scrolled away carries it too.
// `way`: the service request's progress under its facts (`RecordHead steps`), across on a wide screen and down on the phone.
import { Button, Facts, Menu, Nav, Pane, RecordHead, Row, Section, Tabs, Text, Workspace } from "@k2b/ui/v2";

const lists = { done: "#4f46e5" };
const stacks = [
  { title: "Head office · 14 devices", state: "Installed on 23 Nov", lists: ["Office 101", "Office 102", "Office 103", "Office 104"] },
  { title: "Branch · 11 devices", state: "Installation planned", lists: ["Office 201", "Office 202", "Office 203", "Office 204"] },
];

export default function DeliveryRecord(props: { paged?: boolean; way?: boolean }) {
  return (
    <Workspace
      sidebar={
        <Nav
          title="IT support"
          icon="device-tablet"
          groups={[
            {
              label: "Service",
              items: [
                { label: "Service requests", icon: "package", current: true },
                { label: "Bill", icon: "calculator" },
                { label: "Locations", icon: "list-details" },
                { label: "Devices", href: "/devices", icon: "tag" },
              ],
            },
          ]}
        />
      }
    >
      <Pane
        detail
        headScrolls
        label="Service request SR-2611-00038"
        back={{ label: "Service requests", href: "/service-requests" }}
        head={
          <RecordHead
            mark={{ icon: "package", color: "#0e7490" }}
            name="Service request SR-2611-00038"
            meta="Erika Brandl · IT team"
            facts={[
              { label: "Status", value: "In progress" },
              { label: "Expected", value: "approx. €612.40" },
              { label: "Locations", value: "1 of 2 done" },
              // the contract also stands under "Details": on the phone the head leaves it out
              { label: "Contract", value: <Text href="#contract">CT-2610-00012</Text>, wideOnly: true },
            ]}
            steps={
              props.way
                ? {
                    label: "Progress of service request SR-2611-00038",
                    items: [
                      { label: "Recorded", meta: "12 Nov", state: "done" },
                      { label: "Planned", meta: "1 of 2 locations", state: "partial", share: 1 / 2 },
                      { label: "Installed", state: "next" },
                      { label: "Billed", state: "next" },
                      { label: "Paid", state: "next" },
                    ],
                  }
                : undefined
            }
            problem={
              <>
                One device has no location yet. <Text href="#clarify">Resolve</Text>
              </>
            }
            pager={
              props.paged
                ? {
                    index: 3,
                    total: 17,
                    list: { href: "/service-requests" },
                    prev: { href: "/service-requests/SR-2611-00037" },
                    next: { href: "/service-requests/SR-2611-00039" },
                  }
                : undefined
            }
            // in place, not a made element: the line draws its own copy of the deeds
            actions={
              <>
                <Button icon="printer">Service plan</Button>
                <Menu label="More actions" items={[{ label: "Cancel", icon: "x", href: "?cancel=request" }]} />
              </>
            }
            tabs={
              <Tabs
                label="Sections"
                items={[
                  { label: "Overview", icon: "layout-grid", current: true },
                  { label: "Devices", href: "?view=devices", icon: "tag", count: 25 },
                  { label: "Billing", href: "?view=billing", icon: "receipt", count: 1 },
                  { label: "Questions", href: "?view=questions", icon: "arrow-back-up", count: 5 },
                ]}
              />
            }
          />
        }
      >
        {stacks.map((stack) => (
          <Section title={stack.title} actions={[{ label: "Service plan", icon: "printer" }]}>
            {stack.lists.map((name) => (
              <Row mark={{ icon: "list", color: lists.done }} lines={[name, stack.state]} href={`#${name}`} />
            ))}
          </Section>
        ))}
        <Section title="Details">
          <Facts
            items={[
              { label: "Created", value: "Thu, 12 Nov 2026, in person" },
              { label: "Contract", value: "CT-2610-00012" },
              { label: "Payment method", value: "Bank transfer" },
              { label: "Contact", value: "Erika Brandl, IT team" },
              { label: "Scope", value: "2 locations, 25 devices" },
              { label: "Service locations", value: "Head office, branch" },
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
