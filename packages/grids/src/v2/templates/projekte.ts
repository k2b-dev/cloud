import type { BaseTemplate } from "./model";
import { projectSummary, projectTexts } from "./projekte-texts";

export function projectsTemplate(locale: string): BaseTemplate {
  const t = projectTexts(locale);
  return {
    id: "projekte",
    sign: projectSummary(locale).sign,
    schema: {
      version: 1,
      tables: [
        {
          name: "projekte",
          label: t.projects,
          record: t.project,
          fields: [
            { name: "name", label: t.name, type: "text", maxLength: 200, required: true },
            { name: "beschreibung", label: t.description, type: "longtext" },
          ],
          rules: { search: ["name"] },
        },
        {
          name: "aufgaben",
          label: t.tasks,
          record: t.task,
          fields: [
            { name: "name", label: t.name, type: "text", maxLength: 200, required: true },
            { name: "projekt", label: t.project, type: "reference", table: "projekte", required: true },
            {
              name: "status",
              label: t.status,
              type: "select",
              options: [t.planned, t.active, t.done],
              colors: { [t.planned]: "zinc", [t.active]: "blue", [t.done]: "emerald" },
              required: true,
            },
            { name: "start", label: t.start, type: "date" },
            { name: "faellig", label: t.due, type: "date" },
            { name: "zustaendig", label: t.assignee, type: "person" },
          ],
          rules: {
            search: ["name"],
            checks: [
              {
                name: "faellig",
                when: {
                  op: "or",
                  args: [
                    { op: "empty", ref: "start" },
                    { op: "empty", ref: "faellig" },
                    { op: "gte", args: [{ ref: "faellig" }, { ref: "start" }] },
                  ],
                },
                message: t.datesRule,
              },
            ],
          },
        },
        {
          name: "abhaengigkeiten",
          label: t.dependencies,
          record: t.dependency,
          fields: [
            { name: "name", label: t.name, type: "text", maxLength: 200 },
            { name: "vorgaenger", label: t.predecessor, type: "reference", table: "aufgaben", required: true },
            { name: "nachfolger", label: t.successor, type: "reference", table: "aufgaben", required: true },
          ],
          rules: {},
        },
      ],
    },
    displays: [
      {
        table: "projekte",
        value: {
          title: "name",
          facts: [],
          tiles: { picture: null, fields: [], choice: null, sum: null },
          calendar: { start: null, end: null, color: null },
        },
      },
      {
        table: "aufgaben",
        value: {
          title: "name",
          facts: ["projekt", "faellig", "zustaendig"],
          tiles: { picture: null, fields: ["projekt", "faellig", "zustaendig"], choice: "status", sum: null },
          calendar: { start: "start", end: "faellig", color: "status" },
        },
      },
      {
        table: "abhaengigkeiten",
        value: {
          title: "name",
          facts: ["vorgaenger", "nachfolger"],
          tiles: { picture: null, fields: ["vorgaenger", "nachfolger"], choice: null, sum: null },
          calendar: { start: null, end: null, color: null },
        },
      },
    ],
    views: [
      { table: "aufgaben", name: t.board, kind: "tiles", config: { query: "group=status" } },
      { table: "aufgaben", name: t.calendar, kind: "calendar", config: {} },
      {
        table: "aufgaben",
        name: t.all,
        kind: "table",
        config: { columns: ["name", "projekt", "status", "start", "faellig", "zustaendig"] },
      },
    ],
    examples: [
      { key: "project", table: "projekte", values: { name: t.exampleProject, beschreibung: t.exampleDescription } },
      ...[t.exampleTask1, t.exampleTask2, t.exampleTask3, t.exampleTask4].map((name, i) => ({
        key: `task${i}`,
        table: "aufgaben",
        values: {
          name,
          projekt: { record: "project" },
          status: [t.done, t.active, t.planned, t.planned][i]!,
          start: `2026-12-${String(7 + i).padStart(2, "0")}`,
          faellig: `2026-12-${String(8 + i).padStart(2, "0")}`,
        },
      })),
      ...[0, 1, 2].map((i) => ({
        key: `dependency${i}`,
        table: "abhaengigkeiten",
        values: { name: `${t.dependency} ${i + 1}`, vorgaenger: { record: `task${i}` }, nachfolger: { record: `task${i + 1}` } },
      })),
    ],
  };
}
