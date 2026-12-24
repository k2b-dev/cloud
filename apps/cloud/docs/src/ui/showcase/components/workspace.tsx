import { Bar, Button, Facts, List, Nav, navRail, Pane, pageAccent, Row, Section, Tabs, Text, Workspace } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { showcase } from "../showcase";

type Project = { id: string; team: string; name: string; lead: string; due: string; archived?: boolean };

const projects: Project[] = [
  { id: "website", team: "Design", name: "Website relaunch", lead: "Mira Solberg", due: "12 Jan" },
  { id: "stand", team: "Design", name: "Trade fair stand", lead: "Felix Thal", due: "3 Feb" },
  { id: "guidelines", team: "Design", name: "Brand guidelines", lead: "Mira Solberg", due: "20 Feb" },
  { id: "icons", team: "Design", name: "Icon set", lead: "Sami Yilmaz", due: "8 Oct", archived: true },
  { id: "api", team: "Engineering", name: "Public API", lead: "Jonas Kern", due: "18 Jan" },
  { id: "search", team: "Engineering", name: "Faster search", lead: "Lea Brandt", due: "30 Jan" },
  { id: "import", team: "Engineering", name: "Data import", lead: "Jonas Kern", due: "2 Nov", archived: true },
  { id: "newsletter", team: "Marketing", name: "Spring newsletter", lead: "Clara Roth", due: "1 Mar" },
];
const teams = [
  { name: "Design", icon: "palette" },
  { name: "Engineering", icon: "code" },
  { name: "Marketing", icon: "speakerphone" },
];
const create = { label: "New project", icon: "plus", onClick: () => {} };

export default showcase(Workspace, {
  lead: "The frame of a screen: the app's places in a sidebar, a head, and the columns below.",
  start: { selected: true, sidebar: true, rail: false, sidebarCollapsed: false, head: true, primary: true, accent: "" },
  options: [
    { name: "selected", label: "Project open" },
    "sidebar",
    { name: "rail", label: "Can narrow to a rail" },
    { name: "sidebarCollapsed", label: "Starts as a rail" },
    { name: "head", label: "Head with views" },
    { name: "primary", label: "Main action" },
    { name: "accent", values: { "": "App", "#0f766e": "Teal", "#be185d": "Pink" } },
  ],
  variants: {
    "List and detail": {},
    "Nothing open": { selected: false },
    "Icon rail": { rail: true, sidebarCollapsed: true },
    "Without a head": { head: false },
    "Without a sidebar": { sidebar: false },
    "Own accent": { accent: "#be185d" },
  },
  place: "screen",
  height: 440,
  example: (p) => {
    const [team, setTeam] = createSignal("Design");
    const [archived, setArchived] = createSignal(false);
    const [open, setOpen] = createSignal<string | undefined>(p.selected ? "website" : undefined);
    const inTeam = (name: string) => projects.filter((project) => project.team === name);
    const rows = () => inTeam(team()).filter((project) => !!project.archived === archived());
    const project = () => rows().find((project) => project.id === open());
    const show = (name: string) => {
      setTeam(name);
      setOpen(undefined);
    };
    const view = (archive: boolean) => {
      setArchived(archive);
      setOpen(undefined);
    };
    return (
      <Workspace
        detail
        collapsible={p.rail && navRail}
        sidebarCollapsed={p.sidebarCollapsed}
        accent={p.accent ? pageAccent(p.accent) : undefined}
        primary={p.primary ? create : undefined}
        sidebar={
          p.sidebar && (
            <Nav
              title="Projects"
              icon="briefcase"
              primary={p.primary ? create : undefined}
              groups={[
                {
                  label: "Teams",
                  items: teams.map(({ name, icon }) => ({
                    label: name,
                    icon,
                    count: inTeam(name).length,
                    current: team() === name,
                    href: `#${name}`,
                    onNavigate: () => show(name),
                  })),
                },
              ]}
            />
          )
        }
        head={
          p.head && (
            <Bar
              start={
                <Tabs
                  label="Views"
                  items={[
                    { label: "Active", current: !archived(), href: "#active", onNavigate: () => view(false) },
                    { label: "Archived", current: archived(), href: "#archived", onNavigate: () => view(true) },
                  ]}
                />
              }
            />
          )
        }
      >
        <Pane.Split>
          <Pane label="Projects" width={{ min: 280, default: 340 }}>
            <List label="Projects">
              {rows().map((row) => (
                <Row
                  lines={[row.name, row.lead]}
                  time={row.due}
                  current={row.id === open()}
                  href={`#${row.id}`}
                  onNavigate={() => void setOpen(row.id)}
                />
              ))}
            </List>
          </Pane>
          <Show when={project()}>
            {(shown) => (
              <Pane
                detail
                label={shown().name}
                back={{ label: "Projects", href: "#", onNavigate: () => void setOpen(undefined) }}
                head={
                  <Bar
                    start={<Text type="lead">{shown().name}</Text>}
                    end={<Button variant="ghost" icon="x" label="Close" onClick={() => setOpen(undefined)} closes />}
                  />
                }
              >
                <Section title="Details">
                  <Facts
                    items={[
                      { label: "Lead", value: shown().lead },
                      { label: "Team", value: shown().team },
                      { label: "Due", value: shown().due },
                    ]}
                  />
                </Section>
              </Pane>
            )}
          </Show>
        </Pane.Split>
      </Workspace>
    );
  },
});
