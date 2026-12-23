import { describe, expect, test } from "bun:test";
import { entry, env, gone, hidden, live, snapshot } from "../../test/history-fixtures";
import type { ActivityEntry, ActivitySide } from "../activity-contracts";
import {
  historyRows,
  historyRuns,
  noteSentence,
  type Part,
  plain,
  RUN_MIN,
  rowAction,
  runDestination,
  runSentence,
  sentence,
  subjectName,
} from "./history-actions";
import { historyMessages } from "./history-messages";

const de = historyMessages("de");
const en = historyMessages("en");
const at = (seconds: number) => new Date(Date.UTC(2026, 9, 20, 18, 54, seconds)).toISOString();
const valentin = { kind: "user" as const, userId: "valentin", name: "Valentin Kolb" };

/** The API bulk case: each file renamed in Inbox, then moved to Buchhaltung › ebay; newest first, like the reader. */
function renameThenMove(file: string, seconds: number, patch: Partial<ActivityEntry> = {}) {
  const renamed = `${file}-Rechnung.pdf`;
  const rename = entry({
    action: "item.rename",
    time: at(seconds),
    actor: valentin,
    via: "api",
    before: snapshot(`vertrieb/Inbox/${file}.pdf`, { directory: false }),
    after: snapshot(`vertrieb/Inbox/${renamed}`, { directory: false }),
    ...patch,
  });
  const move = entry({
    action: "item.move",
    time: at(seconds + 1),
    actor: valentin,
    via: "api",
    before: snapshot(`vertrieb/Inbox/${renamed}`, { directory: false }),
    after: live(`vertrieb/Buchhaltung/ebay/${renamed}`, { directory: false }),
    ...patch,
  });
  return [move, rename];
}
const names = (parts: readonly Part[]) => parts.filter((part) => part.kind === "name");

describe("a rename and a move of one item read as one line", () => {
  test("the same person, channel and minute merge into one sentence with the current name as the link", () => {
    const rows = historyRows(renameThenMove("A", 10), { batches: true, merge: true });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe("renameMove");
    const parts = sentence(rows[0]!, de, env, { context: "activity", links: true });
    expect(plain(parts)).toBe("Valentin Kolb hat A.pdf in A-Rechnung.pdf umbenannt und nach Team Vertrieb › Buchhaltung › ebay verschoben");
    // Only the current name is a strong name; the old one is plain text.
    expect(names(parts)).toEqual([
      {
        kind: "name",
        text: "A-Rechnung.pdf",
        href: "/app/filesv2?base=cloud%3Agroups%3Avertrieb&path=Buchhaltung%2Febay&file=Buchhaltung%2Febay%2FA-Rechnung.pdf",
      },
    ]);
    expect(plain(sentence(rows[0]!, en, env, { context: "activity" }))).toBe(
      "Valentin Kolb renamed A.pdf to A-Rechnung.pdf and moved it to Team Vertrieb › Buchhaltung › ebay",
    );
  });

  test("a move before a rename merges too", () => {
    const move = entry({
      action: "item.move",
      time: at(1),
      actor: valentin,
      before: snapshot("vertrieb/Inbox/B.pdf", { directory: false }),
      after: snapshot("vertrieb/Archiv/B.pdf", { directory: false }),
    });
    const rename = entry({
      action: "item.rename",
      time: at(2),
      actor: valentin,
      before: snapshot("vertrieb/Archiv/B.pdf", { directory: false }),
      after: live("vertrieb/Archiv/C.pdf", { directory: false }),
    });
    const rows = historyRows([rename, move], { batches: true, merge: true });
    expect(rows.map((row) => row.kind)).toEqual(["renameMove"]);
    expect(plain(sentence(rows[0]!, de, env, { context: "activity" }))).toBe(
      "Valentin Kolb hat B.pdf in C.pdf umbenannt und nach Team Vertrieb › Archiv verschoben",
    );
  });

  test("another person, another channel, more than a minute apart or another item stays two lines", () => {
    const [move, rename] = renameThenMove("A", 10);
    const lukas = { kind: "user" as const, userId: "lukas", name: "Lukas Pohl" };
    const cases: [ActivityEntry, ActivityEntry][] = [
      [move!, { ...rename!, actor: lukas }],
      [move!, { ...rename!, via: "web" }],
      [{ ...move!, time: at(10 + 61) }, rename!],
      [move!, { ...rename!, after: snapshot("vertrieb/Inbox/Other.pdf", { directory: false }) }],
      [
        { ...move!, before: { ...snapshot("vertrieb/Inbox/A-Rechnung.pdf", { directory: false, itemId: "one" }) } },
        { ...rename!, after: snapshot("vertrieb/Inbox/A-Rechnung.pdf", { directory: false, itemId: "two" }) },
      ],
      [{ ...move!, state: "failed" }, rename!],
    ];
    for (const pair of cases)
      expect(historyRows(pair, { batches: true, merge: true }).map((row) => row.kind)).toEqual(["single", "single"]);
    // Without merging, as in the item detail, both stay their own rows.
    expect(historyRows([move!, rename!], { batches: true }).map((row) => row.kind)).toEqual(["single", "single"]);
  });

  test("a merge never names a side the viewer cannot see", () => {
    const [move, rename] = renameThenMove("A", 10);
    const rows = historyRows([{ ...move!, after: hidden }, rename!], { batches: true, merge: true });
    expect(rows.map((row) => row.kind)).toEqual(["single", "single"]);
    expect(JSON.stringify(rows.map((row) => sentence(row, de, env, { context: "activity", links: true })))).not.toContain("ebay");
  });
});

describe("a run of changes by one person at one time collapses", () => {
  const bulk = (count: number) =>
    historyRows(Array.from({ length: count }, (_, index) => renameThenMove(`F${index}`, 50 - index * 2)).flat(), {
      batches: true,
      merge: true,
    });

  test(`${RUN_MIN} or more lines become one run that keeps every row in order`, () => {
    expect(historyRuns(bulk(RUN_MIN - 1)).map((item) => item.kind)).toEqual(["row", "row", "row", "row"]);
    const runs = historyRuns(bulk(12));
    expect(runs).toHaveLength(1);
    const run = runs[0]!;
    if (run.kind !== "run") throw new Error("expected a run");
    expect(run.rows.map((row) => row.kind)).toEqual(Array(12).fill("renameMove"));
    // Note style beside the actor's column; all twelve went to one folder, so the line names it.
    expect(plain(runSentence(run.rows, de, env, "de"))).toBe("12 Dateien umbenannt und verschoben nach Team Vertrieb › Buchhaltung › ebay");
    expect(plain(runSentence(run.rows, en, env, "en"))).toBe("12 files renamed and moved to Team Vertrieb › Buchhaltung › ebay");
    expect(runDestination(run.rows, env)).not.toBeNull();
  });

  test("appending the older part of an open run preserves its identity", () => {
    const rows = bulk(12);
    const first = historyRuns(rows.slice(0, 6))[0]!;
    if (first.kind !== "run") throw new Error("expected a run");
    expect(historyRuns(rows)[0]).toMatchObject({ kind: "run", key: first.key });
  });

  test("another actor, a gap over a minute or an unfinished change ends the run", () => {
    const rows = bulk(6);
    const lukas = { kind: "user" as const, userId: "lukas", name: "Lukas Pohl" };
    const other = { ...rows[3]!, lead: { ...rows[3]!.lead, actor: lukas } };
    expect(historyRuns([...rows.slice(0, 3), other, ...rows.slice(4)]).map((item) => item.kind)).toEqual(Array(6).fill("row"));
    const late = rows.map((row, index) =>
      index < 3 ? row : { ...row, lead: { ...row.lead, time: at(-120) }, entries: [{ ...row.lead, time: at(-120) }] },
    );
    expect(historyRuns(late).map((item) => item.kind)).toEqual(Array(6).fill("row"));
    const failed = { ...rows[2]!, lead: { ...rows[2]!.lead, state: "failed" as const } };
    expect(historyRuns([...rows.slice(0, 2), failed, ...rows.slice(3)]).map((item) => item.kind)).toEqual(Array(6).fill("row"));
  });

  test("compact lines read in note style with the item first; rare changes keep the full sentence", () => {
    const [pair] = historyRows(renameThenMove("A", 10), { batches: true, merge: true });
    expect(plain(noteSentence(pair!, de, env)!)).toBe(
      "A-Rechnung.pdf umbenannt und verschoben nach Team Vertrieb › Buchhaltung › ebay, vorher A.pdf",
    );
    expect(plain(noteSentence(pair!, en, env)!)).toBe(
      "A-Rechnung.pdf renamed and moved to Team Vertrieb › Buchhaltung › ebay, before A.pdf",
    );
    // Inside a run whose line names the destination, a line shows only the names.
    expect(plain(noteSentence(pair!, de, env, { short: true })!)).toBe("A-Rechnung.pdf, vorher A.pdf");
    const upload = entry({
      action: "file.upload",
      actor: valentin,
      after: live("vertrieb/Kampagnen/Herbst/Angebot.pdf", { directory: false }),
    });
    expect(plain(noteSentence(historyRows([upload], { batches: true })[0]!, de, env)!)).toBe(
      "Angebot.pdf hochgeladen in Team Vertrieb › Kampagnen › Herbst",
    );
    const share = entry({ action: "share.create", actor: valentin, after: live("vertrieb/A.pdf", { directory: false }) });
    expect(plain(noteSentence(historyRows([share], { batches: true })[0]!, de, env)!)).toBe("A.pdf öffentlicher Link erstellt");
    const provision = entry({ action: "place.provision", actor: valentin, after: live("vertrieb/Neu") });
    expect(noteSentence(historyRows([provision], { batches: true })[0]!, de, env)).toBeNull();
    // A move to a place the reader cannot see keeps the sentence that says so.
    const hiddenMove = entry({ action: "item.move", actor: valentin, before: gone("vertrieb/x.pdf"), after: hidden });
    expect(noteSentence(historyRows([hiddenMove], { batches: true })[0]!, de, env)).toBeNull();
  });

  test("mixed changes read as changed items", () => {
    const uploads = Array.from({ length: 5 }, (_, index) =>
      entry({
        action: index % 2 ? "file.upload" : "folder.create",
        time: at(30 - index),
        actor: valentin,
        after: snapshot(`vertrieb/Neu/${index}`, { directory: index % 2 === 0 }),
      }),
    );
    const trash = entry({ action: "item.trash", time: at(24), actor: valentin, before: snapshot("vertrieb/x.pdf", { directory: false }) });
    const run = historyRuns(historyRows([...uploads, trash], { batches: true, merge: true }))[0]!;
    if (run.kind !== "run") throw new Error("expected a run");
    expect(plain(runSentence(run.rows, de, env, "de"))).toBe("6 Elemente geändert");
    expect(runDestination(run.rows, env)).toBeNull();
  });
});

describe("an upload that has not finished", () => {
  const upload = (state: ActivityEntry["state"], seconds: number, patch: Partial<ActivityEntry> = {}) =>
    entry({ action: "file.upload", state, time: at(seconds), after: live("vertrieb/Plan.pdf", { directory: false }), ...patch });
  const shown = (entries: ActivityEntry[]) => historyRows(entries, { batches: true, merge: true }).map((row) => row.lead);

  test("reads in note style without the reader's own name, like every finished change", () => {
    for (const [action, words] of [
      ["file.upload", "Plan.pdf wird hochgeladen"],
      ["folder.create", "Plan.pdf wird angelegt"],
      ["item.trash", "Plan.pdf wird in den Papierkorb verschoben"],
    ] as const) {
      const row = historyRows([upload("pending", 0, { action })], { batches: true, merge: true })[0]!;
      expect(plain(sentence(row, de, env, { context: "activity", links: true, member: true }))).toBe(words);
    }
  });

  test("gives way to the finished upload of the same file, and to nothing else", () => {
    const done = upload("done", 40);
    expect(shown([done, upload("pending", 20), upload("not_done", 10), upload("unclear", 5)])).toEqual([done]);
    const kept = [
      upload("pending", 50),
      done,
      upload("failed", 30),
      upload("pending", 20, { actor: { kind: "user", userId: "mia", name: "Mia Schulz" } }),
      upload("pending", 10, { after: live("vertrieb/Archiv/Plan.pdf", { directory: false }) }),
    ];
    expect(shown(kept)).toEqual(kept);
    // the administrators' record keeps every attempt
    expect(historyRows([done, upload("pending", 20)], { batches: true })).toHaveLength(2);
  });
});

describe("names lead to where an item is now, and only there", () => {
  test("a current side links its name and every folder; a snapshot says it is no longer available", () => {
    const moved = entry({
      action: "item.move",
      before: snapshot("vertrieb/Inbox/A.pdf", { directory: false }),
      after: live("vertrieb/Buchhaltung/2026/A.pdf", { directory: false }),
    });
    const parts = sentence(historyRows([moved], { batches: true })[0]!, de, env, { context: "activity", links: true });
    expect(parts.find((part) => part.kind === "place")).toEqual({
      kind: "place",
      segments: ["Team Vertrieb", "Buchhaltung", "2026"],
      hrefs: [
        "/app/filesv2?base=cloud%3Agroups%3Avertrieb",
        "/app/filesv2?base=cloud%3Agroups%3Avertrieb&path=Buchhaltung",
        "/app/filesv2?base=cloud%3Agroups%3Avertrieb&path=Buchhaltung%2F2026",
      ],
    });
    const stale = entry({
      action: "file.upload",
      after: { ...snapshot("vertrieb/Inbox/Alt.pdf", { directory: false }), publicBaseId: "cloud:groups:vertrieb" } as ActivitySide,
    });
    const staleParts = sentence(historyRows([stale], { batches: true })[0]!, de, env, { context: "activity", links: true });
    expect(plain(staleParts)).toBe("Lukas Pohl hat Alt.pdf hochgeladen");
    expect(names(staleParts)).toEqual([{ kind: "name", text: "Alt.pdf", hint: "nicht mehr verfügbar" }]);
    const vanished = entry({ action: "file.overwrite", after: gone("vertrieb/Weg.pdf", { directory: false }) });
    expect(names(sentence(historyRows([vanished], { batches: true })[0]!, de, env, { context: "activity", links: true }))).toEqual([
      { kind: "name", text: "Weg.pdf", hint: "nicht mehr verfügbar" },
    ]);
  });

  test("a row from a storage nobody looked into claims nothing about where the item is now", () => {
    const elsewhere = entry({ action: "file.upload", after: snapshot("vertrieb/Inbox/A.pdf", { directory: false }) });
    const row = historyRows([elsewhere], { batches: true })[0]!;
    expect(names(sentence(row, de, env, { context: "activity", links: true }))).toEqual([{ kind: "name", text: "A.pdf" }]);
  });

  test("a linked name replaces the separate jump action; other actions stay", () => {
    const moved = entry({ action: "item.move", before: hidden, after: live("vertrieb/Archiv/A.pdf", { directory: false }) });
    const row = historyRows([moved], { batches: true })[0]!;
    const actions = { onOpen: () => {}, onRecheck: async () => {} };
    expect(rowAction(row, de, actions)?.label).toBe("Dorthin springen");
    expect(rowAction(row, de, actions, { links: true })).toBeNull();
    const unclear = historyRows([{ ...moved, state: "unclear" }], { batches: true })[0]!;
    expect(rowAction(unclear, de, actions, { links: true })?.label).toBe("Jetzt prüfen");
  });

  test("a trashed item goes by the name it had, not by the ID it lies under in the trash", () => {
    const inTrash = "vertrieb/trash/86688604-7f2a-4a5d-a3cb-19fbe47ae1e2";
    for (const directory of [true, false]) {
      // An administrator's row knows both sides; everyone else's hides the second.
      const trashed = entry({
        action: "item.trash",
        before: snapshot("vertrieb/Angebote/Plan", { directory }),
        after: snapshot(inTrash, { directory }),
      });
      const row = historyRows([trashed], { batches: true })[0]!;
      expect(plain(sentence(row, de, env, { context: "activity", links: true, member: true }))).toBe("Plan in den Papierkorb verschoben");
      expect(plain(sentence(row, de, env, { context: "activity" }))).toBe("Lukas Pohl hat Plan in den Papierkorb verschoben");
      expect(subjectName(trashed)).toBe("Plan");
    }
  });

  test("a trashed item needs no second hint, and lists without links stay as they were", () => {
    const trashed = entry({ action: "item.trash", before: snapshot("vertrieb/Alt.pdf", { directory: false }) });
    expect(names(sentence(historyRows([trashed], { batches: true })[0]!, de, env, { context: "activity", links: true }))).toEqual([
      { kind: "name", text: "Alt.pdf" },
    ]);
    const moved = entry({ action: "item.move", before: hidden, after: live("vertrieb/Archiv/A.pdf", { directory: false }) });
    const parts = sentence(historyRows([moved], { batches: true })[0]!, de, env, { context: "activity" });
    expect(JSON.stringify(parts)).not.toMatch(/href|hint/);
  });
});
