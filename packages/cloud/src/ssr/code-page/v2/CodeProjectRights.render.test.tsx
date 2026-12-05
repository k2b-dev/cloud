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
    serviceAccountKind: "code",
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
  test("shows runs-as, what the Code may do grouped into reading and changing, who sees it and its secrets", () => {
    const markup = html({ data: rights("overview") });
    expect(sections(markup)).toEqual(["Läuft als", "Was der Code darf", "Wer den Code sieht", "Secrets"]);
    const text = words(markup);
    expect(text).toContain("Der Code läuft als eigenes Dienstkonto.");
    expect(text).toContain("Dienstkonto Code von info@moebel-beispiel.de");
    expect(text).toContain("Kennung code-7k2q9m4xwt");
    expect(text).toContain("Aus der aktiven Version 4.");
    expect(group(markup, "Lesen")).toEqual(["Unterhaltungen lesen | Mail · info@moebel-beispiel.de"]);
    expect(group(markup, "Ändern")).toEqual([
      "Unterhaltungen markieren | Mail · info@moebel-beispiel.de",
      "Unterhaltungen zuweisen | Mail · info@moebel-beispiel.de",
      "Aufgabe erstellen | Spaces · Space Lg8x2q",
    ]);
    // No state is claimed for a right nobody refused.
    expect(text).not.toContain("Zugriff fehlt");
    expect(text).toContain("Code ansehen und bearbeiten wer info@moebel-beispiel.de verwaltet");
    expect(text).toContain("Öffentliche Routen keine");
    // No approval without a waiting version, and no dot on the tab.
    expect(markup).not.toContain('id="cp-rx-approval"');
    expect(rightsTab(markup)).not.toContain("cp-dot");
  });

  test("a refused right says Access missing and offers the handle when the app opens no access dialog for it", () => {
    const markup = html({ data: rights("refused", { account }) });
    expect(group(markup, "Ändern")).toContain("Aufgabe erstellen | Spaces · Space Lg8x2q | Zugriff fehlt");
    const row = /<li class="cp-grant" data-refused="">(.*?)<\/li>/.exec(markup)?.[1] ?? "";
    expect(words(row)).toContain("Kennung kopieren");
    expect(words(row)).not.toContain("Zugriff geben");
    // The refusal sits on its right; no second notice repeats it.
    expect(markup).not.toContain("cloud-code__refusal");
  });

  test("with the app's access dialog for the target and the Code account, the refused right offers Give access", () => {
    const access = { types: ["spaces.space"], open: async () => false };
    const row = /<li class="cp-grant" data-refused="">(.*?)<\/li>/.exec(html({ data: rights("refused", { account }), access }))?.[1] ?? "";
    expect(words(row)).toContain("Zugriff geben");
    expect(words(row)).not.toContain("Kennung kopieren");
    // Without the account (Core gave none, or it is disabled) the handle stays the way.
    for (const missing of [null, { ...account, status: "disabled" as const }]) {
      const fallback = /<li class="cp-grant" data-refused="">(.*?)<\/li>/.exec(
        html({ data: rights("refused", { account: missing }), access }),
      )?.[1];
      expect(words(fallback ?? "")).toContain("Kennung kopieren");
    }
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

  test("personal Code runs as its person, shows its Code ID and belongs to that person alone", () => {
    const markup = html({ data: rights("personal") });
    const text = words(markup);
    expect(text).toContain("Persönlicher Code läuft als die Person, der er gehört. Er kann nie mehr als du.");
    expect(text).toContain("Läuft als du");
    expect(text).toContain("Code-ID");
    expect(text).toContain("Persönlicher Code gehört nur dir.");
    expect(text).toContain("Code ansehen und bearbeiten nur du");
    const missing = html({ data: rights("personal", { attentionReasons: ["access_missing"] }) });
    expect(words(missing)).toContain("Zugriff fehlt: Ein Lauf ist fehlgeschlagen, weil du etwas nicht darfst, das dein Code braucht.");
    expect(words(missing)).toContain("Rechte ansehen");
  });
});

describe("CodeProject approval in Rights", () => {
  test("a version that waits for approval stands first in Rights; the head leads there and the tab carries a warn dot", () => {
    const markup = html({ data: rights("approval") });
    expect(sections(markup)[0]).toBe("Freigabe");
    expect(words(markup)).toContain("Version 5 ·");
    // The head's primary and its note lead to Rights, no longer to the versions.
    expect(markup).toContain('href="/app/mail/Mb4kd2/code?tab=rights"');
    const note = /<p class="cp-problem" data-tone="warn">(.*?)<\/p>/.exec(markup)?.[1] ?? "";
    expect(words(note)).toContain("Version 5 wartet auf Freigabe.");
    expect(words(note)).toContain("Ansehen");
    expect(note).toContain("?tab=rights");
    expect(rightsTab(markup)).toContain('class="cp-dot" data-tone="warn"');
    // Waiting for approval wins over missing access in the head.
    const both = html({ data: rights("approval", { attentionReasons: ["access_missing"] }) });
    expect(both).not.toContain('class="cp-problem" data-tone="bad"');
  });
});
