import { Bar, List, Pane, Row, Tabs } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const orders = [
  { id: "WO-118", customer: "Aaltonen Joinery", due: "today", views: ["Open", "This week", "Urgent"] },
  { id: "WO-121", customer: "Oswald family", due: "Thu", views: ["Open", "This week"] },
  { id: "WO-124", customer: "Dr Lindner", due: "8 Jan", views: ["Open", "Waiting for parts"] },
  { id: "WO-109", customer: "Meadowvale Utilities", due: "2 Dec", views: ["Done", "Warranty"] },
  { id: "WO-105", customer: "Hotel Anker", due: "27 Nov", views: ["Done"] },
];

export default showcase(Tabs, {
  lead: "Switches between views of the same thing.",
  start: { count: true, icon: false, many: false, menu: false, links: false },
  options: [
    { name: "count", label: "Counts" },
    { name: "icon", label: "Icons" },
    { name: "many", label: "Eight views" },
    { name: "menu", label: "Menu at the end" },
    { name: "links", label: "Links to other pages" },
  ],
  variants: {
    Counts: {},
    "Names only": { count: false },
    Icons: { count: false, icon: true },
    "Many views": { many: true },
    "Own menu": { menu: true },
    Links: { count: false, links: true },
  },
  place: "pane",
  height: 260,
  example: (p) => {
    const [view, setView] = createSignal("Open");
    const rows = (name: string) => orders.filter((order) => order.views.includes(name));
    const tab = (label: string, icon: string) => ({
      label,
      icon: p.icon ? icon : undefined,
      count: p.count ? rows(label).length : undefined,
      current: view() === label,
      href: `#${label}`,
      onNavigate: () => void setView(label),
    });
    const more = (label: string) => ({ label, checked: view() === label, onClick: () => setView(label) });
    return (
      <Pane
        label={view()}
        head={
          <Bar
            start={
              <Tabs
                label="Orders"
                items={[
                  tab("Open", "clipboard-list"),
                  tab("This week", "calendar-week"),
                  tab("Done", "circle-check"),
                  ...(p.many
                    ? [
                        tab("Urgent", "alert-circle"),
                        tab("Waiting for parts", "package"),
                        tab("Waiting for the customer", "user"),
                        tab("Without a technician", "user-question"),
                        tab("Without an appointment", "calendar-off"),
                      ]
                    : []),
                  ...(p.menu
                    ? [
                        {
                          label: "More",
                          count: 2,
                          current: view() === "Waiting for parts" || view() === "Warranty",
                          menu: [more("Waiting for parts"), more("Warranty")],
                        },
                      ]
                    : []),
                ]}
                links={
                  p.links
                    ? [
                        { label: "Customers", href: "#customers", endIcon: "arrow-up-right", iconLabel: "opens another page" },
                        { label: "Price list", href: "#prices", endIcon: "arrow-up-right", iconLabel: "opens another page" },
                      ]
                    : undefined
                }
              />
            }
          />
        }
      >
        <List label={view()}>
          {rows(view()).map((order) => (
            <Row lines={[order.customer, order.id]} time={order.due} href={`#${order.id}`} />
          ))}
        </List>
      </Pane>
    );
  },
});
