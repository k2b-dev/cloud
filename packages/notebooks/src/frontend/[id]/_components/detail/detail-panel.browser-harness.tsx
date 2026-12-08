import type { NotebookPresenceParticipant } from "@k2b/cloud/contracts";
import { LocaleProvider } from "@k2b/ui";
import { Nav, Pane, Prose, Workspace } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import type { PublicNoteComment } from "../../../../api/public-resources";
import type { NoteAuthors } from "../../../../lib/activity-actions";
import {
  ACTIVE_HEADING_EVENT,
  PRESENCE_EVENT,
  PRESENCE_LOCATIONS_EVENT,
  PRESENCE_STATUS_EVENT,
  type PresenceLocationsEventDetail,
  type PresenceStatusEventDetail,
  SYNC_STATE_EVENT,
} from "./events";
import NoteDetails from "./NoteDetails";
import { extractOutline, type OutlineItem, type TocItem } from "./toc";

type OutlineEntry = TocItem & Partial<Pick<OutlineItem, "tasks" | "digest">>;

/**
 * The note details as the v2 detail pane beside a note, with synthetic data. The page's server answers the panel's
 * activity and avatar requests; `?state=` picks one of the states the panel has to cover.
 */
export type DetailPanelHarness = {
  presence: (count: number) => void;
  presenceStatus: (status: PresenceStatusEventDetail["status"]) => void;
  offline: (on: boolean) => void;
  heading: (id: string | null) => void;
  /** The comments the panel starts with, newest first as the API pages them. */
  comments: () => PublicNoteComment[];
};

declare const window: Omit<Window, "harness"> & { harness: DetailPanelHarness };

const params = new URLSearchParams(location.search);
const state = params.get("state") ?? "standard";
const theme = params.get("theme") ?? "light";
document.body.dataset.theme = theme;
if (theme === "dark") document.body.classList.add("k2b-dark");

const minutesAgo = (minutes: number) => new Date(Date.parse("2026-10-16T19:30:00.000Z") - minutes * 60_000).toISOString();
const ME = "00000000-0000-4000-8000-000000000001";
const JANA = "00000000-0000-4000-8000-000000000002";
const PAUL = "00000000-0000-4000-8000-000000000003";
const MIRA = "00000000-0000-4000-8000-000000000004";
const TOM = "00000000-0000-4000-8000-000000000005";
const LENA = "00000000-0000-4000-8000-000000000006";
const CAN = "00000000-0000-4000-8000-000000000007";

const comment = (
  id: string,
  userId: string,
  name: string,
  avatar: boolean,
  minutes: number,
  content: string,
  edited = false,
): PublicNoteComment => ({
  id,
  notebookId: "book01",
  noteId: "note01",
  authorUserId: userId,
  authorDisplayName: name,
  authorAvatarHash: avatar ? "h1" : null,
  content,
  createdAt: minutesAgo(minutes),
  updatedAt: edited ? minutesAgo(minutes - 5) : minutesAgo(minutes),
  canEdit: userId === ME,
  canDelete: userId === ME,
});

const fewComments = [
  comment("c1", JANA, "Jana Berger", true, 26 * 60, "Ich habe den Abschnitt zur Kühlkette ergänzt. Bitte einmal gegenlesen."),
  comment("c2", PAUL, "Paul Wagner", false, 120, "Passt so. Die 7 °C würde ich fett setzen."),
  comment("c3", ME, "Anna Becker", true, 60, "Ist fett gesetzt.", true),
];
const manyComments = [
  ...[
    [JANA, "Jana Berger", true, "Ich habe den Abschnitt zur Kühlkette ergänzt. Bitte einmal gegenlesen."],
    [PAUL, "Paul Wagner", false, "Passt. Sollen wir die 7 °C als Grenzwert fett setzen?"],
    [JANA, "Jana Berger", true, "Ja, gute Idee."],
    [TOM, "Tom Krüger", false, "Rampe 4 ist ab November auch für Kühlware freigegeben."],
    [MIRA, "Mira Schulz", true, "Dann müssen wir die Tabelle der Rampen anpassen."],
    [TOM, "Tom Krüger", false, "Mache ich heute Nachmittag."],
    [LENA, "Lena Hoffmann", true, "Wer ist Ansprechpartner für Retouren?"],
    [JANA, "Jana Berger", true, "Can aus dem Versand. Ich trage ihn ein."],
    [CAN, "Can Yilmaz", false, "Danke! Durchwahl ist 214."],
    [PAUL, "Paul Wagner", false, "Die Zählung bei Abweichungen über 2 % machen wir jetzt zu zweit. Steht das schon drin?"],
    [MIRA, "Mira Schulz", true, "Ja, im Abschnitt Mengen erfassen, zweiter Absatz."],
    [JANA, "Jana Berger", true, "Ich habe noch ein Foto-Beispiel für Schäden angehängt."],
  ].map(([userId, name, avatar, content], index) =>
    comment(`m${index}`, userId as string, name as string, avatar as boolean, (12 - index) * 300, content as string),
  ),
];

const shortOutline: TocItem[] = [
  { id: "wareneingang", level: 1, text: "Wareneingang" },
  { id: "ueberblick", level: 2, text: "Überblick" },
  { id: "anlieferung", level: 2, text: "Anlieferung anmelden" },
  { id: "annahme", level: 2, text: "Annahme und Sichtprüfung" },
  { id: "mengen", level: 2, text: "Mengen erfassen" },
  { id: "lagerplaetze", level: 2, text: "Lagerplätze zuweisen" },
];
const longOutline: TocItem[] = [
  { id: "wareneingang", level: 1, text: "Wareneingang" },
  { id: "ueberblick", level: 2, text: "Überblick" },
  { id: "anlieferung", level: 2, text: "Anlieferung anmelden" },
  { id: "zeitfenster", level: 3, text: "Zeitfenster an der Rampe" },
  { id: "gefahrgut", level: 3, text: "Gefahrgut vorab melden" },
  { id: "annahme", level: 2, text: "Annahme und Sichtprüfung" },
  { id: "kuehlware", level: 3, text: "Kühlware" },
  { id: "trockenware", level: 3, text: "Trockenware" },
  { id: "mengen", level: 2, text: "Mengen erfassen" },
  { id: "abweichungen", level: 2, text: "Abweichungen melden" },
  { id: "fotos", level: 3, text: "Fotos und Lieferschein" },
  { id: "lagerplaetze", level: 2, text: "Lagerplätze zuweisen" },
  { id: "ansprechpartner", level: 2, text: "Ansprechpartner" },
];

/** Tasks directly under some headings, as the editor sends them; each section's digest is its id until it changes. */
const withTasks = (outline: TocItem[], tasks: Record<string, [number, number]>): OutlineEntry[] =>
  outline.map((item) => ({
    ...item,
    tasks: { done: tasks[item.id]?.[0] ?? 0, total: tasks[item.id]?.[1] ?? 0 },
    digest: item.id,
  }));

/**
 * The note of cloud-dev/notebooks-details-v2 v1, direction B, for the side-by-side pictures (`?state=mockup`): its
 * outline, tasks and people. The test serves the text of a day ago (`mockupYesterday` there) for the dots.
 */
const mockup = state === "mockup";
const MOCKUP_TEXT = `# Wareneingang

Der Wareneingang ist die erste Station im Lager. Hier prüfen wir jede Lieferung, bevor sie ins System gebucht wird.

## Ablauf an Rampe 2
- [x] Lieferschein mit Bestellung abgleichen
- [x] Ware auf Schäden prüfen, Fotos bei Mängeln
- [ ] Menge zählen, Abweichung über 2 % melden

### Schäden melden
Beschädigte Ware bleibt auf der Rampe, bis der Einkauf entschieden hat.

### Einlagern
Die Ware geht auf den Platz, den das System vorschlägt.

## Lieferanten mit Zeitfenster
Wer ein Zeitfenster hat, wird zuerst entladen.

### Sonderfälle an Feiertagen
Vor Feiertagen gelten die Zeitfenster der Vorwoche.

## Rückfragen
- [ ] Einkauf zu Rampe 1 fragen`;
const JONAS = "00000000-0000-4000-8000-000000000008";
const MARA = "00000000-0000-4000-8000-000000000009";

const many = state === "many";
/** A note linked from 250 notes: the server sends the first page of 100 and the total (#4417). */
const linked = state === "linked" || mockup;
/** The first notes that link to the mockup's note, as B2 names them; the rest are delivery notes. */
const MOCKUP_LINKED = [
  "Lieferschein 2611-041",
  "Tourenplanung KW 48",
  "Lieferschein 2611-038",
  "Rampe 2",
  "Inventur 2026",
  "Gabelstapler Wartung",
];
const MOCKUP_AGES = [120, 26 * 60, 28 * 60, 19 * 24 * 60, 20 * 24 * 60, 22 * 24 * 60];
const linkedFrom = (index: number) => ({
  noteId: `l${String(index).padStart(4, "0")}`,
  title: (mockup ? MOCKUP_LINKED[index - 1] : undefined) ?? `Lieferschein ${index}`,
  notebookId: "book01",
  notebookName: mockup ? "Lager & Logistik" : "Handbuch Logistik",
  updatedAt: minutesAgo((mockup ? MOCKUP_AGES[index - 1] : undefined) ?? (mockup ? 23 * 24 * 60 + index : index)),
  notebookTotal: mockup ? 241 : 250,
});
/** What the mockup's note links to: six notes. */
const mockupOutgoing = ["Rampe 2", "Lieferanten", "Einkauf", "Lagerplätze", "Gefahrgut", "Retouren"].map((title, index) => ({
  noteId: `o${index}`,
  title,
  notebookId: "book01",
  notebookName: "Lager & Logistik",
  updatedAt: minutesAgo(60 * (index + 1)),
}));
const empty = state === "empty";
const mockupComments = [
  ...manyComments.slice(0, 11),
  comment("m11", MARA, "Mara Lind", false, 180, "Rampe 1 ist ab Montag gesperrt, bitte alle Lieferungen über Rampe 2 planen."),
];
const comments = empty ? [] : many ? manyComments : mockup ? mockupComments : fewComments;
const jana = { kind: "user" as const, id: JANA, displayName: "Jana Berger", avatarHash: "h1" };
const ada = { kind: "user" as const, id: "00000000-0000-4000-8000-00000000000a", displayName: "Ada Renz", avatarHash: null };
const authors: NoteAuthors = empty
  ? {
      createdBy: { kind: "user", id: ME, displayName: "Anna Becker", avatarHash: "h1" },
      lastEditedBy: { kind: "user", id: ME, displayName: "Anna Becker", avatarHash: "h1" },
    }
  : mockup
    ? { createdBy: ada, lastEditedBy: ada }
    : { createdBy: jana, lastEditedBy: jana };
const outlineEntries: OutlineEntry[] = empty
  ? [{ id: "wareneingang", level: 1, text: "Wareneingang" }]
  : mockup
    ? extractOutline(MOCKUP_TEXT)
    : many
      ? withTasks(longOutline, { zeitfenster: [1, 2], kuehlware: [2, 2], mengen: [1, 3], fotos: [1, 2] })
      : withTasks(shortOutline, { anlieferung: [1, 2], annahme: [1, 1], mengen: [0, 1] });

const participant = (userId: string, displayName: string, avatar: boolean, peerCount = 1): NotebookPresenceParticipant => ({
  userId,
  displayName,
  avatarHash: avatar ? "h1" : null,
  color: "#0284c7",
  peerCount,
  joinedAt: minutesAgo(5),
});
const everyone = [
  participant(JANA, "Jana Berger", true),
  participant(PAUL, "Paul Wagner", false, 2),
  participant(MIRA, "Mira Schulz", true),
  participant(TOM, "Tom Krüger", false),
  participant(LENA, "Lena Hoffmann", true, 3),
  participant(ME, "Anna Becker", true),
];
const locations: PresenceLocationsEventDetail = {
  [JANA]: { writing: true, headingId: "mengen", headingText: "Mengen erfassen" },
  [PAUL]: { writing: false, headingId: null, headingText: null },
  [MIRA]: { writing: false, headingId: null, headingText: null },
  [TOM]: { writing: true, headingId: "anlieferung", headingText: "Anlieferung anmelden" },
  [LENA]: { writing: false, headingId: null, headingText: null },
};

const presenceStatus = (status: PresenceStatusEventDetail["status"]) =>
  window.dispatchEvent(new CustomEvent<PresenceStatusEventDetail>(PRESENCE_STATUS_EVENT, { detail: { status } }));
// mockup B: Jonas writes under "Ablauf an Rampe 2", Mara reads
const mockupPeople = [
  { ...participant(JONAS, "Jonas Keller", false), color: "#0369a1" },
  { ...participant(MARA, "Mara Lind", false), color: "#15803d" },
];
const mockupLocations: PresenceLocationsEventDetail = {
  [JONAS]: { writing: true, headingId: "ablauf-an-rampe-2", headingText: "Ablauf an Rampe 2" },
  [MARA]: { writing: false, headingId: null, headingText: null },
};
const presence = (count: number) => {
  const others = (mockup ? mockupPeople : everyone.filter((person) => person.userId !== ME)).slice(0, count);
  presenceStatus("live");
  window.dispatchEvent(new CustomEvent(PRESENCE_EVENT, { detail: [...others, everyone.at(-1)!] }));
  window.dispatchEvent(new CustomEvent(PRESENCE_LOCATIONS_EVENT, { detail: mockup ? mockupLocations : locations }));
};
const offline = (on: boolean) =>
  window.dispatchEvent(new CustomEvent(SYNC_STATE_EVENT, { detail: { connected: !on, lastSavedAt: on ? minutesAgo(6) : null } }));
const heading = (id: string | null) => window.dispatchEvent(new CustomEvent(ACTIVE_HEADING_EVENT, { detail: { id } }));
window.harness = { presence, presenceStatus, offline, heading, comments: () => [...comments].reverse() };

const title =
  state === "longtitle"
    ? "Wareneingang, Annahme und Einlagerung von Kühlware, Trockenware und Gefahrgut an allen Rampen des Zentrallagers"
    : "Wareneingang";

render(
  () => (
    <LocaleProvider locale="de">
      <Workspace
        sidebar={
          <Nav
            title="Handbuch Logistik"
            icon="notebook"
            groups={[{ items: [{ label: "Wareneingang", icon: "file-text", current: true }] }]}
          />
        }
      >
        <Pane.Split>
          <Pane label="Wareneingang">
            <Prose
              markdown="# Wareneingang

Der Wareneingang ist die erste Station im Lager. Hier prüfen wir jede Lieferung, bevor sie ins System gebucht wird."
            />
          </Pane>
          <NoteDetails
            initialActivity={
              params.get("activity") === "error"
                ? null
                : {
                    data:
                      params.get("activity") === "empty"
                        ? []
                        : ["note.edited", "comment.created", "note.restored", "note.edited", "note.created"].map((action, index) => ({
                            id: `activity-${index}`,
                            actor: { kind: "user" as const, id: JANA, displayName: "Jana Berger", avatarHash: "h1" },
                            action,
                            metadata: { commentId: "m11" },
                            occurrenceCount: 1,
                            lastOccurredAt: "2026-10-16T19:18:00.000Z",
                          })),
                    nextCursor: params.get("activity") === "older" ? "older-page" : null,
                  }
            }
            mode={state === "readonly" ? "read" : "edit"}
            fullWidth={false}
            initiallyOpen
            tocItems={outlineEntries}
            taskProgress={
              empty ? { done: 0, total: 0 } : many ? { done: 5, total: 9 } : mockup ? { done: 2, total: 4 } : { done: 2, total: 4 }
            }
            attachments={
              many || mockup
                ? [
                    {
                      id: "a1",
                      kind: "file",
                      filename: "Rampenplan.pdf",
                      notebookId: "book01",
                      mimeType: "application/pdf",
                      sizeBytes: 98_304,
                      createdBy: JANA,
                      createdAt: minutesAgo(400),
                    },
                    {
                      id: "a2",
                      kind: "file",
                      filename: "Lieferantenliste.xlsx",
                      notebookId: "book01",
                      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                      sizeBytes: 18_432,
                      createdBy: JANA,
                      createdAt: minutesAgo(400),
                    },
                    ...(mockup
                      ? [
                          {
                            id: "a3",
                            kind: "file" as const,
                            filename: "Lieferschein-Vorlage.docx",
                            notebookId: "book01",
                            mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                            sizeBytes: 24_576,
                            createdBy: JANA,
                            createdAt: minutesAgo(400),
                          },
                        ]
                      : []),
                  ]
                : []
            }
            backlinksTotal={state === "page-loading" ? 7 : linked ? 250 : many ? 3 : 0}
            backlinks={
              state === "page-loading"
                ? ["Inventur 2026", "Onboarding", "Retouren"].map((title, index) => ({ ...linkedFrom(index + 1), title }))
                : linked
                  ? Array.from({ length: 100 }, (_, index) => linkedFrom(index + 1))
                  : many
                    ? [
                        {
                          noteId: "n2",
                          title: "Onboarding",
                          notebookId: "book01",
                          notebookName: "Handbuch Logistik",
                          updatedAt: minutesAgo(30),
                        },
                        {
                          noteId: "n3",
                          title: "Inventur 2026",
                          notebookId: "book01",
                          notebookName: "Handbuch Logistik",
                          updatedAt: minutesAgo(30),
                        },
                        {
                          noteId: "n4",
                          title: "Retouren",
                          notebookId: "book02",
                          notebookName: "Handbuch Versand",
                          updatedAt: minutesAgo(30),
                        },
                      ]
                    : []
            }
            namedBlocks={
              many
                ? [
                    { name: "rampen", type: "table", line: 4 },
                    { name: "grenzwerte-kuehlware", type: "data", line: 20 },
                  ]
                : []
            }
            relations={
              empty
                ? { outgoing: [], tags: [] }
                : {
                    outgoing: mockup
                      ? mockupOutgoing
                      : many
                        ? [
                            {
                              noteId: "n5",
                              title: "Lagerplätze",
                              notebookId: "book01",
                              notebookName: "Handbuch Logistik",
                              updatedAt: minutesAgo(60),
                            },
                            {
                              noteId: "n6",
                              title: "Glossar",
                              notebookId: "book01",
                              notebookName: "Handbuch Logistik",
                              updatedAt: minutesAgo(90),
                            },
                          ]
                        : [],
                    tags: many ? ["wareneingang", "kühlkette", "rampe", "schulung"] : mockup ? ["wareneingang", "rampe"] : ["wareneingang"],
                  }
            }
            accessVisible={state !== "publiclink"}
            canManageAccess={state !== "readonly"}
            currentNotebookId="book01"
            notebookId="book01"
            noteId="note01"
            noteTitle={title}
            contentMd="# Wareneingang"
            createdAt={minutesAgo(empty ? 23 * 60 : 3 * 24 * 60)}
            updatedAt={minutesAgo(empty ? 23 * 60 : mockup ? 4 : 12)}
            lockedAt={state === "locked" ? minutesAgo(90) : null}
            historyIncomplete={false}
            isLocked={state === "locked"}
            canWrite={state !== "readonly"}
            currentUserId={ME}
            noteAuthors={authors}
            initialCommentsPage={{ items: [...comments].reverse(), page: 1, perPage: 30, total: comments.length, hasNext: false }}
            dateConfig={{ locale: "de", timeZone: "Europe/Berlin", ...{ base: "2026-10-16T19:30:00.000Z" } }}
            now="2026-10-16T19:30:00.000Z"
          />
        </Pane.Split>
      </Workspace>
    </LocaleProvider>
  ),
  document.getElementById("root")!,
);
