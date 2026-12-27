import { LocaleProvider } from "@k2b/ui";
import { Digest } from "@k2b/ui/v2";
import { For } from "solid-js";
import { render } from "solid-js/web";
import { HistoryActor, type HistoryActorNames, historyActivity } from "./v2";

const LONG = "Backup of every folder of the workshop to the second building, each night at half past two";
const UNBROKEN = "nightly_backup_of_the_workshop_without_any_space_0123456789abcdefghijklmnopqrstuvwxyz_0123456789";
const person = (name: string) => ({ id: `p-${name.length}`, name });
const account = (name: string) => ({ id: `a-${name.length}`, name });

/** Invented people and accounts: what a history shows, and the names that are hard to show. */
const actors: HistoryActorNames[] = [
  { person: person("Anna Feld"), account: account("Backup script") },
  { person: person("Anna Feld"), account: null },
  { person: null, account: account("Website form") },
  { person: person("Alexandra-Konstantina Papadopoulou-Freifrau von Hohenstein zu Solberg"), account: account(LONG) },
  { person: person("Anna Feld"), account: account(UNBROKEN) },
  { person: person("ليلى حداد"), account: account("سكربت النسخ الاحتياطي (1)") },
];

const locale = document.documentElement.lang;
render(
  () => (
    <LocaleProvider locale={locale}>
      <main>
        <h1>History</h1>
        <Digest
          timeline
          label="Changes"
          activity={actors.map((actor, index) => ({
            id: String(index),
            ...historyActivity(actor, locale),
            text: "Changed the plan",
            at: "2026-12-27T09:30:00.000Z",
            time: "10:30",
          }))}
        />
        <h2>Alone</h2>
        <For each={actors}>
          {(actor) => (
            <div data-alone>
              <HistoryActor actor={actor} />
            </div>
          )}
        </For>
      </main>
    </LocaleProvider>
  ),
  document.getElementById("root")!,
);
