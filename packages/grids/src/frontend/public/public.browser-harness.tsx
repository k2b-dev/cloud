import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { appColorStyle } from "../../../../../tests/fixtures/app-color";
import { PublicDocumentShare } from "./documents/[token]/PublicDocumentShare";
import { PublicFormScreen, PublicFormUnavailable } from "./forms/[token]/PublicFormScreen";

/**
 * The public document share and the public form for a browser test: the document inside the Empfang column the test
 * drew on the server with the real `MinimalLayout reception`, the form inside the v2 scope MinimalLayout gives it
 * (`main.k2-ui`). The data is invented in the mockup's world (Werkstatt Kern); `?worst` asks for long and unbreakable
 * names, `?today` for a link on its last day.
 */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const search = new URLSearchParams(location.search);
const worst = search.has("worst");
const today = search.has("today");
const rich = search.has("rich");
const org = {
  name: worst ? "Fahrradwerkstatt Kern & Solberg – Reparatur, Verleih und Ersatzteile" : "Werkstatt Kern",
  logo: "/branding/logo",
};
const field = (
  id: string,
  name: string,
  type: string,
  position: number,
  extra: { required?: boolean; config?: Record<string, unknown> } = {},
) => ({
  id,
  tableId: "TABLE1",
  name,
  type,
  config: extra.config ?? {},
  required: extra.required ?? false,
  description: null,
  deletedAt: null,
  createdAt: "2026-09-14T12:00:00Z",
  updatedAt: "2026-09-14T12:00:00Z",
  position,
  presentable: position === 0,
  hideInTable: false,
  defaultValue: null,
  indexed: false,
  uniqueConstraint: false,
});
const bikes = [
  { id: "B1", label: "Gazelle Orange C7" },
  { id: "B2", label: "Riese & Müller Load 75" },
  { id: "B3", label: "Anderes Rad" },
];
const fields = [
  field("F1", worst ? "Name-der-anfragenden-Person-oder-Abteilung-mit-Kostenstelle" : "Name", "text", 0, { required: true }),
  field("F2", "E-Mail", "text", 1, { required: true }),
  field("F3", "Fahrrad", "select", 2, { config: { options: bikes } }),
  field("F4", "Wunschtermin", "date", 3),
  field("F5", "Was ist zu tun?", "longtext", 4),
  field("F6", "Anzahl Räder", "number", 5, { config: { decimalPlaces: 0 } }),
  ...(rich ? [field("F7", "Abholung", "datetime", 6), field("F8", "Beschreibung", "longtext", 7, { config: { markdown: true } })] : []),
];
const entries = [
  { kind: "user_input" as const, fieldId: "F1", width: "compact" as const },
  { kind: "user_input" as const, fieldId: "F2", width: "compact" as const },
  { kind: "user_input" as const, fieldId: "F3", width: "compact" as const },
  { kind: "user_input" as const, fieldId: "F4", width: "compact" as const },
  { kind: "user_input" as const, fieldId: "F5", helpText: "Je genauer, desto schneller der Termin." },
  { kind: "user_input" as const, fieldId: "F6", width: "compact" as const },
  ...(rich
    ? [
        { kind: "user_input" as const, fieldId: "F7" },
        { kind: "user_input" as const, fieldId: "F8" },
      ]
    : []),
];

render(
  () => (
    <LocaleProvider locale="de">
      {location.pathname.includes("/documents/gone") ? (
        // the shared document is the content of the Empfang column the test's server drew around `#root`
        // (`MinimalLayout reception`, with the plate, the wash and the footer)
        <PublicDocumentShare />
      ) : location.pathname.includes("/documents/") ? (
        <PublicDocumentShare
          document={{
            filename: worst ? "Rechnung-2026-11-0042-Werkstatt-Nordhausen-Ersatzteile-Druckluftanlage-final-v3.pdf" : "RE-2026-0182.pdf",
            kind: "PDF",
            size: "84 KB",
            issued: "Fr., 27.11.2026",
            validUntil: today ? "Sa., 28.11." : "Mi., 02.12.",
            left: today ? "noch bis 18:00" : "noch 4 Tage",
            endsToday: today,
            downloadHref: "/share/grids/documents/gdl_test/download",
          }}
        />
      ) : (
        /* the app's colour, as the layout sets it for Grids (accent #008f4c) */
        <main class="k2-ui minimal-layout-main" style={`--app-accent:#008f4c;${appColorStyle("#008f4c")}`}>
          {location.pathname.includes("/forms/gone") ? (
            <PublicFormUnavailable
              org={org}
              title="Dieses Formular nimmt keine Antworten mehr an"
              text="Frag die Person, die dir den Link geschickt hat, ob es ein neues gibt."
            />
          ) : (
            <PublicFormScreen
              org={org}
              publicToken="frm_test"
              form={{
                id: "FORM01",
                name: "Auftrag annehmen",
                config: {
                  title: worst ? "Auftrag-für-Reparatur-Wartung-und-Inspektion-von-Lastenrädern-der-Werkstatt-Nord" : "Auftrag annehmen",
                  description: "Sag uns, was am Rad zu tun ist. Wir melden uns innerhalb eines Werktags.",
                  successMessage: "Wir melden uns innerhalb eines Werktags unter der E-Mail-Adresse, die du angegeben hast.",
                  redirectUrl: search.has("redirect") ? "/answer-received" : undefined,
                  fields: entries,
                },
              }}
              fields={fields}
              dateConfig={{ locale: "de", timeZone: "Europe/Berlin" }}
            />
          )}
        </main>
      )}
    </LocaleProvider>
  ),
  host,
);
