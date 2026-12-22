/** Fictional data for render tests, browser tests and screenshots of Administration › Code. */

import type { CodeVersionReadModel } from "@k2b/cloud/contracts";
import { CORE_SETTINGS } from "../../../_settings";
import type {
  CodeAdminApproval,
  CodeAdminApprovalDetail,
  CodeAdminCode,
  CodeAdminCodeDetail,
  CodeAdminDecided,
  CodeAdminEffective,
  CodeAdminPolicy,
  CodeAdminPolicyChange,
  CodeAdminSummary,
} from "../../../code/admin";
import type { CodeCleanupJob } from "../../../code/lifecycle-contracts";
import { codePolicyPreset } from "../../../code/policy-contracts";
import type { CodeReviewComment } from "../../../code/review-contracts";
import type { CodeRunnerMetrics } from "../../../code/scheduling-contracts";
import type { SettingFieldDef } from "../settings/_components/setting-field";
import { CODE_LIMIT_KEYS } from "./area";
import type { CodeAreaData } from "./data";

const h = (seed: string) => seed.repeat(64).slice(0, 64);
/** The moment the tests and pictures freeze their clocks at; freshness values count back from it, so they read "4 minutes ago". */
export const FIXTURE_NOW = Date.parse("2026-11-01T12:10:00.000Z");
const ago = (minutes: number) => new Date(FIXTURE_NOW - minutes * 60_000).toISOString();

export const FIXTURE_PEOPLE = {
  ben: "11111111-1111-4111-8111-111111111111",
  lea: "22222222-2222-4222-8222-222222222222",
  tom: "33333333-3333-4333-8333-333333333333",
  jana: "44444444-4444-4444-8444-444444444444",
  mia: "55555555-5555-4555-8555-555555555555",
} as const;
export const FIXTURE_GROUPS = { buchhaltung: "66666666-6666-4666-8666-666666666666", praktikum: "77777777-7777-4777-8777-777777777777" };
const V = {
  rueckruf3: "a0000000-0000-4000-8000-000000000003",
  rueckruf2: "a0000000-0000-4000-8000-000000000002",
  rueckruf4: "a0000000-0000-4000-8000-000000000004",
  lieferzeit1: "b0000000-0000-4000-8000-000000000001",
  rechnungen2: "c0000000-0000-4000-8000-000000000002",
  wochenbericht3: "d0000000-0000-4000-8000-000000000003",
};
export const FIXTURE_VERSIONS = V;

export const fixtureSummary = (): CodeAdminSummary => ({
  approvals: 4,
  decisions: 7,
  reports: 1,
  paused: 3,
  codes: 14,
  groups: 2,
  cleanup: 2,
});

export const fixtureApprovals = (): CodeAdminApproval[] => [
  {
    activeNumber: 2,
    approvalId: "e0000000-0000-4000-8000-000000000001",
    codeId: "c_rueck",
    versionId: V.rueckruf3,
    number: 3,
    title: "Rückruf bestätigen",
    author: { id: FIXTURE_PEOPLE.lea, name: "Lea Muster", avatarHash: null },
    owner: { kind: "resource", ref: { type: "mail.mailbox", id: "m_info" } },
    ownerName: "Postfach info@moebel-beispiel.de",
    mainChange: "Darf neu Aufgaben anlegen im Space Logistik",
    reason: { row: "silent_shared", label: "braucht die Freigabe" },
    submittedAt: "2026-11-01T11:10:00.000Z",
    rows: ["silent_shared"],
    stat: { first: false, added: 3, removed: 1, lines: 41, files: 1 },
  },
  {
    approvalId: "e0000000-0000-4000-8000-000000000002",
    codeId: "c_liefer",
    versionId: V.lieferzeit1,
    number: 1,
    title: "Lieferzeit beantworten",
    author: { id: FIXTURE_PEOPLE.tom, name: "Tom Beispiel", avatarHash: null },
    owner: { kind: "person", userId: FIXTURE_PEOPLE.tom },
    ownerName: "Tom Beispiel",
    mainChange: "Darf Unterhaltungen der Logistik zuweisen",
    reason: { row: "silent_shared", label: "braucht die Freigabe" },
    submittedAt: "2026-11-01T08:10:00.000Z",
    rows: ["silent_shared"],
    stat: { first: true, added: 20, removed: 0, lines: 20, files: 1 },
  },
  {
    approvalId: "e0000000-0000-4000-8000-000000000003",
    codeId: "c_rechn",
    versionId: V.rechnungen2,
    number: 2,
    title: "Rechnungen an die Buchhaltung",
    author: { id: FIXTURE_PEOPLE.tom, name: "Tom Beispiel", avatarHash: null },
    owner: { kind: "resource", ref: { type: "spaces.space", id: "k7qm2x9a" } },
    ownerName: null,
    mainChange: "Darf neu api.buchhaltung-beispiel.de aufrufen",
    reason: { row: "internet", label: "braucht die Freigabe" },
    submittedAt: "2026-10-31T15:42:00.000Z",
    rows: ["internet"],
    stat: { first: false, added: 2, removed: 1, lines: 28, files: 1 },
  },
  {
    approvalId: "e0000000-0000-4000-8000-000000000004",
    codeId: "c_woche",
    versionId: V.wochenbericht3,
    number: 3,
    title: "Wochenbericht Vertrieb",
    author: { id: FIXTURE_PEOPLE.lea, name: "Lea Muster", avatarHash: null },
    owner: { kind: "person", userId: FIXTURE_PEOPLE.lea },
    ownerName: "Lea Muster",
    mainChange: "Darf neu Gustav fragen",
    reason: { row: "ai", label: "braucht die Freigabe" },
    submittedAt: "2026-10-31T09:05:00.000Z",
    rows: ["ai"],
    stat: { first: false, added: null, removed: null, lines: 64, files: 2 },
  },
];

export const fixtureDecided = (): CodeAdminDecided[] => [
  {
    codeId: "c_termin",
    versionId: "f0000000-0000-4000-8000-000000000001",
    number: 2,
    title: "Termin-Antworten",
    approved: true,
    outcome: "approved",
    mine: false,
    author: { id: FIXTURE_PEOPLE.lea, name: "Lea Muster", avatarHash: null },
    owner: { kind: "resource", ref: { type: "mail.mailbox", id: "m_info" } },
    ownerName: "Postfach info@moebel-beispiel.de",
    soleAdmin: false,
    decidedBy: "Ben Schulz",
    decidedAt: "2026-10-30T10:00:00.000Z",
  },
  {
    codeId: "c_portal",
    versionId: "f0000000-0000-4000-8000-000000000002",
    number: 1,
    title: "Kundenportal-Eingang",
    approved: false,
    outcome: "changes_requested",
    mine: true,
    author: { id: FIXTURE_PEOPLE.tom, name: "Tom Beispiel", avatarHash: null },
    // Submitted by Tom for Lea's personal Code: two people, two names.
    owner: { kind: "person", userId: FIXTURE_PEOPLE.lea },
    ownerName: "Lea Muster",
    soleAdmin: false,
    decidedBy: "Jana Probe",
    decidedAt: "2026-10-29T14:20:00.000Z",
  },
  {
    codeId: "c_anfrag",
    versionId: "f0000000-0000-4000-8000-000000000003",
    number: 4,
    title: "Anfragen sortieren",
    approved: true,
    outcome: "approved",
    mine: false,
    author: { id: FIXTURE_PEOPLE.lea, name: "Lea Muster", avatarHash: null },
    owner: { kind: "person", userId: FIXTURE_PEOPLE.lea },
    ownerName: "Lea Muster",
    soleAdmin: true,
    decidedBy: "Ben Schulz",
    decidedAt: "2026-10-21T08:30:00.000Z",
  },
];

const before = `import { app, ai, owner } from "@sdk";

// Bei neuer Mail in info@ (der Besitzer dieses Codes)
app.schedule({ name: "schedule-0", cron: "*/15 * * * *" }, async () => {
  const messages = await owner.message.list({ unread: true });
  for (const msg of messages) {
    if (msg.labels.includes("Newsletter")) continue;
    const kind = await ai.classify({ text: msg.text, labels: ["Rückruf", "Sonstiges"] });
    if (kind !== "Rückruf") continue;
    await owner.draft.create({ replyTo: msg.id, text: "Wir rufen Sie zurück." });
  }
});`;
const after = `import { app, ai, owner, spaces } from "@sdk";

// Bei neuer Mail in info@ (der Besitzer dieses Codes)
app.schedule({ name: "schedule-0", cron: "*/15 * * * *" }, async () => {
  const messages = await owner.message.list({ unread: true });
  for (const msg of messages) {
    if (msg.labels.includes("Newsletter")) continue;
    if (msg.from.noReply) continue; // keine Antwort an no-reply-Adressen
    const kind = await ai.classify({ text: msg.text, labels: ["Rückruf", "Sonstiges"] });
    if (kind !== "Rückruf") continue;
    await spaces.space("sp_2lg8").task.create({ title: \`Rückruf: \${msg.from.name}\`, idempotencyKey: msg.id });
    await owner.conversation.tag({ conversationId: msg.conversationId, add: ["Rückruf"] });
  }
});`;
const diffLines = () => {
  const old = before.split("\n");
  const neu = after.split("\n");
  const rows: { kind: "same" | "add" | "del"; text: string }[] = [];
  rows.push(
    ...neu.slice(0, 6).map((text, i) => ({ kind: i === 0 ? ("del" as const) : ("same" as const), text: i === 0 ? old[0]! : text })),
  );
  rows.splice(1, 0, { kind: "add", text: neu[0]! });
  rows.push({ kind: "add", text: neu[6]! });
  rows.push({ kind: "same", text: neu[7]! }, { kind: "same", text: neu[8]! });
  rows.push({ kind: "del", text: old[8]! });
  rows.push({ kind: "add", text: neu[9]! }, { kind: "add", text: neu[10]! });
  rows.push(...neu.slice(11).map((text) => ({ kind: "same" as const, text })));
  return rows;
};

/** A Space the Code follows events of, named by type and ID as any foreign place is. */
const FIXTURE_SPACE_TARGET = {
  key: "spaces.space\u0000k7qm2x9a",
  ref: { type: "spaces.space", id: "k7qm2x9a" },
  title: null,
  typeTitle: "Space",
  icon: "ti ti-layout-board",
  own: false,
  href: "/app/spaces/k7qm2x9a",
};

/** Detail variants of one review the captures and tests switch to. */
export type FixtureReviewVariant =
  | "normal"
  | "first"
  | "newer"
  | "own"
  | "sole"
  | "soleApproved"
  | "difffail"
  | "approved"
  | "rejected"
  | "changes"
  | "withdrawn"
  | "cli"
  | "nocomments"
  | "noexamples"
  | "followup"
  | "long";

export const FIXTURE_COMMENT_IDS = {
  first: "c1000000-0000-4000-8000-000000000001",
  reply: "c1000000-0000-4000-8000-000000000002",
  other: "c1000000-0000-4000-8000-000000000003",
};
/** Two threads on version 3: Ben's with Jana's reply on the new task line, and Jana's own on the internet call. */
export const fixtureComments = (): CodeReviewComment[] => [
  {
    id: FIXTURE_COMMENT_IDS.first,
    author: { id: FIXTURE_PEOPLE.ben, name: "Ben Schulz", avatarHash: null },
    createdAt: "2026-11-01T11:40:00.000Z",
    body: "Hier bekommt jede ungelesene Mail eine Aufgabe, nicht nur ein Rückrufwunsch.",
    parentId: null,
    path: "code.ts",
    line: 11,
  },
  {
    id: FIXTURE_COMMENT_IDS.reply,
    author: { id: FIXTURE_PEOPLE.jana, name: "Jana Probe", avatarHash: null },
    createdAt: "2026-11-01T11:55:00.000Z",
    body: "Sehe ich auch so. Das fordere ich an.",
    parentId: FIXTURE_COMMENT_IDS.first,
    path: "code.ts",
    line: 11,
  },
  {
    id: FIXTURE_COMMENT_IDS.other,
    author: { id: FIXTURE_PEOPLE.jana, name: "Jana Probe", avatarHash: null },
    createdAt: "2026-11-01T11:59:00.000Z",
    body: "Reicht der Buchhaltung die Nummer der Aufgabe, oder braucht sie den Namen?",
    parentId: null,
    path: "code.test.ts",
    line: 3,
  },
];

const list = <T>(items: T[]) => ({ items, more: 0, moreText: null });
/** The version in words, as Core presents it, for "Rückruf bestätigen" version 3. */
export const fixtureReadModel = (noExamples = false): CodeVersionReadModel => ({
  versionId: V.rueckruf3,
  number: 3,
  submittedAt: "2026-11-01T11:10:00.000Z",
  locale: "de",
  description: {
    state: "visible",
    text: "Legt werktags um 8 Uhr für jede ungelesene Mail im Eingang eine Aufgabe „Rückruf“ im Space Logistik an und markiert die Unterhaltung. Wird im Space Ankauf eine Aufgabe fällig, meldet sie das an die Buchhaltung.",
    modelLabel: "KI-Erklärung, nicht von Cloud geprüft",
  },
  assurance: "Cloud prüft Zugriffe und Auslöser, nicht das Verhalten.",
  mayDo: list([
    { text: "Mail: Mails auflisten, Unterhaltungen markieren im Postfach info@moebel-beispiel.de" },
    { text: "Spaces: Aufgaben anlegen im Space Logistik, Aufgaben lesen im Space Ankauf" },
    { text: "Internet: api.buchhaltung-beispiel.de, ohne Secret" },
  ]),
  timing: list([{ text: "Mo–Fr um 08:00" }, { text: "wenn im Space Ankauf eine Aufgabe fällig wird" }]),
  changes: {
    state: "changed",
    text: "gegenüber Version 2",
    rows: list([
      { kind: "add", text: "Darf neu Aufgaben anlegen im Space Logistik", note: "Für andere sichtbar" },
      { kind: "add", text: "Darf neu Unterhaltungen markieren im Postfach info@moebel-beispiel.de" },
      { kind: "remove", text: "Darf nicht mehr Entwürfe anlegen" },
      { kind: "same", text: "Läuft Mo–Fr um 08:00" },
      { kind: "same", text: "Darf Mails auflisten im Postfach info@moebel-beispiel.de" },
      { kind: "same", text: "Darf api.buchhaltung-beispiel.de aufrufen" },
    ]),
    assurance: "Cloud prüft Zugriffe und Auslöser, nicht das Verhalten.",
  },
  examples: noExamples
    ? { state: "none", passed: 0, total: 0, summary: "Keine Beispiele", explanation: "", items: [] }
    : {
        state: "passed",
        passed: 3,
        total: 3,
        summary: "3 von 3 Beispielen erfolgreich",
        explanation:
          "Gustav denkt sich Fälle aus und lässt die Automation mit erfundenen Daten laufen. Erfolgreich heißt: Sie hat getan, was Gustav für den Fall erwartet hat. Nichts davon passiert wirklich.",
        items: [
          {
            name: "Werktag mit 1 ungelesenen Mail",
            modelLabel: "von Gustav erdacht",
            state: "succeeded",
            status: "Erfolgreich",
            sentence: "1 Aufgabe im Space Logistik angelegt, 1 Unterhaltung markiert.",
            differences: [],
          },
          {
            name: "Werktag ohne ungelesene Mail",
            modelLabel: "von Gustav erdacht",
            state: "succeeded",
            status: "Erfolgreich",
            sentence: "Nichts geändert.",
            differences: [],
          },
          {
            name: "Aufgabe im Space Ankauf wird fällig",
            modelLabel: "von Gustav erdacht",
            state: "succeeded",
            status: "Erfolgreich",
            sentence: "1 Meldung an api.buchhaltung-beispiel.de gesendet.",
            differences: [],
          },
        ],
      },
  notices: list([]),
});
const fixtureReadModelFirst = (): CodeVersionReadModel => ({
  ...fixtureReadModel(),
  versionId: V.lieferzeit1,
  number: 1,
  description: {
    state: "visible",
    text: "Weist jede neue Mail mit „Lieferzeit“ im Betreff der Logistik zu.",
    modelLabel: "KI-Erklärung, nicht von Cloud geprüft",
  },
  mayDo: list([{ text: "Mail: Unterhaltungen lesen und zuweisen" }]),
  timing: list([{ text: "wenn eine Mail im Postfach von Tom Beispiel ankommt" }]),
  changes: {
    state: "first",
    text: "erste Version, alles ist neu",
    rows: list([
      { kind: "add", text: "Läuft, wenn eine Mail im Postfach von Tom Beispiel ankommt" },
      { kind: "add", text: "Darf Unterhaltungen der Logistik zuweisen", note: "Für andere sichtbar" },
    ]),
    assurance: "Cloud prüft Zugriffe und Auslöser, nicht das Verhalten.",
  },
  examples: {
    state: "passed",
    passed: 2,
    total: 2,
    summary: "2 von 2 Beispielen erfolgreich",
    explanation: "",
    items: [],
  },
});

export const fixtureApprovalDetail = (variant: FixtureReviewVariant = "normal"): CodeAdminApprovalDetail => {
  const first = variant === "first";
  const decided = variant === "approved" || variant === "soleApproved" || variant === "rejected" || variant === "changes";
  return {
    approvalId: "e0000000-0000-4000-8000-000000000001",
    status:
      variant === "approved" || variant === "soleApproved"
        ? "approved"
        : variant === "rejected"
          ? "rejected"
          : variant === "changes"
            ? "changes_requested"
            : variant === "withdrawn"
              ? "withdrawn"
              : "pending",
    origin:
      variant === "cli"
        ? { kind: "cli" }
        : { kind: "ai_chat", conversationId: "c0ffee00-0000-4000-8000-000000000001", automaticAfterReview: false },
    access: first
      ? []
      : [
          { title: "Mails auflisten", kind: "query", area: "Postfach info@moebel-beispiel.de", file: "code.ts", line: 5 },
          { title: "Aufgaben anlegen", kind: "action", area: "Space Logistik", file: "code.ts", line: 11 },
        ],
    summary: "Legt für eingehende Mails Aufgaben in der Logistik an.",
    activeVersion: first ? null : { id: V.rueckruf2, number: 2 },
    comments: {
      items: variant === "nocomments" || first ? [] : fixtureComments(),
      nextBefore: variant === "long" ? FIXTURE_COMMENT_IDS.first : null,
      total: variant === "nocomments" || first ? 0 : variant === "long" ? 23 : 3,
    },
    previousChangesRequest:
      variant === "followup"
        ? {
            versionId: V.rueckruf2,
            number: 2,
            message: "Bitte nur für Mails mit einem Rückrufwunsch eine Aufgabe anlegen.",
            comments: fixtureComments().map(({ path: _path, line: _line, ...comment }) => comment),
            nextBefore: null,
          }
        : null,
    readModel: first ? fixtureReadModelFirst() : fixtureReadModel(variant === "noexamples"),
    authorAvatarHash: null,
    code: {
      id: first ? "c_liefer" : "c_rueck",
      title: first ? "Lieferzeit beantworten" : "Rückruf bestätigen",
      owner: { kind: "resource", ref: { type: "mail.mailbox", id: "m_info" } },
      state: "active",
    },
    ownerName: "info@moebel-beispiel.de",
    version: {
      id: first ? V.lieferzeit1 : V.rueckruf3,
      number: first ? 1 : 3,
      submittedAt: first ? "2026-11-01T08:10:00.000Z" : "2026-11-01T11:10:00.000Z",
      author:
        variant === "own" || variant === "sole" || variant === "soleApproved"
          ? { id: FIXTURE_PEOPLE.ben, name: "Ben Schulz" }
          : first
            ? { id: FIXTURE_PEOPLE.tom, name: "Tom Beispiel" }
            : { id: FIXTURE_PEOPLE.lea, name: "Lea Muster" },
    },
    binding: {
      codeId: first ? "c_liefer" : "c_rueck",
      versionId: first ? V.lieferzeit1 : V.rueckruf3,
      sourceHash: h("91ad4c"),
      bundleHash: h("7c2ef0"),
      manifestHash: h("5b1e"),
      comparisonVersionId: first ? null : V.rueckruf2,
      comparisonSourceHash: first ? null : h("44aa"),
      comparisonBundleHash: first ? null : h("19c0"),
    },
    comparison: first ? null : { versionId: V.rueckruf2, number: 2, decidedAt: "2026-10-21T09:00:00.000Z", decidedBy: "Ben Schulz" },
    files:
      variant === "difffail"
        ? null
        : first
          ? [{ path: "code.ts", lines: before.split("\n").map((text) => ({ kind: "add" as const, text })) }]
          : [
              { path: "code.ts", lines: diffLines() },
              {
                path: "code.test.ts",
                lines: ['import { test } from "@sdk/test";', "", 'test("Rückruf", async () => {});'].map((text) => ({
                  kind: "same" as const,
                  text,
                })),
              },
            ],
    staleComparison: false,
    automations: [
      { entrypoint: "lieferungenEintragen", title: "Lieferungen eintragen", cron: "0 8 * * 1-5" },
      { entrypoint: "legacyJob" },
      { entrypoint: "wochenbericht", cron: "0 8 * * 1" },
      {
        entrypoint: "event:spaces.item.due@1:place:0",
        event: { type: "spaces.item.due", title: "Aufgabe fällig", place: FIXTURE_SPACE_TARGET },
      },
    ],
    permissions: first
      ? [
          { operation: "mail.message.list", target: { type: "mail.mailbox", id: "m_info" }, file: "code.ts", line: 5, change: "added" },
          { operation: "mail.draft.create", target: { type: "mail.mailbox", id: "m_info" }, file: "code.ts", line: 10, change: "added" },
        ]
      : [
          { operation: "spaces.task.create", target: { type: "spaces.space", id: "sp_2lg8" }, file: "code.ts", line: 11, change: "added" },
          {
            operation: "mail.conversation.tag",
            target: { type: "mail.mailbox", id: "m_info" },
            file: "code.ts",
            line: 12,
            change: "added",
          },
          { operation: "mail.message.list", target: { type: "mail.mailbox", id: "m_info" }, file: "code.ts", line: 5, change: "same" },
          { operation: "mail.draft.create", target: { type: "mail.mailbox", id: "m_info" }, file: "code.ts", line: 10, change: "removed" },
        ],
    why: [{ row: "silent_shared", source: "default", groups: [] }],
    ai: true,
    database: !first,
    newer:
      variant === "newer" ? { versionId: V.rueckruf4, number: 4, author: "Lea Muster", submittedAt: "2026-11-01T11:40:00.000Z" } : null,
    canApprove: variant !== "own" && !decided,
    own: variant === "own" || variant === "sole" || variant === "soleApproved",
    soleAdminNotice: variant === "sole" ? "Du gibst deinen eigenen Code frei. Es gibt keinen zweiten Cloud-Admin, der ihn prüft." : null,
    decision:
      variant === "approved" || variant === "soleApproved"
        ? {
            approved: true,
            outcome: "approved",
            comment: null,
            soleAdmin: variant === "soleApproved",
            decidedBy: FIXTURE_PEOPLE.ben,
            decidedAt: "2026-11-01T12:20:00.000Z",
            label: "",
            decidedByName: "Ben Schulz",
          }
        : variant === "changes" || variant === "rejected"
          ? {
              approved: false,
              outcome: variant === "changes" ? "changes_requested" : "rejected",
              comment:
                variant === "changes"
                  ? "Bitte nur für Mails mit einem Rückrufwunsch eine Aufgabe anlegen, nicht für jede ungelesene Mail."
                  : "Rückrufe legen wir bei uns nicht automatisch an. Bitte sprecht das erst mit der Logistik ab.",
              soleAdmin: false,
              decidedBy: FIXTURE_PEOPLE.jana,
              decidedAt: "2026-11-01T13:01:00.000Z",
              label: "",
              decidedByName: "Jana Probe",
            }
          : null,
    evidence: first
      ? {
          version: 1,
          tests: { state: "passed", passed: 7, total: 7, error: null },
          trial: { runs: 7, calls: [{ operation: "mail.draft.create", count: 4 }] },
        }
      : {
          version: 1,
          tests: { state: "passed", passed: 9, total: 9, error: null },
          trial: {
            runs: 9,
            calls: [
              { operation: "spaces.task.create", count: 6 },
              { operation: "mail.message.list", count: 9 },
            ],
          },
        },
    comparisonEvidence: first
      ? null
      : {
          version: 1,
          tests: { state: "passed", passed: 7, total: 7, error: null },
          trial: {
            runs: 7,
            calls: [
              { operation: "mail.draft.create", count: 6 },
              { operation: "mail.message.list", count: 7 },
            ],
          },
        },
    explanation: first
      ? "Fragt jemand in info@ nach einer Lieferzeit, legt der Code einen Entwurf mit der Antwort an."
      : "Bittet jemand in info@ um Rückruf, legt der Code eine Aufgabe in Space Logistik an und taggt die Unterhaltung.",
    internet: first ? [] : ["https://api.buchhaltung-beispiel.de", "https://bank.example", "https://status.example:8443"],
    secrets: first
      ? []
      : [
          {
            name: "BUCHHALTUNG_TOKEN",
            origin: "https://api.buchhaltung-beispiel.de",
            pathPrefix: "/v1",
            headers: ["authorization"],
            binding_revision: "a0000000-0000-4000-8000-000000000001",
          },
        ],
    titles: {
      operations: {
        "spaces.task.create": "Aufgabe anlegen",
        "mail.conversation.tag": "Unterhaltung taggen",
        "mail.message.list": "Mails auflisten",
        "mail.draft.create": "Entwurf anlegen",
      },
      types: { "spaces.space": "Space", "mail.mailbox": "Postfach" },
    },
  };
};

const code = (
  id: string,
  title: string,
  owner: CodeAdminCode["owner"],
  ownerName: string | null,
  status: CodeAdminCode["status"],
  lastRun: string | null,
  pauseReason: string | null = null,
): CodeAdminCode => ({
  id,
  title,
  owner,
  ownerName,
  activeVersionNumber: status === "draft" ? null : 1,
  pending:
    status === "waiting"
      ? { id: id === "c_rechn" ? FIXTURE_VERSIONS.rechnungen2 : FIXTURE_VERSIONS.rueckruf3, number: id === "c_rechn" ? 2 : 3 }
      : null,
  createdBy: "Lea Muster",
  reported: id === "c_rechn",
  state: status === "waiting" ? "active" : status,
  status,
  pauseReason,
  pausedByName: null,
  lastRun: lastRun
    ? { at: lastRun, state: "succeeded", trigger: id === "c_auftrag" ? "path" : id === "c_woche" ? "schedule" : "event" }
    : null,
});
export const fixtureCodes = (): CodeAdminCode[] => [
  code(
    "c_anfrag",
    "Anfragen sortieren",
    { kind: "resource", ref: { type: "mail.mailbox", id: "m_info" } },
    "info@moebel-beispiel.de",
    "active",
    ago(4),
  ),
  code("c_auftrag", "Auftragsboard", { kind: "person", userId: FIXTURE_PEOPLE.mia }, "Mia Koch", "active", ago(70)),
  code("c_portal", "Kundenportal-Eingang", { kind: "app", appId: "werkstatt" }, null, "draft", null),
  code(
    "c_liefer",
    "Lieferschein bei Abschluss",
    { kind: "person", userId: FIXTURE_PEOPLE.tom },
    "Tom Beispiel",
    "paused",
    ago(60 * 26),
    "policy_changed",
  ),
  code(
    "c_rechn",
    "Rechnungen an die Buchhaltung",
    { kind: "resource", ref: { type: "mail.mailbox", id: "m_rechn" } },
    "rechnung@moebel-beispiel.de",
    "waiting",
    ago(12),
  ),
  code(
    "c_rueck",
    "Rückruf bestätigen",
    { kind: "resource", ref: { type: "mail.mailbox", id: "m_info" } },
    "info@moebel-beispiel.de",
    "waiting",
    ago(9),
  ),
  code("c_termin", "Termin-Antworten", { kind: "person", userId: FIXTURE_PEOPLE.lea }, "Lea Muster", "active", ago(60)),
  code(
    "c_woche",
    "Wochenbericht Vertrieb",
    { kind: "person", userId: FIXTURE_PEOPLE.lea },
    "Lea Muster",
    "paused",
    ago(60 * 24 * 5),
    "policy_changed",
  ),
  code("c_urlaub", "Urlaubsanträge vorsortieren", { kind: "person", userId: FIXTURE_PEOPLE.jana }, "Jana Probe", "active", ago(35)),
  code("c_wartung", "Wartungstermine erinnern", { kind: "app", appId: "werkstatt" }, null, "active", ago(18)),
  code(
    "c_aufgabe",
    "Aufgaben aus Mails anlegen",
    { kind: "resource", ref: { type: "spaces.space", id: "s_logistik" } },
    "Space Logistik",
    "active",
    ago(3),
  ),
  code("c_bericht", "Monatsbericht Werkstatt", { kind: "app", appId: "werkstatt" }, null, "deleting", ago(60 * 24 * 9)),
  code("c_eingang", "Eingangsrechnungen prüfen", { kind: "person", userId: FIXTURE_PEOPLE.ben }, "Ben Schulz", "active", ago(26)),
  code("c_notiz", "Notizen zusammenfassen", { kind: "person", userId: FIXTURE_PEOPLE.mia }, "Mia Koch", "draft", null),
];
export const fixtureCodeDetail = (codeId = "c_rechn"): CodeAdminCodeDetail => {
  const base = fixtureCodes().find((code) => code.id === codeId) ?? fixtureCodes()[4]!;
  // The app's Code tried to create a task in a space that has not added its service account.
  const refused = base.owner.kind === "app";
  return {
    code: { ...base, activeVersionNumber: 1, createdAt: "2026-10-20T09:00:00.000Z", serviceAccountHandle: "code-7k2q9m4xwt" },
    database: {
      bytes: 1048576,
      limit: 104857600,
      state: "ready",
      owner: { reserved: 209715200, limit: 1048576000 },
    },
    pendingVersionId: base.pending?.id ?? null,
    versions: [
      {
        authorName: "Tom Beispiel",
        version: {
          id: V.rechnungen2,
          codeId: base.id,
          number: 2,
          sourceHash: h("aa"),
          bundleHash: h("bb"),
          files: ["code.ts"],
          sourceBytes: 1200,
          bundleBytes: 3400,
          manifestAvailable: true,
          createdBy: FIXTURE_PEOPLE.tom,
          createdAt: "2026-10-31T15:42:00.000Z",
        },
        binding: {
          codeId: base.id,
          versionId: V.rechnungen2,
          sourceHash: h("aa"),
          bundleHash: h("bb"),
          manifestHash: h("cc"),
          comparisonVersionId: null,
          comparisonSourceHash: null,
          comparisonBundleHash: null,
        },
        status: "pending",
        approvalId: "e0000000-0000-4000-8000-000000000003",
        decision: null,
      },
      {
        authorName: "Tom Beispiel",
        version: {
          id: "c0000000-0000-4000-8000-000000000001",
          codeId: base.id,
          number: 1,
          sourceHash: h("dd"),
          bundleHash: h("ee"),
          files: ["code.ts"],
          sourceBytes: 1100,
          bundleBytes: 3300,
          manifestAvailable: true,
          createdBy: FIXTURE_PEOPLE.tom,
          createdAt: "2026-10-20T09:00:00.000Z",
        },
        binding: {
          codeId: base.id,
          versionId: "c0000000-0000-4000-8000-000000000001",
          sourceHash: h("dd"),
          bundleHash: h("ee"),
          manifestHash: h("ff"),
          comparisonVersionId: null,
          comparisonSourceHash: null,
          comparisonBundleHash: null,
        },
        status: "approved",
        approvalId: null,
        decision: {
          approved: true,
          outcome: "approved",
          comment: null,
          soleAdmin: true,
          decidedBy: FIXTURE_PEOPLE.ben,
          decidedAt: "2026-10-20T10:00:00.000Z",
          label: "Selbst freigegeben (einziger Admin)",
        },
      },
    ],
    // The newest finished run is the failed one when the app's Code was refused.
    runs: ((runs: CodeAdminCodeDetail["runs"]) => (refused ? [{ ...runs[1]!, createdAt: "2026-11-01T09:10:00.000Z" }, runs[0]!] : runs))([
      {
        id: "90000000-0000-4000-8000-000000000001",
        codeId: base.id,
        versionId: "c0000000-0000-4000-8000-000000000001",
        trigger: "event",
        entrypoint: "event:spaces.item.due@1:place:0",
        // Named from the version it ran, as its automation is on the Code page.
        automation: {
          entrypoint: "event:spaces.item.due@1:place:0",
          event: { type: "spaces.item.due", title: "Aufgabe fällig", place: FIXTURE_SPACE_TARGET },
        },
        state: "succeeded",
        outcome: "succeeded",
        createdAt: "2026-11-01T07:42:00.000Z",
        startedAt: "2026-11-01T07:42:01.000Z",
        endedAt: "2026-11-01T07:42:03.000Z",
        firstRefusedCallOrdinal: null,
        rerunOf: null,
        rerunByName: null,
      },
      {
        id: "90000000-0000-4000-8000-000000000002",
        codeId: base.id,
        versionId: "c0000000-0000-4000-8000-000000000001",
        trigger: "manual",
        entrypoint: "default",
        state: "failed",
        outcome: "failed",
        createdAt: "2026-10-31T16:10:00.000Z",
        startedAt: "2026-10-31T16:10:01.000Z",
        endedAt: "2026-10-31T16:10:02.000Z",
        firstRefusedCallOrdinal: refused ? 2 : null,
        rerunOf: null,
        rerunByName: null,
      },
    ]),
    cleanup: [],
    refusal: refused
      ? {
          editor: true,
          refusal: {
            kind: "target_refused",
            runId: "90000000-0000-4000-8000-000000000002",
            versionId: "c0000000-0000-4000-8000-000000000001",
            call: {
              capability: "spaces.task.create",
              title: "Aufgabe erstellen",
              target: {
                key: "spaces.space\u0000k7qm2x9a",
                ref: { type: "spaces.space", id: "k7qm2x9a" },
                title: null,
                typeTitle: "Space",
                icon: "ti ti-layout-kanban",
                own: false,
                href: "/app/spaces/k7qm2x9a",
              },
            },
          },
        }
      : null,
  };
};

export const fixturePolicy = (): CodeAdminPolicy => {
  const definition = codePolicyPreset("admin");
  definition.preset = "custom";
  definition.rules.push(
    { groupId: FIXTURE_GROUPS.buchhaltung, row: "ask_deletes", value: "never" },
    { groupId: FIXTURE_GROUPS.buchhaltung, row: "silent_shared", value: "automatic" },
    { groupId: FIXTURE_GROUPS.praktikum, row: "ask_sends", value: "never" },
    { groupId: FIXTURE_GROUPS.praktikum, row: "internet", value: "never" },
  );
  return {
    policy: { revision: 7, definition, updatedBy: FIXTURE_PEOPLE.jana, updatedAt: "2026-10-30T14:00:00.000Z" },
    updatedByName: "Jana Probe",
    usage: {
      read: 7,
      silent_you: 3,
      silent_draft: 2,
      silent_shared: 4,
      ask_deletes: 1,
      ask_involves_people: 2,
      ask_keeps_working: 1,
      ai: 5,
      internet: 2,
    },
    groups: [
      { id: FIXTURE_GROUPS.buchhaltung, name: "Buchhaltung", rules: 2, members: 6, parents: ["Verwaltung"] },
      { id: FIXTURE_GROUPS.praktikum, name: "Praktikum", rules: 2, members: 3, parents: [] },
    ],
  };
};

export const fixtureEffective = (): CodeAdminEffective => ({
  person: { id: FIXTURE_PEOPLE.tom, name: "Tom Beispiel" },
  groups: [
    { id: FIXTURE_GROUPS.buchhaltung, name: "Buchhaltung", parents: ["Verwaltung"] },
    { id: FIXTURE_GROUPS.praktikum, name: "Praktikum", parents: [] },
  ],
  rows: [
    { row: "read", value: "automatic", source: "default", groups: [] },
    { row: "silent_you", value: "automatic", source: "default", groups: [] },
    { row: "silent_draft", value: "automatic", source: "default", groups: [] },
    { row: "silent_shared", value: "automatic", source: "group", groups: ["Buchhaltung"] },
    { row: "ask_sends", value: "never", source: "veto", groups: ["Praktikum"] },
    { row: "ask_deletes", value: "never", source: "veto", groups: [] },
    { row: "ask_cannot_undo", value: "never", source: "veto", groups: [] },
    { row: "ask_involves_people", value: "never", source: "veto", groups: [] },
    { row: "ask_changes_access", value: "never", source: "veto", groups: [] },
    { row: "ask_keeps_working", value: "never", source: "veto", groups: [] },
    { row: "ask_sensitive", value: "never", source: "veto", groups: [] },
    { row: "ask_app_asks", value: "never", source: "veto", groups: [] },
    { row: "ai", value: "admin", source: "default", groups: [] },
    { row: "internet", value: "never", source: "veto", groups: ["Praktikum"] },
  ],
});

export const fixtureCleanup = (): CodeCleanupJob[] => [
  {
    id: "70000000-0000-4000-8000-000000000001",
    codeId: "c_altpost",
    title: "Code von alt@",
    kind: "code.delete",
    state: "waiting",
    attempts: 3,
    lastError: "code_activation_draining",
    nextAttemptAt: "2026-11-01T12:30:00.000Z",
    createdAt: "2026-11-01T09:00:00.000Z",
  },
  {
    id: "70000000-0000-4000-8000-000000000002",
    codeId: "c_altpost",
    title: "Code von alt@",
    kind: "code.delete",
    state: "pending",
    attempts: 0,
    lastError: null,
    nextAttemptAt: "2026-11-01T09:00:00.000Z",
    createdAt: "2026-11-01T09:00:00.000Z",
  },
];

export const fixtureRunners = (empty = false): CodeRunnerMetrics =>
  empty
    ? { queued: 3, running: 0, oldestWaitingMs: 95_000, instances: 0, freeSlots: 0, runners: [], nextCursor: null }
    : {
        queued: 5,
        running: 7,
        oldestWaitingMs: 4_200,
        instances: 3,
        freeSlots: 5,
        slots: 12,
        runners: [
          {
            instanceId: "8a3c1e20-5d1b-4c2f-9a10-1b2c3d4e5f60",
            freeSlots: 1,
            busySlots: 3,
            lastSeenAt: new Date(FIXTURE_NOW - 8_000).toISOString(),
          },
          {
            instanceId: "9b4d2f31-6e2c-4d30-8b21-2c3d4e5f6071",
            freeSlots: 0,
            busySlots: 4,
            lastSeenAt: new Date(FIXTURE_NOW - 5_000).toISOString(),
          },
          {
            instanceId: "ac5e3042-7f3d-4e41-9c32-3d4e5f607182",
            freeSlots: 4,
            busySlots: 0,
            lastSeenAt: new Date(FIXTURE_NOW - 2_000).toISOString(),
          },
        ],
        nextCursor: null,
      };

export const fixtureHistory = (): CodeAdminPolicyChange[] => [
  {
    at: "2026-10-30T14:00:00.000Z",
    by: "Jana Probe",
    revision: 7,
    preset: null,
    changes: [
      { group: "Praktikum", row: "ask_sends", before: null, after: "never" },
      { group: "Praktikum", row: "internet", before: null, after: "never" },
    ],
  },
  {
    at: "2026-10-28T09:12:00.000Z",
    by: "Ben Schulz",
    revision: 6,
    preset: { before: "admin", after: "custom" },
    changes: [{ group: null, row: "silent_shared", before: "automatic", after: "admin" }],
  },
  {
    at: "2026-10-20T08:00:00.000Z",
    by: "Jana Probe",
    revision: 5,
    preset: { before: "open", after: "admin" },
    changes: (
      [
        "silent_shared",
        "ask_deletes",
        "ask_cannot_undo",
        "ask_involves_people",
        "ask_changes_access",
        "ask_keeps_working",
        "ask_sensitive",
      ] as const
    ).map((row) => ({ group: null, row, before: "automatic" as const, after: "admin" as const })),
  },
];

/** Every part loaded; tests replace single parts to reach a state. */
export const fixtureData = (): CodeAreaData => ({
  summary: fixtureSummary(),
  approvals: { items: fixtureApprovals(), nextCursor: null },
  decided: { items: fixtureDecided(), nextCursor: null },
  approval: null,
  codes: { items: fixtureCodes(), total: 14, owners: 7, nextCursor: null },
  code: null,
  policy: fixturePolicy(),
  effective: null,
  history: { items: fixtureHistory(), nextPage: null },
  databases: {
    items: [
      {
        codeId: "c_rueck",
        title: "Rückruf bestätigen",
        owner: "Lea Muster",
        bytes: 4194304,
        since: "2026-11-01T12:00:00.000Z",
        deleteAt: "2026-12-01T12:00:00.000Z",
        lastAccess: "2026-10-30T09:00:00.000Z",
        namespace: "code_c_rueck_fixture",
      },
      {
        codeId: "c_altlist",
        title: "Alte Lieferantenliste",
        owner: "Tom Beispiel",
        bytes: 22_020_096,
        since: "2026-10-12T08:00:00.000Z",
        deleteAt: "2026-11-11T08:00:00.000Z",
        lastAccess: "2026-10-11T17:20:00.000Z",
        namespace: "code_c_altlist_fixture",
      },
      {
        codeId: "c_messe",
        title: "Messe-Anmeldungen 2025",
        owner: "Postfach messe@example.org",
        bytes: 786_432,
        since: "2026-09-30T10:00:00.000Z",
        deleteAt: null,
        lastAccess: null,
        namespace: "code_c_messe_fixture",
      },
      {
        codeId: "c_inventur",
        title: "Inventur Lager Süd",
        owner: "Mia Koch",
        bytes: null,
        since: "2026-10-28T06:00:00.000Z",
        deleteAt: "2026-11-27T06:00:00.000Z",
        lastAccess: "2026-10-27T15:45:00.000Z",
        namespace: "code_c_inventur_fixture",
      },
    ],
    nextCursor: null,
  },
  cleanup: { items: fixtureCleanup(), nextCursor: null },
  runners: fixtureRunners(),
  limits: [],
});

/** States the captures and tests switch with `?state=`. */
export const CODE_FIXTURE_STATES = [
  "normal",
  "empty",
  "fail",
  "noperm",
  "first",
  "newer",
  "own",
  "sole",
  "soleApproved",
  "difffail",
  "approved",
  "missing",
  "conflict",
  "savefail",
  "saving",
  "lost",
  "changes",
  "rejected",
  "withdrawn",
  "cli",
  "nocomments",
  "noexamples",
  "followup",
  "long",
  "worst",
  "huge",
] as const;
export type CodeFixtureState = (typeof CODE_FIXTURE_STATES)[number];

const limitEntries = (locale: string): SettingFieldDef[] =>
  [...CODE_LIMIT_KEYS].map((key) => {
    const definition = CORE_SETTINGS[key];
    const de = definition.presentation.translations.de;
    return {
      key,
      label: locale === "de" ? de.label : definition.label,
      description: locale === "de" ? de.description : definition.description,
      kind: definition.kind,
      value: definition.default,
      default: definition.default,
      resetValue: definition.default,
      valueSource: "default",
      resetValueSource: "default",
      isCustom: false,
      unreadable: false,
      group: key.split(".")[0]!,
      min: "min" in definition ? definition.min : undefined,
      max: "max" in definition ? definition.max : undefined,
    };
  });

/** The page data for one fixture state and URL. */
export function codeFixtureData(state: CodeFixtureState, query: Record<string, string | undefined>, locale = "de"): CodeAreaData {
  const data = fixtureData();
  data.limits = limitEntries(locale);
  if (state === "worst") return worstData(data, query);
  if (state === "empty")
    return {
      ...data,
      summary: { approvals: 0, decisions: 0, reports: 0, paused: 0, codes: 0, groups: 0, cleanup: 0 },
      approvals: { items: [], nextCursor: null },
      decided: { items: [], nextCursor: null },
      codes: { items: [], total: 0, owners: 0, nextCursor: null },
      databases: { items: [], nextCursor: null },
      cleanup: { items: [], nextCursor: null },
      history: { items: [], nextPage: null },
      runners: fixtureRunners(true),
      policy: data.policy !== null && data.policy !== "failed" && data.policy !== "missing" ? { ...data.policy, groups: [] } : data.policy,
    };
  if (state === "fail")
    return {
      ...data,
      approvals: "failed",
      decided: "failed",
      codes: "failed",
      policy: "failed",
      databases: "failed",
      cleanup: "failed",
      history: "failed",
      runners: "failed",
      limits: "failed",
      ...(query.sec === "code" && query.id ? { code: fixtureCodeDetail(query.id) } : {}),
    };
  if (query.sec === "approvals" && query.id) {
    const variant = query.id === FIXTURE_VERSIONS.lieferzeit1 ? "first" : state;
    const variants: readonly FixtureReviewVariant[] = [
      "first",
      "newer",
      "own",
      "sole",
      "soleApproved",
      "difffail",
      "approved",
      "rejected",
      "changes",
      "withdrawn",
      "cli",
      "nocomments",
      "noexamples",
      "followup",
      "long",
    ];
    data.approval = state === "missing" ? "missing" : fixtureApprovalDetail(variants.find((entry) => entry === variant) ?? "normal");
  }
  if (state === "huge") return hugeData(data);
  // A title long enough to wrap next to its version, as in the walkthrough.
  if (state === "long" && (query.sec ?? "approvals") === "approvals" && !query.id)
    data.approvals = {
      items: fixtureApprovals().map((entry, index) =>
        index === 0 ? { ...entry, title: "Rückrufe bestätigen – wöchentliche Aufgabe im Space Kundendienst Nord" } : entry,
      ),
      nextCursor: null,
    };
  // In the decided list the chips are short: a title as long as the walkthrough's fits beside them.
  if (
    state === "long" &&
    (query.sec ?? "approvals") === "approvals" &&
    query.tab === "decided" &&
    data.decided &&
    typeof data.decided !== "string"
  )
    data.decided.items = data.decided.items.map((entry, index) =>
      index === 0 ? { ...entry, title: "Backups prüfen – wöchentliche Aufgabe im Space Betrieb" } : entry,
    );
  if (state === "long" && query.sec === "history") data.history = { items: [...fixtureHistory(), ...fixtureHistory()], nextPage: 2 };
  if (query.sec === "code" && query.id) data.code = state === "missing" ? "missing" : fixtureCodeDetail(query.id);
  if ((query.list ?? query.sec) === "code" && (query.status || query.view)) {
    const codes = data.codes;
    if (codes !== null && codes !== "failed" && codes !== "missing")
      data.codes = {
        ...codes,
        items: codes.items.filter((code) => (!query.status || code.status === query.status) && (!query.view || code.reported)),
        total: codes.items.filter((code) => (!query.status || code.status === query.status) && (!query.view || code.reported)).length,
      };
  }
  if (query.sec === "effective" && query.id) data.effective = state === "missing" ? "missing" : fixtureEffective();
  return data;
}

const LONG = "Eingangsrechnungen der Niederlassung Nord-Ost automatisch prüfen, kontieren und an die Buchhaltung weiterleiten";
const UNBROKEN = "rechnungseingang.niederlassung-nord-ost.buchhaltung@verwaltung.example.org";

/** break-ui: long and one-letter names, unbreakable addresses, missing names, non-Latin text, emoji, huge numbers. */
function worstData(data: CodeAreaData, query: Record<string, string | undefined>): CodeAreaData {
  const approvals = fixtureApprovals();
  const worstApprovals: CodeAdminApproval[] = [
    {
      ...approvals[0]!,
      title: LONG,
      ownerName: UNBROKEN,
      author: { id: FIXTURE_PEOPLE.lea, name: "Maximiliane-Theodora von Hohenzollern-Sigmaringen" },
    },
    { ...approvals[1]!, title: "X", author: { id: null, name: null }, ownerName: null, number: 1234 },
    { ...approvals[2]!, title: "請求書を経理に転送する 📨", author: { id: FIXTURE_PEOPLE.mia, name: "李小龍" } },
    { ...approvals[3]!, title: "🧾🧾🧾", reason: null },
  ];
  const codes = fixtureCodes();
  const worstCodes: CodeAdminCode[] = [
    { ...codes[0]!, title: LONG, ownerName: UNBROKEN },
    { ...codes[1]!, title: "Q", ownerName: null },
    { ...codes[2]!, title: "Ежедневный отчёт для склада 🏭" },
    { ...codes[3]!, title: "😀", lastRun: { at: ago(1), state: "failed", trigger: "manual" } },
    ...codes.slice(4),
  ];
  const runners = fixtureRunners();
  return {
    ...data,
    summary: { approvals: 12_345, decisions: 98_765, reports: 987, paused: 654, codes: 1_234_567, groups: 999, cleanup: 10_001 },
    approvals: { items: worstApprovals, nextCursor: "2026-11-01T11:10:00.123456Z|e0000000-0000-4000-8000-000000000001" },
    codes: { items: worstCodes, total: 1_234_567, owners: 98_765, nextCursor: "eyJ0IjoiWiJ9" },
    approval:
      query.sec === "approvals" && query.id
        ? (() => {
            const detail = fixtureApprovalDetail("normal");
            return { ...detail, code: { ...detail.code, title: LONG }, ownerName: UNBROKEN };
          })()
        : null,
    code:
      query.sec === "code" && query.id
        ? (() => {
            const detail = fixtureCodeDetail(query.id);
            return {
              ...detail,
              code: { ...detail.code, title: LONG, ownerName: UNBROKEN },
              database: detail.database ? { ...detail.database, bytes: 104_857_599, limit: 104_857_600 } : detail.database,
            };
          })()
        : null,
    databases: {
      items: [
        {
          codeId: "c_worst",
          title: LONG,
          owner: UNBROKEN,
          bytes: 987_654_321_098,
          since: "2026-01-01T00:00:00.000Z",
          deleteAt: null,
          lastAccess: null,
          namespace: "code_c_worst_fixture",
        },
        {
          codeId: "c_x",
          title: "X",
          owner: "李",
          bytes: 0,
          since: "2026-11-01T00:00:00.000Z",
          deleteAt: "2026-12-01T00:00:00.000Z",
          lastAccess: "2026-11-01T00:00:00.000Z",
          namespace: "code_c_x_fixture",
        },
      ],
      nextCursor: "c_zzzz",
    },
    cleanup: {
      items: [
        { ...fixtureCleanup()[0]!, title: LONG, attempts: 9_999 },
        { ...fixtureCleanup()[1]!, title: "Ö" },
      ],
      nextCursor: "70000000-0000-4000-8000-000000000009",
    },
    runners: {
      ...runners,
      queued: 99_999,
      oldestWaitingMs: 7_200_000,
      instances: 128,
      freeSlots: 0,
      slots: 4_096,
      runners: runners.runners.map((runner) => ({ ...runner, freeSlots: 0, busySlots: 999 })),
    },
    history: {
      items: [
        { ...fixtureHistory()[0]!, by: "Maximiliane-Theodora von Hohenzollern-Sigmaringen" },
        { ...fixtureHistory()[2]!, by: null },
      ],
      nextPage: 2,
    },
    policy:
      data.policy !== null && data.policy !== "failed" && data.policy !== "missing"
        ? {
            ...data.policy,
            updatedByName: "李小龍",
            usage: { ...data.policy.usage, read: 1_234_567 },
            groups: [
              {
                id: FIXTURE_GROUPS.buchhaltung,
                name: `${LONG} 👥`,
                rules: 17,
                members: 123_456,
                parents: ["Verwaltung", "Niederlassung Nord-Ost", "Holding"],
              },
              { id: FIXTURE_GROUPS.praktikum, name: "Ü", rules: 0, members: 0, parents: [] },
            ],
          }
        : data.policy,
  };
}

/**
 * 25,000 automations, 980 waiting approvals and 4,000 cleanup jobs: the server reads every list in pages (20 rows, cleanup
 * 50), so the first response stays bounded and scrolling requests subsequent pages.
 */
function hugeData(data: CodeAreaData): CodeAreaData {
  const base = fixtureCodes();
  const page = (start: number) =>
    Array.from({ length: 20 }, (_, index) => {
      const source = base[(start + index) % base.length]!;
      return { ...source, id: `c_h${String(start + index).padStart(5, "0")}`, title: `${source.title} ${start + index + 1}` };
    });
  return {
    ...data,
    approval:
      data.approval && typeof data.approval === "object"
        ? {
            ...data.approval,
            access: [
              ...Array.from({ length: 200 }, (_, index) => ({
                title: `Beleg ${index} lesen`,
                file: "belege.ts",
                line: index + 1,
                area: "Werkstatt",
                kind: "query" as const,
              })),
              ...(data.approval.access ?? []),
            ],
          }
        : data.approval,
    summary: { approvals: 980, decisions: 250, reports: 12, paused: 8, codes: 25_000, groups: 40, cleanup: 4_000 },
    codes: { items: page(0), total: 25_000, owners: 640, nextCursor: "eyJ0IjoiSCJ9" },
    approvals: { items: fixtureApprovals(), nextCursor: "2026-11-01T11:10:00.123456Z|e0000000-0000-4000-8000-000000000001" },
  };
}
