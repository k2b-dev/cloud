import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./ai-button-words";

/** A catalog beside the file, as `code-version-card-messages.ts` stands beside the card's state. */
const catalog = [
  'import { i18n } from "@k2b/stdlib";',
  "export const cardMessages = i18n.define({",
  '  baseLocale: "en",',
  '  messages: { en: { rework: "Let Gustav revise", retry: "Try again" }, de: { rework: "Gustav überarbeiten lassen", retry: "Erneut versuchen" } },',
  "});",
].join("\n");

const findings = async (source: string, file = "Run.tsx") => {
  const root = await mkdtemp(join(tmpdir(), "cloud-ai-button-words-"));
  try {
    const path = join(root, "apps/cloud/services/demo/src", file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(join(dirname(path), "card-messages.ts"), catalog);
    await writeFile(path, source);
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return found.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("reports plum buttons whose words name the assistant or AI", async () => {
  expect(
    await findings(
      [
        "export const Run = () => (",
        "  <div>",
        '    <Button variant="ai" icon="sparkles">Mit Gustav klären</Button>',
        '    <Button variant="ai" icon="sparkles">{v().clarifyWith({ name: panel().label })}</Button>',
        '    <Button variant="primary" icon="sparkles"><span class="cp-lb">{t().codeCreateWithGustav}</span></Button>',
        '    <ButtonLink variant={"ai"} href="/x">{`Mit Gustav ${verb}`}</ButtonLink>',
        '    <Button variant="ai" aria-label={t().formulateLabel}><span class="hidden sm:inline">{t().writeWithAi}</span></Button>',
        '    <Button variant="ai"><i class="ti ti-sparkles" /> Abfrage mit KI</Button>',
        '    <Button variant="ai">Write with AI</Button>',
        '    <Button variant="ai"><span>Assistent einrichten</span></Button>',
        "  </div>",
        ");",
      ].join("\n"),
    ),
  ).toEqual([3, 4, 5, 6, 7, 8, 9, 10].map((line) => `apps/cloud/services/demo/src/Run.tsx:${line}`));
});

test("accepts the verb alone, a label that names the assistant or AI, and buttons that are not plum", async () => {
  expect(
    await findings(
      [
        "export const Run = () => (",
        "  <div>",
        '    <Button variant="ai" icon="sparkles">{v().investigate}</Button>',
        '    <Button variant="primary" icon="sparkles" label={v().editWith({ name: panel().label })}><span>{v().edit}</span></Button>',
        '    <Button variant="ai">{t().switchTo({ title: place.title })}</Button>',
        '    <Button variant="secondary">Mit Gustav bearbeiten</Button>',
        '    <Button variant="primary" icon="check">{t().editWith({ name: "Gustav" })}</Button>',
        '    <Button variant="primary" icon="sparkles" label={t().codeCreateWithGustav} />',
        '    <Button variant="ai" aria-label={t().formulateLabel}><i class="ti ti-sparkles" /><span>{t().formulate}</span></Button>',
        '    <Button variant="ai">{t().fair}</Button>',
        '    <Button variant="ghost" aria-label={t().writeWithAi}><i class="ti ti-sparkles" /></Button>',
        "  </div>",
        ");",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("follows action objects and their maker into the catalog the file imports", async () => {
  // the version card's state: its filled primary turns into a plum button, its words come from the card's catalog
  expect(
    await findings(
      [
        'import { cardMessages } from "./card-messages";',
        "const t = cardMessages.resolve([locale]).t;",
        "const action = (id: string, label: string, filled = false) => ({ id, label, filled });",
        'export const rework = action("rework", t.rework, true);',
        'export const quiet = action("rework", t.rework);',
        'export const retry = action("retry", t.retry, true);',
        'export const open = { id: "open", label: t.rework, filled: true };',
        'export const confirm = { label: "Mit Gustav senden", variant: "ai" };',
        'export const plain = { label: t.rework, variant: "secondary" };',
      ].join("\n"),
      "card-state.ts",
    ),
  ).toEqual([4, 7, 8].map((line) => `apps/cloud/services/demo/src/card-state.ts:${line}`));
});
