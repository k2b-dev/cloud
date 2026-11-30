import { type Action, Nav, Workspace } from "@k2b/ui/v2";
import type { JSX } from "solid-js";

/**
 * The places of the base "Werkstatt" in the sidebar, as the mockup draws them (cloud-dev/grids-v2-neu v19), for the
 * browser tests of lane B's screens until the shared v2 frame (`frontend/v2/_frame`, lane A) lands; then the tests
 * render inside that frame instead.
 */
const groups = (current: string) => [
  {
    label: "Annahme",
    items: [
      { label: "Aufträge", icon: "table", count: 128, href: "/app/grids/v2/werkstatt/auftraege", current: current === "auftraege" },
      { label: "Kunden", icon: "table", count: 342, href: "/app/grids/v2/werkstatt/kunden", current: current === "kunden" },
    ],
  },
  {
    label: "Abrechnung",
    items: [
      { label: "Rechnungen", icon: "table", count: 214, href: "/app/grids/v2/werkstatt/rechnungen", current: current === "rechnungen" },
      { label: "Zahlungen", icon: "table", count: 198, href: "/app/grids/v2/werkstatt/zahlungen", current: current === "zahlungen" },
    ],
  },
  {
    label: "Lager und Planung",
    items: [
      {
        label: "Ersatzteile",
        icon: "layout-grid",
        count: 642,
        href: "/app/grids/v2/werkstatt/ersatzteile",
        current: current === "ersatzteile",
      },
      { label: "Termine", icon: "calendar", count: 56, href: "/app/grids/v2/werkstatt/termine", current: current === "termine" },
    ],
  },
  {
    label: "Seiten",
    items: [
      { label: "Rechnung ausstellen", icon: "code", color: "#7c3aed", href: "/app/grids/v2/werkstatt/seiten/rechnung" },
      { label: "Mahnliste", icon: "code", color: "#7c3aed", href: "/app/grids/v2/werkstatt/seiten/mahnliste" },
    ],
  },
];

export default function HarnessFrame(props: { current: string; head?: JSX.Element; primary?: Action; children: JSX.Element }) {
  return (
    <Workspace
      sidebar={<Nav title="Grids" icon="table" groups={groups(props.current)} />}
      sidebarLabel="Breite der Seitenleiste"
      head={props.head}
      primary={props.primary}
    >
      {props.children}
    </Workspace>
  );
}
