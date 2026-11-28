import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import type { NoteEditDays } from "../../../../service/activity";
import { notesContext, sampleNotes } from "../../notes/notes-list.fixture";
import VersionsWorkspace, { type NoteVersion } from "./VersionsWorkspace";

/**
 * The break-ui samples beside the three sample versions (`normal`): worst-case names (`worst`), non-Latin text
 * (`intl`), no versions (`empty`) and 1,200 versions of which the first page of 20 (`huge`).
 */
export type VersionSample = "normal" | "worst" | "intl" | "empty" | "huge";

declare global {
  interface Window {
    /** Mounts the version history as the page does; `open` is the version in the address. */
    mountVersionHistory: (locale: "en" | "de", isLocked: boolean, open: string | null, sample?: VersionSample) => void;
  }
}

const base = notesContext(sampleNotes(4));
const ctx = { ...base, notebook: { ...base.notebook, id: "Book01" } };
const person = (id: string, displayName: string, avatarHash: string | null) => ({ kind: "user" as const, id, displayName, avatarHash });
const userId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const version = (index: number, contributors?: ReturnType<typeof person>[]): NoteVersion => ({
  id: `Version${String(index).padStart(2, "0")}`,
  noteId: "Note01",
  createdBy: null,
  createdAt: new Date(Date.parse("2026-10-11T10:00:00.000Z") - (index - 1) * 3_600_000).toISOString(),
  contributors,
});

const normal: NoteVersion[] = [
  version(1, [person(userId(2), "Jana Berger", "h1"), person(userId(3), "Paul Wagner", null)]),
  {
    ...version(2, [
      person(userId(2), "Jana Berger", "h1"),
      person(userId(3), "Paul Wagner", null),
      person(userId(4), "Mira Schulz", null),
      person(userId(5), "Tom Krüger", null),
    ]),
    createdAt: "2026-10-10T10:00:00.000Z",
  },
  { ...version(3), createdAt: "2026-10-09T10:00:00.000Z" },
];
const samples: Record<VersionSample, { title: string; versions: NoteVersion[]; total: number; edits?: NoteEditDays }> = {
  normal: { title: "Runbook", versions: normal, total: 3 },
  worst: {
    title: "Statikberechnungsnachweisprüfungsergebnisprotokollzusammenfassung_final_v12_wirklich_final",
    versions: [
      version(1, [
        person(userId(10), "Maximiliane Alexandra von Hohenzollern-Sigmaringen-Wittelsbach", null),
        ...Array.from({ length: 11 }, (_, index) => person(userId(11 + index), `Person ${index + 2}`, null)),
      ]),
      version(2, [person(userId(30), "Q", null)]),
      version(3, [person(userId(31), "🙂", null), person(userId(32), "🧪📦🚚", null)]),
    ],
    total: 3,
    edits: { perDay: Array.from({ length: 30 }, () => 0), people: 0 },
  },
  intl: {
    title: "倉庫の棚卸し手順書（二〇二六年度版・東京第三物流センター）",
    versions: [
      version(1, [person(userId(40), "山田太郎", null), person(userId(41), "王小明", null)]),
      version(2, [person(userId(42), "فاطمة الزهراء عبد الرحمن", null)]),
      version(3, [person(userId(43), "Nguyễn Thị Phương Thảo", null)]),
    ],
    total: 3,
  },
  empty: { title: "Runbook", versions: [], total: 0 },
  huge: {
    title: "Runbook",
    versions: Array.from({ length: 20 }, (_, index) => version(index + 1, [person(userId(2), "Jana Berger", "h1")])),
    total: 1200,
    edits: { perDay: Array.from({ length: 30 }, (_, index) => 30 + ((index * 7) % 13)), people: 48 },
  },
};

window.mountVersionHistory = (locale, isLocked, open, sample = "normal") => {
  const host = document.getElementById("root");
  if (!host) throw new Error("Missing harness root");
  document.documentElement.lang = locale;
  const data = samples[sample];
  render(
    () => (
      <LocaleProvider locale={locale}>
        <VersionsWorkspace
          ctx={ctx}
          noteId="Note01"
          noteTitle={data.title}
          isLocked={isLocked}
          currentContentMd={"# Current content\n\nThe runbook as it is now."}
          dateConfig={{ locale, timeZone: "UTC" }}
          initialVersions={data.versions}
          initialTotal={data.total}
          initialVersionId={open}
          edits={data.edits}
        />
      </LocaleProvider>
    ),
    host,
  );
};
