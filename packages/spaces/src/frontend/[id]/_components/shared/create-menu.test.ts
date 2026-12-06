import { describe, expect, test } from "bun:test";
import type { DropdownAction, DropdownItem, DropdownSection } from "@k2b/ui";
import type { MenuEntry, MenuItem, MenuSection } from "@k2b/ui/v2";
import { MAX_ITEM_TEMPLATES_PER_KIND, type SpaceItemTemplate } from "@/contracts";
import { spaceMessages } from "../../messages";
import { type CreateMenuChoice, createMenuColumns, createMenuEntries, createMenuModel, createMenuPopup, templateHint } from "./create-menu";

const t = spaceMessages.resolve(["de"]).t;
const stamps = { spaceId: "Space1", createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z" };
const template = (id: string, name: string, patch: Partial<SpaceItemTemplate> = {}): SpaceItemTemplate => ({
  ...stamps,
  id,
  kind: "task",
  name,
  icon: null,
  title: name,
  description: null,
  priority: null,
  tags: [],
  assignees: [],
  assignCreator: false,
  checklist: [],
  estimatedDurationMinutes: null,
  location: null,
  url: null,
  allDay: false,
  durationMinutes: null,
  timeOfDay: null,
  dateRule: { type: "none" },
  ...patch,
});
const weekly = template("Tpl001", "Wochenbericht", {
  icon: "ti ti-report",
  checklist: ["a", "b", "c"],
  dateRule: { type: "weekdays", weekdays: ["FR"] },
});
const complaint = template("Tpl002", "Reklamation", {
  priority: "high",
  tags: [{ id: "Tag001", spaceId: "Space1", name: "Kunde", color: "#e11d48" }],
  dateRule: { type: "offset", days: 2 },
});
const visit = template("Tpl003", "Kundentermin", { kind: "event", timeOfDay: "10:00", durationMinutes: 60, location: "Halle 2" });

const labels = (items: readonly DropdownItem[]) =>
  items.map((item) => ("items" in item ? { [item.sectionLabel ?? ""]: item.items.map((entry) => entry.label) } : item.label));
const model = (kind: "task" | "event" | "calendar", templates: SpaceItemTemplate[], chosen: CreateMenuChoice[] = []) =>
  createMenuModel({ kind, templates, shortcuts: true, t, locale: "de", choose: (choice) => chosen.push(choice) });

const v2Labels = (entries: readonly MenuEntry[]) =>
  entries.map((entry) =>
    entry === "separator" ? entry : "title" in entry ? { [entry.title]: entry.items.map((item) => item.label) } : entry.label,
  );

describe("the v2 + menu", () => {
  for (const kind of ["task", "event", "calendar"] as const) {
    test(`${kind}: keeps blank entries, template sections, hints and create flows`, () => {
      const chosen: CreateMenuChoice[] = [];
      const entries = createMenuEntries({
        kind,
        templates: [weekly, visit],
        shortcuts: true,
        t,
        locale: "de",
        choose: (choice) => chosen.push(choice),
      });
      expect(v2Labels(entries)).toEqual(
        kind === "calendar"
          ? [
              "Leerer Termin",
              "Leere Aufgabe mit Frist",
              { Terminvorlagen: ["Kundentermin"] },
              { Aufgabenvorlagen: ["Wochenbericht"] },
              "Vorlage erstellen …",
            ]
          : [
              kind === "event" ? "Leerer Termin" : "Leere Aufgabe",
              { Vorlagen: [kind === "event" ? "Kundentermin" : "Wochenbericht"] },
              "Vorlage erstellen …",
            ],
      );
      const first = entries[0] as MenuItem;
      // keycaps, drawn by the menu (space-screen.browser.test.ts reads them)
      expect(typeof first.keys === "object" && typeof first.keys.Caps).toBe("function");
      first.onClick?.();
      const section = entries.find((entry): entry is MenuSection => entry !== "separator" && "title" in entry)!;
      expect(section.items[0]!.icon).toBe(kind === "task" ? "report" : "calendar-event");
      expect(section.items[0]!.meta).toBeTruthy();
      section.items[0]!.onClick?.();
      (entries.at(-1) as MenuItem).onClick?.();
      expect(chosen).toEqual([
        { type: "blank", kind: kind === "task" ? "task" : "event" },
        { type: "template", template: kind === "task" ? weekly : visit },
        { type: "create-template", kind: kind === "task" ? "task" : "event" },
      ]);
    });
  }

  test("in columns: New holds the blank entries and Create template, each part has its sign and the hints stand under the names", () => {
    const entries = createMenuEntries({
      kind: "calendar",
      templates: [weekly, visit],
      shortcuts: true,
      columns: true,
      t,
      locale: "de",
      choose: () => {},
    });
    expect(v2Labels(entries)).toEqual([
      { Neu: ["Leerer Termin", "Leere Aufgabe mit Frist", "Vorlage erstellen …"] },
      { Terminvorlagen: ["Kundentermin"] },
      { Aufgabenvorlagen: ["Wochenbericht"] },
    ]);
    const sections = entries as MenuSection[];
    expect(sections.map((section) => section.icon)).toEqual(["plus", "calendar-event", "checkbox"]);
    expect(sections[1]!.items[0]!.description).toBeTruthy();
    expect(sections[1]!.items[0]!.meta).toBeUndefined();
    expect(createMenuColumns(entries)).toBe(3);
    expect(
      createMenuColumns(createMenuEntries({ kind: "task", templates: [weekly], columns: true, t, locale: "de", choose: () => {} })),
    ).toBe(2);
    // without templates it stays one short list
    const plain = createMenuEntries({ kind: "task", templates: [], columns: true, t, locale: "de", choose: () => {} });
    expect(v2Labels(plain)).toEqual(["Leere Aufgabe", "Vorlage erstellen …"]);
    expect(createMenuColumns(plain)).toBeUndefined();
  });

  test("the template limit disables creation and keeps its explanation", () => {
    const templates = Array.from({ length: MAX_ITEM_TEMPLATES_PER_KIND }, (_, index) => template(`Tpl${index}`, `Template ${index}`));
    const entries = createMenuEntries({ kind: "task", templates, t, locale: "de", choose: () => {} });
    const last = entries.at(-1) as MenuItem;
    expect(last.disabled).toBe(true);
    expect(last.meta).toBe(t.createMenuLimit({ count: MAX_ITEM_TEMPLATES_PER_KIND }));
    expect((entries[0] as MenuItem).meta).toBeUndefined();
  });
});

describe("the + menu", () => {
  test("offers blank first, then the kind's templates, then Create template", () => {
    const chosen: CreateMenuChoice[] = [];
    const { items, search, label } = model("task", [weekly, complaint, visit], chosen);
    expect(label).toBe("Neue Aufgabe");
    expect(labels(items)).toEqual(["Leere Aufgabe", { Vorlagen: ["Wochenbericht", "Reklamation"] }, "Vorlage erstellen …"]);
    expect(search).toBeUndefined();
    (items[0] as DropdownAction).action?.();
    ((items[1] as DropdownSection).items[0] as DropdownAction).action?.();
    (items[2] as DropdownAction).action?.();
    expect(chosen).toEqual([
      { type: "blank", kind: "task" },
      { type: "template", template: weekly },
      { type: "create-template", kind: "task" },
    ]);
  });

  test("the calendar offers both blanks and both kinds of templates, events first", () => {
    const { items, label } = model("calendar", [weekly, visit]);
    expect(label).toBe("Neu im Kalender");
    expect(labels(items)).toEqual([
      "Leerer Termin",
      "Leere Aufgabe mit Frist",
      { Terminvorlagen: ["Kundentermin"] },
      { Aufgabenvorlagen: ["Wochenbericht"] },
      "Vorlage erstellen …",
    ]);
  });

  test("without templates, Create template says what templates do", () => {
    const { items } = model("task", []);
    expect(labels(items)).toEqual(["Leere Aufgabe", "Vorlage erstellen …"]);
    expect((items[1] as DropdownAction).description).toBe("Vorlagen füllen Titel, Tags, Checkliste und Datum vor.");
  });

  test("at the limit, Create template is disabled and says why", () => {
    const full = Array.from({ length: MAX_ITEM_TEMPLATES_PER_KIND }, (_, index) =>
      template(`T${String(index).padStart(5, "0")}`, `T${index}`),
    );
    const create = model("task", full).items.at(-1) as DropdownAction;
    expect(create.disabled).toBe(true);
    expect(create.description).toBe(`Ein Space hat höchstens ${MAX_ITEM_TEMPLATES_PER_KIND} Vorlagen je Art.`);
  });

  test("templates show their icon and what they fill in", () => {
    const rows = (model("task", [weekly, complaint]).items[1] as DropdownSection).items as DropdownAction[];
    expect(rows.map((row) => [row.icon, row.description])).toEqual([
      ["ti ti-report", "nächster Fr · Checkliste 3"],
      ["ti ti-checkbox", "+2 Tage · Hoch · Kunde"],
    ]);
    expect(templateHint(visit, t, "de")).toBe("60 Min · 10:00 · Ort Halle 2");
  });

  test("from eight templates on, a search finds them and a query without a match becomes the title", () => {
    const many = ["Inventur", "Tourenplan", "Rechnung prüfen", "Onboarding", "Angebot einholen", "Urlaubsübergabe"].map((name, index) =>
      template(`Tpl1${index}0`, name),
    );
    const chosen: CreateMenuChoice[] = [];
    const { search } = model("task", [weekly, complaint, ...many], chosen);
    expect(search?.label).toBe("Vorlage suchen");
    expect(labels(search!.filter!("rek"))).toEqual([{ Vorlagen: ["Reklamation"] }, { "Ohne Vorlage": ["Leere Aufgabe „rek“"] }]);
    expect(search!.status!("rek", 2)).toBe("1 Vorlage passt");
    const none = search!.filter!("Palette tauschen");
    expect(labels(none)).toEqual(["Leere Aufgabe „Palette tauschen“"]);
    expect((none[0] as DropdownAction).description).toBe("Keine Vorlage passt · Enter legt mit diesem Titel an");
    (none[0] as DropdownAction).action?.();
    expect(chosen).toEqual([{ type: "blank", kind: "task", title: "Palette tauschen" }]);
    expect(search!.status!("Palette tauschen", 1)).toBe("Keine Vorlage passt");
    expect(createMenuPopup("task", [weekly, complaint, ...many])).toBe("dialog");
    expect(createMenuPopup("event", [weekly, complaint, ...many])).toBe("menu");
  });
});
