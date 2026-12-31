import type { NotebookPresenceParticipant } from "@k2b/cloud/contracts";
import { LocaleProvider } from "@k2b/ui";
import { Nav, Pane, Prose, Workspace } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import {
  PRESENCE_EVENT,
  PRESENCE_LOCATIONS_EVENT,
  PRESENCE_STATUS_EVENT,
  type PresenceLocationsEventDetail,
  type PresenceStatusEventDetail,
  SYNC_STATE_EVENT,
} from "./events";
import NoteDetails from "./NoteDetails";

/**
 * The note details as the v2 detail pane beside a note, with synthetic data. The page's server answers the avatar
 * requests; `?state=` picks one of the states the panel has to cover.
 */
export type DetailPanelHarness = {
  presence: (count: number) => void;
  offline: (on: boolean) => void;
};

declare const window: Omit<Window, "harness"> & { harness: DetailPanelHarness };

const state = new URLSearchParams(location.search).get("state") ?? "many";
const minutesAgo = (minutes: number) => new Date(Date.parse("2026-10-16T19:30:00.000Z") - minutes * 60_000).toISOString();
const ME = "00000000-0000-4000-8000-000000000001";
const JANA = "00000000-0000-4000-8000-000000000002";
const PAUL = "00000000-0000-4000-8000-000000000003";
const MIRA = "00000000-0000-4000-8000-000000000004";
const TOM = "00000000-0000-4000-8000-000000000005";
const LENA = "00000000-0000-4000-8000-000000000006";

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
const presence = (count: number) => {
  const others = everyone.filter((person) => person.userId !== ME).slice(0, count);
  presenceStatus("live");
  window.dispatchEvent(new CustomEvent(PRESENCE_EVENT, { detail: [...others, everyone.at(-1)!] }));
  window.dispatchEvent(new CustomEvent(PRESENCE_LOCATIONS_EVENT, { detail: locations }));
};
const offline = (on: boolean) =>
  window.dispatchEvent(new CustomEvent(SYNC_STATE_EVENT, { detail: { connected: !on, lastSavedAt: on ? minutesAgo(6) : null } }));
window.harness = { presence, offline };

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
            mode={state === "readonly" ? "read" : "edit"}
            initiallyOpen
            attachments={[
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
            ]}
            namedBlocks={
              state === "many"
                ? [
                    { name: "rampen", type: "table", line: 4 },
                    { name: "grenzwerte-kuehlware", type: "data", line: 20 },
                  ]
                : []
            }
            tags={["wareneingang", "rampe"]}
            notebookId="book01"
            noteId="note01"
            noteTitle="Wareneingang"
            contentMd="# Wareneingang"
            lockedAt={state === "locked" ? minutesAgo(90) : null}
            historyIncomplete={false}
            isLocked={state === "locked"}
            canWrite={state !== "readonly"}
            currentUserId={ME}
            dateConfig={{ locale: "de", timeZone: "Europe/Berlin", ...{ base: "2026-10-16T19:30:00.000Z" } }}
          />
        </Pane.Split>
      </Workspace>
    </LocaleProvider>
  ),
  document.getElementById("root")!,
);
