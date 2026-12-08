import { i18n } from "@k2b/stdlib";
import type { TemplateSummary } from "./summaries";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      title: "Project planning",
      projects: "Projects",
      project: "Project",
      tasks: "Tasks",
      task: "Task",
      dependencies: "Dependencies",
      dependency: "Dependency",
      name: "Name",
      description: "Description",
      status: "Status",
      start: "Start",
      due: "Due date",
      assignee: "Assignee",
      predecessor: "Predecessor",
      successor: "Successor",
      planned: "Planned",
      active: "In progress",
      done: "Done",
      board: "By status",
      calendar: "Task dates",
      all: "All tasks",
      datesRule: "The due date cannot be before the start date.",
      dependencyRule: "A task cannot depend on itself.",
      exampleProject: "Office move",
      exampleDescription: "Plan the shared office move.",
      exampleTask1: "Inspect the new office",
      exampleTask2: "Order desks",
      exampleTask3: "Pack equipment",
      exampleTask4: "Move equipment",
    },
    de: {
      title: "Projektplanung",
      projects: "Projekte",
      project: "Projekt",
      tasks: "Aufgaben",
      task: "Aufgabe",
      dependencies: "Abhängigkeiten",
      dependency: "Abhängigkeit",
      name: "Name",
      description: "Beschreibung",
      status: "Status",
      start: "Start",
      due: "Fällig am",
      assignee: "Zuständig",
      predecessor: "Vorgänger",
      successor: "Nachfolger",
      planned: "Geplant",
      active: "In Arbeit",
      done: "Erledigt",
      board: "Nach Status",
      calendar: "Aufgabentermine",
      all: "Alle Aufgaben",
      datesRule: "Die Fälligkeit darf nicht vor dem Start liegen.",
      dependencyRule: "Eine Aufgabe darf nicht von sich selbst abhängen.",
      exampleProject: "Büroumzug",
      exampleDescription: "Den gemeinsamen Büroumzug planen.",
      exampleTask1: "Neues Büro besichtigen",
      exampleTask2: "Schreibtische bestellen",
      exampleTask3: "Ausstattung verpacken",
      exampleTask4: "Ausstattung umziehen",
    },
  },
});

export const projectTexts = (locale: string) => messages.resolve([locale]).t;

export function projectSummary(locale: string): TemplateSummary {
  const t = projectTexts(locale);
  return {
    id: "projekte",
    code: true,
    title: t.title,
    tables: [t.projects, t.tasks, t.dependencies],
    views: [
      { name: t.board, kind: "tiles" },
      { name: t.calendar, kind: "calendar" },
      { name: t.all, kind: "table" },
    ],
    rules: [t.datesRule, t.dependencyRule],
    examples: [
      { table: t.projects, count: 1 },
      { table: t.tasks, count: 4 },
      { table: t.dependencies, count: 3 },
    ],
    sign: { icon: "folder", color: "violet" },
  };
}
