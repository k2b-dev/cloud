import { Section, Tiles } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const people = [{ name: "Lea Brandt" }, { name: "Jonas Roth" }, { name: "Mira Solberg" }, { name: "Clara Vogel" }];

export default showcase(Tiles, {
  lead: "Shows things as cards with what matters about each at a glance.",
  start: { content: "projects", stats: true, people: true, trend: true, create: true },
  options: [
    { name: "content", values: { projects: "Projects", previews: "With a preview", start: "Ways to start" } },
    { name: "stats", label: "Figures" },
    { name: "people", label: "People" },
    { name: "trend", label: "History" },
    { name: "create", label: "Card for a new one" },
  ],
  variants: {
    Projects: {},
    "Names only": { stats: false, people: false, trend: false, create: false },
    "With a preview": { content: "previews" },
    "Ways to start": { content: "start" },
  },
  place: "pane",
  height: 280,
  example: (p) =>
    p.content === "projects" ? (
      <Section title="Projects">
        <Tiles
          label="Projects"
          variant="card"
          items={[
            {
              icon: "tool",
              color: "#c2410c",
              title: "Harbour office",
              meta: "Shelves, desks and lighting",
              href: "/projects/harbour",
              stats: p.stats
                ? [
                    { icon: "checkbox", label: "12 tasks" },
                    { label: "2 overdue", status: "warn" },
                  ]
                : undefined,
              people: p.people ? people : undefined,
              foot: p.people ? "Lea · 2 min ago" : undefined,
              trend: p.trend
                ? { values: [12, 22, 16, 28, 20, 34, 41], label: "Harbour office: up from 12 to 41 changes in 7 days" }
                : undefined,
            },
            {
              icon: "tools-kitchen-2",
              color: "#0e7490",
              title: "School kitchen",
              meta: "Fronts and worktops",
              href: "/projects/kitchen",
              stats: p.stats
                ? [
                    { icon: "checkbox", label: "8 tasks" },
                    { label: "1 approval", yours: true },
                  ]
                : undefined,
              people: p.people ? people.slice(1, 3) : undefined,
              foot: p.people ? "Jonas · yesterday" : undefined,
              trend: p.trend
                ? { values: [30, 28, 33, 21, 18, 9, 12], label: "School kitchen: 9 to 33 changes a day, 12 today" }
                : undefined,
            },
          ]}
          create={p.create ? { title: "New project", meta: "Start blank or from a template", onClick: () => {} } : undefined}
        />
      </Section>
    ) : p.content === "previews" ? (
      <Section title="Templates">
        <Tiles
          label="Templates"
          variant="card"
          items={[
            {
              icon: "table",
              color: "#047857",
              title: "Inventory",
              meta: "A table of items",
              onOpen: () => {},
              preview: {
                table: {
                  columns: ["Item", { label: "Stock", align: "end" }],
                  rows: [
                    ["Desk lamp", "14"],
                    ["Oak shelf", "6"],
                    ["Hinges", "120"],
                  ],
                },
              },
            },
            {
              icon: "file-text",
              color: "#2563eb",
              title: "Minutes",
              meta: "A page with an agenda",
              onOpen: () => {},
              preview: { page: { title: "Weekly meeting", text: "Who was there, what we decided and who does what by when." } },
            },
          ]}
        />
      </Section>
    ) : (
      <Section title="Start a notebook">
        <Tiles
          label="Start a notebook"
          variant="card"
          perRow={3}
          items={[
            { icon: "file", title: "Blank", meta: "An empty page", onOpen: () => {}, preview: { icon: "file" } },
            { icon: "upload", title: "Import", meta: "From Markdown", onOpen: () => {}, preview: { icon: "upload" } },
            { icon: "template", title: "Template", meta: "Six to choose from", onOpen: () => {}, preview: { icon: "template" } },
          ]}
        />
      </Section>
    ),
});
