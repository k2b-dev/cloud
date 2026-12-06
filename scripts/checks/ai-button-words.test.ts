import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./ai-button-words";

const findings = async (source: string) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-ai-button-words-"));
  try {
    const path = join(root, "packages/demo/src/Run.tsx");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, source);
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return found.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("reports plum buttons whose words name the assistant", async () => {
  expect(
    await findings(
      [
        "export const Run = () => (",
        "  <div>",
        '    <Button variant="ai" icon="sparkles">Mit Gustav klären</Button>',
        '    <Button variant="ai" icon="sparkles">{v().clarifyWith({ name: panel().label })}</Button>',
        '    <Button variant="primary" icon="sparkles"><span class="cp-lb">{t().codeCreateWithGustav}</span></Button>',
        '    <ButtonLink variant={"ai"} href="/x">{`Mit Gustav ${verb}`}</ButtonLink>',
        "  </div>",
        ");",
      ].join("\n"),
    ),
  ).toEqual([3, 4, 5, 6].map((line) => `packages/demo/src/Run.tsx:${line}`));
});

test("accepts the verb alone, a label that names the assistant, and buttons that are not plum", async () => {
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
        "  </div>",
        ");",
      ].join("\n"),
    ),
  ).toEqual([]);
});
