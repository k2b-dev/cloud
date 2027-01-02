import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { renderedText, withoutComments } from "../../../../../../scripts/fixtures/rendered-markup";
import { registerSsrTestPlugin } from "../../../../../ui/test/ssr-test-plugin";
import { type CodePageFixtureState, codePageFixture } from "../code-page.fixture";
import type { CodePageData, CodePageReady } from "../data";
import { codeRightsProvenanceFixture } from "./rights-provenance.fixture";

const root = mkdtempSync(resolve(tmpdir(), "cloud-code-rights-render-"));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
registerSsrTestPlugin({ dev: true, rootDir: root });

const { default: CodeProject } = await import("./CodeProject");
const { LocaleProvider } = await import("@k2b/ui");

type Props = Parameters<typeof CodeProject>[0];

const html = (props: Props, locale = "de") =>
  withoutComments(
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return createComponent(CodeProject, props);
        },
      }),
    ),
  );
const words = (markup: string) => renderedText(markup, " ").replace(/\s+/g, " ");

/** The registry's names of the fixture's operations: Mail's two Actions and one Query, Spaces' Action. */
const operationLabels: CodePageReady["operationLabels"] = {
  "mail.conversation.tag": { title: "Unterhaltungen markieren", app: "Mail", kind: "action" },
  "mail.conversation.assign": { title: "Unterhaltungen zuweisen", app: "Mail", kind: "action" },
  "mail.conversation.list": { title: "Unterhaltungen lesen", app: "Mail", kind: "query" },
  "spaces.task.create": { title: "Aufgabe erstellen", app: "Spaces", kind: "action" },
};
const account: NonNullable<CodePageReady["account"]> = {
  principal: { type: "service_account", serviceAccountId: "30000000-0000-4000-8000-000000000001" },
  status: "active",
  display: {
    displayName: "Code von info@",
    serviceAccountOwner: "code",
    serviceAccountDescription: "Dienstkonto eines Postfachs",
    serviceAccountHandle: "code-7k2q9m4xwt",
  },
};

/** A fixture on the Rights tab with its state changed. */
const rights = (state: CodePageFixtureState, patch: Partial<CodePageReady> = {}, data: Partial<CodePageData> = {}): CodePageData => {
  const base = codePageFixture(state, "de");
  if (base.state.kind !== "ready") throw new Error("Expected a ready fixture");
  const targets = base.state.targets?.map((row) =>
    row.target.key === "own" ? { ...row, operations: ["mail.conversation.list", ...row.operations] } : row,
  );
  return { ...base, tab: "rights", ...data, state: { ...base.state, targets: targets ?? null, operationLabels, ...patch } };
};

/** Personal Code whose newest run was refused at the Space. */
const personalRefused = (): CodePageData => {
  const refused = rights("refused");
  const base = rights("personal");
  if (refused.state.kind !== "ready" || base.state.kind !== "ready") throw new Error("Expected ready fixtures");
  return {
    ...base,
    state: {
      ...base.state,
      // The refusal and its canonical rights snapshot belong to the same active version.
      active: refused.state.active,
      versions: refused.state.versions,
      words: refused.state.words,
      targets: refused.state.targets,
      refusal: refused.state.refusal,
      runs: refused.state.runs,
    },
  };
};
/** The refused Space without a page of its type. */
const withoutPage = (data: CodePageData): CodePageData => {
  if (data.state.kind !== "ready") return data;
  const bare = <T extends { href: string | null }>(target: T): T => ({ ...target, href: null });
  const refusal = data.state.refusal;
  return {
    ...data,
    state: {
      ...data.state,
      targets: data.state.targets?.map((row) => ({ ...row, target: bare(row.target) })) ?? null,
      refusal: refusal?.call?.target ? { ...refusal, call: { ...refusal.call, target: bare(refusal.call.target) } } : refusal,
    },
  };
};

/** Section titles in order. */
const sections = (markup: string) => [...markup.matchAll(/<h2 id="cp-rx-[^"]*"[^>]*>(.*?)<\/h2>/g)].map((match) => words(match[1]!).trim());
/** The rights of one group as "title | where | state". */
const group = (markup: string, title: string) => {
  const start = markup.indexOf(`<h3 class="cp-gtitle">${title}</h3>`);
  if (start < 0) return null;
  const list = markup.slice(start, markup.indexOf("</ul>", start));
  return [...list.matchAll(/<li class="cp-grant"[^>]*>(.*?)<\/li>/g)].map(
    (match) =>
      [...match[1]!.matchAll(/<span class="cp-[wo]"[^>]*>(.*?)<\/span>/g)].map((part) => words(part[1]!).trim()).join(" | ") +
      (match[1]!.includes("Zugriff fehlt") ? " | Zugriff fehlt" : ""),
  );
};
const rightsTab = (markup: string) => /<a href="[^"]*\?tab=rights"[^>]*>(.*?)<\/a>/.exec(markup)?.[1] ?? "";

describe("CodeProject rights tab", () => {
  test("page access states the platform condition once regardless of the number of routes", () => {
    for (const locale of ["de", "en"]) {
      const data = rights("routes");
      const markup = words(html({ data }, locale));
      const label =
        locale === "de"
          ? "angemeldet, ohne Gäste; Code kann einschränken · Daten nur mit Leserecht"
          : "signed in, no guests; Code may restrict · data only with read access";
      expect(markup.split(label)).toHaveLength(2);
      expect(markup).not.toContain(locale === "de" ? "Zielgruppe" : "audience");
      expect(markup).not.toContain(locale === "de" ? "alle Angemeldeten" : "everyone signed in");
    }
  });
  test("page access uses one member sentence for mixed page options", () => {
    for (const locale of ["de", "en"]) {
      const original = rights("routes");
      if (original.state.kind !== "ready") throw new Error("Expected a ready fixture");
      for (const patch of [{ audience: "owner-data" as const }, { method: "ALL" }]) {
        const data = rights("routes", {
          automations: original.state.automations!.map((item) =>
            item.entrypoint === "route:GET:/rechnung" ? { ...item, route: { ...item.route!, ...patch } } : item,
          ),
        });
        const markup = words(html({ data }, locale));
        const member = locale === "de" ? "angemeldet, ohne Gäste; Code kann einschränken" : "signed in, no guests; Code may restrict";
        expect(markup.split(member)).toHaveLength(2);
        expect(markup).not.toContain(locale === "de" ? "Daten nur mit Leserecht" : "data only with read access");
      }
    }
  });
  test("public page options do not change the member-page sentence", () => {
    const data = rights("routes");
    if (data.state.kind !== "ready") throw new Error("Expected a ready fixture");
    data.state.automations!.push({
      entrypoint: "route:GET:/public",
      kind: "route",
      cron: null,
      isNew: false,
      lastRun: null,
      route: { method: "GET", path: "/public", public: true, audience: "owner-data" },
    });
    const markup = words(html({ data }));
    expect(markup).toContain("angemeldet, ohne Gäste; Code kann einschränken · Daten nur mit Leserecht");
  });
  test("a pending first version never supplies the active rights; a missing active snapshot stays unavailable", () => {
    const data = rights("approval");
    if (data.state.kind !== "ready") throw new Error("Expected a ready fixture");
    data.state.code = { ...data.state.code, activeVersionId: null };
    data.state.active = null;
    const pending = html({ data });
    expect(words(pending)).toContain("Es ist noch keine Version aktiv.");
    expect(group(pending, "Lesen")).toBeNull();
    expect(group(pending, "Ändern")).toBeNull();
    data.state.code = { ...data.state.code, activeVersionId: "missing-active-version" };
    const missing = html({ data });
    expect(words(missing)).toContain("Die Rechte der aktiven Version lassen sich gerade nicht lesen.");
    expect(group(missing, "Lesen")).toBeNull();
  });

  test("current rights keep one provenance line and share one active approval fact", () => {
    const data = codeRightsProvenanceFixture();
    if (data.state.kind !== "ready" || !data.state.words?.current?.mayDo.rights) throw new Error("Missing fixture");
    // Neither operation names nor page-local registry labels choose whether a right needs approval.
    data.state.operationLabels = {};
    const markup = html({ data });
    expect(group(markup, "Mit Freigabe")).toEqual(["Aufgabe erstellen | Spaces · Space Logistik"]);
    expect(group(markup, "Nicht mehr angefordert")).toBeNull();
    expect(words(markup)).not.toContain("Unterhaltungen verschieben");
    expect(words(markup).match(/Version 4 freigegeben 28.10. von Ben Schulz/g)).toHaveLength(1);
    expect(words(markup)).toContain("Aus der aktiven Version 4. Rechte „Mit Freigabe“ muss jemand beim Einschalten bestätigen.");
    const meta = [...markup.matchAll(/<span class="cp-right-history"[^>]*>(.*?)<\/span>/g)].map((match) => words(match[1]!));
    expect(meta).toHaveLength(4);
    expect(meta.every((text) => /^zuerst in Version \d+$/.test(text))).toBe(true);
    const detailed = data.state.words.current.mayDo.rights;
    detailed.items[0] = {
      ...detailed.items[0]!,
      policy: null,
      target: null,
      targetLabel: "Ziel nicht sichtbar",
      introduced: null,
    };
    detailed.more = 7;
    detailed.moreText = "7 weitere";
    const unknown = html({ data });
    expect(group(unknown, "Weitere Rechte")).toEqual(["Unterhaltungen lesen | Ziel nicht sichtbar"]);
    expect(words(unknown)).toContain("Versionsherkunft nicht verfügbar");
    expect(words(unknown)).toContain("7 weitere");
    detailed.items[0] = { ...detailed.items[0]!, policy: "never" };
    const forbidden = html({ data });
    expect(group(forbidden, "Nicht erlaubt")).toEqual(["Unterhaltungen lesen | Ziel nicht sichtbar"]);
    expect(group(forbidden, "Lesen")).toBeNull();
    detailed.items = [detailed.items[0]!];
    // Omitted rights may need approval; a truncated list cannot claim there are none.
    expect(group(html({ data }), "Mit Freigabe")).toBeNull();
    delete data.state.words.current.mayDo.rights;
    expect(words(html({ data }))).toContain("Die Rechte der aktiven Version lassen sich gerade nicht lesen.");
  });

  test("a right reintroduced in version 4 names its first declaration in version 2 without claiming continuous access", () => {
    const data = codeRightsProvenanceFixture();
    if (data.state.kind !== "ready" || !data.state.words?.current?.mayDo.rights) throw new Error("Missing fixture");
    const model = data.state.words.current;
    const right = model.mayDo.rights!.items[1]!;
    // The canonical history keeps version 2 even after version 3 dropped it and version 4 requested it again.
    model.mayDo.rights!.items = [
      {
        ...right,
        introduced: { id: "00000000-0000-4000-8000-000100000002", number: 2, at: "2026-10-10T09:00:00.000Z" },
        removedIn: null,
      },
    ];
    const markup = html({ data });
    expect(group(markup, "Ändern")).toEqual(["Unterhaltungen markieren | Mail · info@moebel-beispiel.de"]);
    expect(words(markup)).toContain("Aus der aktiven Version 4.");
    expect(words(markup)).toContain("zuerst in Version 2");
    expect(words(markup)).not.toContain("seit Version 2");
    expect(words(html({ data }, "en"))).toContain("first in version 2");
    expect(words(html({ data }, "en"))).not.toContain("since version 2");
  });

  test("revoked approvals replace provenance with one red date and never invent a recovery action", () => {
    const data = codeRightsProvenanceFixture("de", true);
    const markup = html({ data });
    const meta = [...markup.matchAll(/<span class="cp-right-history" data-tone="bad">(.*?)<\/span>/g)].map((match) => words(match[1]!));
    expect(meta).toEqual(Array(4).fill("Zugriff entzogen am 29.10."));
    expect(words(markup)).not.toContain("Jana Probe");
    expect(words(markup)).not.toContain("zuerst in Version");
    expect(words(markup)).not.toContain("Zugriff geben");
  });

  test("shows runs-as, what the Code may do grouped into reading and changing, who sees it and its secrets", () => {
    const noSecrets = { items: [], more: false, selected: null, notice: null, latest: null };
    const markup = html({ data: rights("overview", { secrets: noSecrets }) });
    expect(sections(markup)).toEqual(["Läuft als", "Was der Code darf", "Wer den Code sieht", "Secrets"]);
    const text = words(markup);
    expect(text).toContain("Der Code läuft als eigenes Dienstkonto.");
    expect(text).toContain("Dienstkonto Code von info@moebel-beispiel.de");
    expect(text).toContain("Kennung code-7k2q9m4xwt");
    expect(text).toContain("zuerst in Version 1");
    expect(text).toContain("Aus der aktiven Version 4.");
    expect(group(markup, "Lesen")).toEqual(["Unterhaltungen lesen | Mail · info@moebel-beispiel.de"]);
    expect(group(markup, "Ändern")).toEqual([
      "Unterhaltungen markieren | Mail · info@moebel-beispiel.de",
      "Unterhaltungen zuweisen | Mail · info@moebel-beispiel.de",
      "Aufgabe erstellen | Spaces · Space Logistik",
    ]);
    // No state is claimed for a right nobody refused.
    expect(text).not.toContain("Zugriff fehlt");
    expect(text).toContain("Code ansehen und bearbeiten wer info@moebel-beispiel.de verwaltet");
    expect(text).toContain("Öffentliche Routen keine");
    // Secrets: the explanation stands on the left, on the right the state and the deed.
    expect(text).toContain("Secrets Niemand kann die Werte nach dem Speichern lesen. Im Log sind sie geschwärzt. Keine. Secret hinzufügen");
    // No approval without a waiting version, and no dot on the tab.
    expect(markup).not.toContain('id="cp-rx-approval"');
    expect(rightsTab(markup)).not.toContain("cp-dot");
  });

  test("every refused right offers one way on: Give access, who manages it, the handle, else the run", () => {
    const row = (markup: string) => /<li class="cp-grant" data-refused="">(.*?)<\/li>/.exec(markup)?.[1] ?? "";
    const access = { types: ["spaces.space"], open: async () => false };
    // The app opens the target's access dialog for the active Code account.
    const give = row(html({ data: rights("refused", { account }), access }));
    expect(group(html({ data: rights("refused", { account }), access }), "Ändern")).toContain(
      "Aufgabe erstellen | Spaces · Space Logistik | Zugriff fehlt",
    );
    expect(words(give)).toContain("Zugriff geben");
    // Without that dialog, or without the account (Core gave none, or it is disabled): the target's page.
    for (const data of [
      rights("refused", { account }),
      rights("refused", { account: null }, {}),
      rights("refused", { account: { ...account, status: "disabled" } }),
    ]) {
      const markup = row(html({ data, access: data.state.kind === "ready" && data.state.account ? undefined : access }));
      expect(words(markup)).toContain("Wer es verwaltet ›");
      expect(markup).toContain('href="/app/spaces/Lg8x2q"');
    }
    // Without a page of the target: the handle; personal Code has none and leads to the refused run.
    const bare = withoutPage(rights("refused", { account }));
    expect(words(row(html({ data: bare })))).toContain("Kennung kopieren");
    const personalBare = withoutPage(personalRefused());
    const run = row(html({ data: personalBare }));
    expect(words(run)).toContain("Lauf ansehen ›");
    expect(run).toContain("tab=runs&amp;run=");
    expect(words(row(html({ data: personalRefused() })))).toContain("Wer es verwaltet ›");
    // The refusal sits on its right; no second notice repeats it.
    expect(html({ data: rights("refused", { account }) })).not.toContain("cloud-code__refusal");
  });

  test("secrets stand as flat rows with where they go, Replace and a menu; one without a value says so", () => {
    const markup = html({ data: rights("secrets-missing", {}, { tab: "secrets" }) });
    const section = markup.slice(markup.indexOf('id="cp-rx-secrets"'));
    const rows = [...section.matchAll(/<li class="cp-grant"[^>]*>(.*?)<\/li>/g)].map((match) => words(match[1]!).trim());
    expect(rows[0]).toStartWith("BUCHHALTUNG_TOKEN Geht nur an api.buchhaltung-beispiel.de");
    expect(rows[0]).toContain("Ersetzen");
    expect(rows[1]).toStartWith("BANK_TOKEN Geht nur an bank.example");
    expect(rows[1]).toContain("Kein Wert Wert eintragen");
    expect(words(section)).toContain("Secret hinzufügen");
    // No v1 card or lede inside the section.
    expect(section).not.toContain("cloud-code__lede");
    expect(section).not.toContain("cloud-code__secrets");
  });

  test("a refusal no right carries keeps the shared refusal notice", () => {
    const base = rights("refused-policy");
    if (base.state.kind !== "ready" || !base.state.refusal) throw new Error("Expected a refusal");
    const markup = html({ data: rights("refused-policy", { refusal: { ...base.state.refusal, kind: "policy" } }) });
    expect(markup).toContain("cloud-code__refusal");
    expect(markup).not.toContain('data-refused=""');
  });

  test("the head notes missing access on every tab, links to Rights and puts a red dot on its tab", () => {
    for (const tab of ["overview", "runs", "rights"] as const) {
      const markup = html({ data: rights("overview", { attentionReasons: ["access_missing"] }, { tab }) });
      const note = /<p class="cp-problem" data-tone="bad">(.*?)<\/p>/.exec(markup)?.[1] ?? "";
      expect(words(note)).toContain(
        "Zugriff fehlt: Ein Lauf ist fehlgeschlagen, weil „Code von info@moebel-beispiel.de“ etwas nicht darf, das er braucht.",
      );
      expect(note).toContain('href="/app/mail/Mb4kd2/code?tab=rights"');
      expect(words(note)).toContain("Zugriff geben");
      expect(rightsTab(markup)).toContain('class="cp-dot" data-tone="bad"');
    }
  });

  test("the head names the rule when a run wrote into the chat of a shared agent, and speaks of no missing access", () => {
    const attentionReasons = ["run_failed", "chat_of_shared_agent"];
    const note = (data: CodePageData, locale: string) => {
      const markup = html({ data }, locale);
      expect(rightsTab(markup)).not.toContain('data-tone="bad"');
      return /<p class="cp-problem" data-tone="bad">(.*?)<\/p>/.exec(markup)?.[1] ?? "";
    };
    for (const tab of ["overview", "runs", "rights"] as const) {
      const de = note(rights("personal", { attentionReasons }, { tab }), "de");
      expect(words(de).trim()).toBe(
        "Der Lauf ist fehlgeschlagen: Code schreibt nur in Chats von Agenten, die dir allein gehören. Dieser Chat gehört zu einem geteilten Agenten. Ändere den Code so, dass er in einen Chat eines deiner eigenen Agenten schreibt. Lauf ansehen",
      );
      expect(de).toMatch(/href="[^"]*\?tab=runs&amp;filter=failed"/);
      expect(words(note(rights("personal", { attentionReasons }, { tab }), "en")).trim()).toBe(
        "The run failed: Code writes only into chats of agents that belong to you alone. This chat belongs to a shared agent. Change the Code so that it writes into a chat of one of your own agents. See run",
      );
    }
    // Somebody with whom the Code is shared reads whose agents count.
    const shared = rights("personal", { attentionReasons });
    shared.owner = { ...shared.owner, runsAs: { name: "Anna Example" } };
    expect(words(note(shared, "de"))).toContain("deshalb muss der Code in einen anderen schreiben.");
    expect(words(note(shared, "en"))).toContain("so the Code has to write into another one.");
  });

  test("with the refused run loaded, the head names what is missing and when it failed", () => {
    const ran = /Der Lauf (heute|am \d\d\.\d\d\.) um \d{1,2}:\d\d ist deshalb fehlgeschlagen\./;
    const note = (data: CodePageData) => words(/<p class="cp-problem" data-tone="bad">(.*?)<\/p>/.exec(html({ data }))?.[1] ?? "");
    const own = note(rights("refused", {}, { tab: "overview" }));
    expect(own).toContain("„Code von info@moebel-beispiel.de“ hat keinen Zugriff auf Space Lg8x2q.");
    expect(own).toMatch(ran);
    const mine = note(personalRefused());
    expect(mine).toContain("Das eigene Konto hat keinen Zugriff auf Space Lg8x2q.");
    expect(mine).toMatch(ran);
    expect(mine).toContain("Rechte ansehen");
  });

  test("personal Code runs as its person, shows its Code ID and belongs to that person alone", () => {
    const markup = html({ data: rights("personal") });
    const text = words(markup);
    expect(text).toContain("Persönlicher Code läuft unter dem eigenen Konto und hat höchstens dessen Rechte.");
    expect(text).toContain("Läuft als eigenes Konto");
    expect(text).toContain("Code-ID");
    expect(text).toContain("Dieser persönliche Code gehört allein dem eigenen Konto.");
    expect(text).toContain("Code ansehen und bearbeiten nur das eigene Konto");
    const missing = html({ data: rights("personal", { attentionReasons: ["access_missing"] }) });
    expect(words(missing)).toContain("Ein Lauf ist fehlgeschlagen, weil dem eigenen Konto eine erforderliche Berechtigung fehlt.");
    expect(words(missing)).toContain("Rechte ansehen");
  });
});

describe("CodeProject approval in Rights", () => {
  test("a version that waits for approval stands first in Rights; the head leads there and the tab carries a warn dot", () => {
    const markup = html({ data: rights("approval") });
    expect(sections(markup)[0]).toBe("Freigabe");
    // Flat in its section: no card of the v1 page.
    expect(markup).not.toContain("cloud-code__approval");
    expect(words(markup)).toContain("Version 5 ·");
    // The head's primary (beside Gustav's plum deed) and its note lead to Rights, no longer to the versions.
    expect(markup).toMatch(
      /<a[^>]*data-variant="primary"[^>]*href="\/app\/mail\/Mb4kd2\/code\?tab=rights"|<a[^>]*href="\/app\/mail\/Mb4kd2\/code\?tab=rights"[^>]*data-variant="primary"/,
    );
    const note = /<p class="cp-problem" data-tone="warn">(.*?)<\/p>/.exec(markup)?.[1] ?? "";
    expect(words(note)).toContain("Version 5 wartet auf Freigabe.");
    expect(words(note)).toContain("Ansehen");
    expect(note).toContain("?tab=rights");
    expect(rightsTab(markup)).toContain('class="cp-dot" data-tone="warn"');
    // A version the viewer switches on: "Freigabe ansehen" on every tab, beside Rights' own blue switch not twice.
    const review = (markup: string) =>
      /<a[^>]*data-variant="primary"[^>]*>(?:(?!<\/a>).)*Freigabe ansehen/.test(markup) ||
      /<a[^>]*href="[^"]*\?tab=rights"[^>]*data-variant="primary"/.test(markup);
    for (const tab of ["overview", "runs", "routes", "code"] as const)
      expect(review(html({ data: rights("waiting", {}, { tab }) }))).toBe(true);
    expect(review(html({ data: rights("waiting") }))).toBe(false);
    expect(words(html({ data: rights("waiting") }))).toContain("Version 5 einschalten");
    // Waiting for approval wins over missing access in the head.
    const both = html({ data: rights("approval", { attentionReasons: ["access_missing"] }) });
    expect(both).not.toContain('class="cp-problem" data-tone="bad"');
  });
});
