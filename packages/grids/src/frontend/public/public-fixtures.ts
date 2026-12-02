import type { FrontendField, UserInputEntry } from "../_components/forms/form-fields";
import type { PublicFormProps } from "../_components/forms/PublicForm";

/** Fixed data from Besucherseiten-Verlauf v2. These are ordinary form configs, also rendered in the SSR fixture. */
export const publicHouse = (worst: boolean) =>
  worst ? "Gemeinschaftswerkstatt Fahrrad- und Lastenradreparatur Nord-Ost Kern & Töchter e. V." : "Werkstatt Kern";
export const fixtureNow = "2026-12-01T20:14:00.000Z";
export function publicFormFixture(
  options: {
    worst?: boolean;
    empty?: boolean;
    errors?: boolean;
    rich?: boolean;
    thanks?: boolean;
    shortChoice?: boolean;
    linked?: boolean;
    /** Number fields with and without a default. */
    numbers?: boolean;
    /** The form after its author changed it: a question gone, one of another type, one renamed, one new. */
    changed?: boolean;
  } = {},
): PublicFormProps {
  const fields: FrontendField[] = [];
  const entries: UserInputEntry[] = [];
  function add(
    id: string,
    name: string,
    type: string,
    value?: unknown,
    entry: Partial<UserInputEntry> = {},
    config: Record<string, unknown> = {},
  ) {
    fields.push({
      id,
      name,
      type,
      config,
      required: entry.required ?? true,
      tableId: "TABLE1",
      position: fields.length,
      description: null,
      deletedAt: null,
      createdAt: "2026-11-27T12:00:00Z",
      updatedAt: "2026-11-27T12:00:00Z",
      presentable: fields.length === 0,
      hideInTable: false,
      defaultValue: null,
      indexed: false,
      uniqueConstraint: false,
    });
    entries.push({ kind: "user_input", fieldId: id, ...entry, ...(!options.empty && value !== undefined ? { defaultValue: value } : {}) });
  }
  const bikes = ["Gazelle Orange C7", "Riese & Müller Load 75", "Anderes Rad", "Cityrad", "Tourenrad"].map((label, index) => ({
    id: `B${index + 1}`,
    label,
  }));
  if (options.worst) {
    add("F1", "Vor- und Nachname der Person, die das Rad abgibt", "text", "Maximiliane Wolkenstein-Oberhausen", { width: "compact" });
    add(
      "F2",
      "E-Mail-Adresse für Rückfragen und die Abholnachricht",
      "text",
      "maximiliane.wolkenstein-oberhausen@quartiersverleih-nordost.example.org",
      { width: "compact" },
    );
    add("F3", "Telefon", "text", undefined, { required: false, width: "compact" });
    add(
      "F4",
      "Fahrradtyp",
      "select",
      ["B1"],
      { width: "compact" },
      {
        options: ["Lastenrad, zweirädrig, mit Elektromotor (Mittelmotor)", "Lastenrad, dreirädrig", "E-Bike", "Fahrrad", "Anhänger"].map(
          (label, index) => ({ id: `B${index + 1}`, label }),
        ),
      },
    );
    add("F5", "Rahmennummer", "text", "WBK-2023-004471-NO", {
      required: false,
      helpText: "Steht meist unter dem Tretlager, eingeschlagen ins Metall.",
    });
    add(
      "F6",
      "Wann können wir dein Fahrrad frühestens abholen, falls die Reparatur länger dauert als geplant?",
      "date",
      "2026-12-05T15:30:00.000Z",
      {},
      { includeTime: true },
    );
    add(
      "F7",
      "Was ist zu tun?",
      "longtext",
      "Hinterradbremse schleift, Motor setzt bei Steigung aus, Kette springt im dritten Gang. Ladekabel liegt bei.",
    );
    add(
      "F8",
      "Welche Teile dürfen wir ohne Rückfrage tauschen?",
      "select",
      ["P1", "P3"],
      { required: false },
      {
        multiple: true,
        options: ["Bremsbeläge und Bremsscheiben", "Schläuche und Mäntel", "Kette und Ritzel", "Licht, Kabel und Stecker"].map(
          (label, index) => ({ id: `P${index + 1}`, label }),
        ),
      },
    );
    add(
      "F9",
      "Kostenrahmen ohne Rückfrage",
      "number",
      "150.00",
      { width: "compact", helpText: "Darüber rufen wir an." },
      { decimalPlaces: 2, unit: "EUR" },
    );
    add("F10", "Anzahl Räder", "number", "2", { width: "compact" }, { decimalPlaces: 0 });
    add(
      "F11",
      "Abholung",
      "select",
      ["P2"],
      {},
      {
        options: [
          "Ich bringe das Rad in die Werkstatt",
          "Bitte im Quartier abholen (dienstags und freitags)",
          "Bitte bei mir zu Hause abholen, 8 € pro Weg",
        ].map((label, index) => ({ id: `P${index + 1}`, label })),
      },
    );
    add("F12", "Hinweise für die Werkstatt", "longtext", undefined, { required: false });
    add(
      "F13",
      "Ich bin einverstanden, dass die Werkstatt mich zu diesem Auftrag per E-Mail oder Telefon kontaktiert.",
      "boolean",
      // the server takes the form only with the tick
      options.thanks ? true : undefined,
    );
  } else {
    add("F1", "Name", "text", "Mia Lindqvist", { width: "compact" });
    add(
      "F2",
      "E-Mail",
      "text",
      options.errors ? "mia.lindqvist@" : "mia.lindqvist@example.org",
      { width: "compact" },
      { regex: "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$" },
    );
    add(
      "F3",
      "Fahrrad",
      "select",
      ["B1"],
      { width: "compact", required: !options.rich },
      { options: options.shortChoice ? bikes.slice(0, 3) : bikes },
    );
    add("F4", "Wunschtermin", "date", undefined, { width: "compact", required: false });
    add("F5", "Was ist zu tun?", "longtext", options.errors ? undefined : "Bremsen hinten quietschen, Rücklicht flackert bei Regen.", {
      helpText: "Je genauer, desto schneller der Termin.",
    });
    add(
      "F7",
      "Abholung",
      "select",
      ["P1"],
      {},
      {
        options: [
          { id: "P1", label: "Ich bringe es vorbei" },
          { id: "P2", label: "Bitte abholen, 8 € pro Weg" },
        ],
      },
    );
    add("F6", "Anzahl Räder", "number", "1", {}, { decimalPlaces: 0 });
    if (options.rich) {
      add("F9", "Abholzeit", "date", undefined, { required: false }, { includeTime: true });
      add("F10", "Beschreibung", "longtext", undefined, { required: false }, { markdown: true });
    }
    if (options.numbers) {
      add("F14", "Fahrleistung", "number", "12.5", {}, { decimalPlaces: 1, unit: "km" });
      add("F15", "Anzahlung", "percent", 20, { required: false });
    }
    if (options.linked) add("F11", "Leihrad", "relation", ["REC001", "REC002"], {}, { targetTableId: "TABLE2" });
  }
  if (options.changed) {
    const at = (id: string) => fields.findIndex((field) => field.id === id);
    fields.splice(at("F5"), 1);
    entries.splice(
      entries.findIndex((entry) => entry.fieldId === "F5"),
      1,
    );
    fields[at("F6")] = { ...fields[at("F6")]!, type: "boolean", config: {} };
    fields[at("F1")] = { ...fields[at("F1")]!, name: "Vor- und Nachname", config: { maxLength: 80 } };
    add("F16", "Rahmennummer", "text");
  }
  return {
    visitor: null,
    recipient: publicHouse(Boolean(options.worst)),
    publicToken: "frm_test",
    fields,
    dateConfig: { locale: "de", timeZone: "Europe/Berlin" },
    // the second linked record is one this visitor may not see
    ...(options.linked ? { relationLabels: { REC001: "Gazelle Orange C7", REC009: "Cargobike, nicht gewählt" } } : {}),
    form: {
      id: "FORM01",
      name: "Auftrag annehmen",
      config: {
        title: options.worst ? "Reparaturauftrag für Lastenräder, E-Bikes und Anhänger aus dem Quartiersverleih" : "Auftrag annehmen",
        description: options.worst
          ? "Für Räder aus dem Verleih Nord-Ost und für private Lastenräder. Wir rufen an, bevor etwas mehr kostet als der Rahmen unten. Abholung im Quartier dienstags und freitags."
          : "Sag uns, was am Rad zu tun ist. Wir melden uns innerhalb eines Werktags.",
        fields: entries,
        validations: [],
      },
    },
  };
}
