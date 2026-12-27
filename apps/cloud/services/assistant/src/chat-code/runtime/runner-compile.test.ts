import { expect, test } from "bun:test";
import { compileCapabilityManifest } from "@k2b/cloud/capabilities/testing";
import { generateCodeSdk } from "@k2b/cloud/code";
import { compileRunnerScript } from "./runner-compile";

const sdk = generateCodeSdk([compileCapabilityManifest("demo", { protocolVersion: 2 })], { mode: "code_run" });
const sent = async (content: string) => {
  const { modules } = await compileRunnerScript({ entry: "main.ts", files: [{ path: "main.ts", content }] }, sdk);
  expect(Object.keys(modules).sort()).toEqual(["csv.js", "finance.js", "pdf-read.js", "sheet.js"]);
  return Object.values(modules).every((code) => code.length > 0);
};

test("only a script that can reach the spreadsheet, finance and PDF modules carries them", async () => {
  for (const content of [
    "export default () => cloud.sheet.toCsv([{ a: 1 }]);",
    'import { sheet } from "@sdk"; export default () => sheet.toCsv([{ a: 1 }]);',
    'import * as all from "@sdk"; export default () => all["she" + "et"].toCsv([{ a: 1 }]);',
    'export default async () => (await import("@sdk")).default;',
    'export default () => globalThis["clo" + "ud"].pdf;',
    'export default () => self["clo" + "ud"].pdf;',
    "export default () => cl\\u006fud.pdf;",
  ])
    expect([content, await sent(content)]).toEqual([content, true]);
  for (const content of [
    "export default () => 1;",
    'import { __codeSdk as sdk } from "@sdk"; export default () => sdk.core?.file.sheet.rowsToCsv;',
  ])
    expect([content, await sent(content)]).toEqual([content, false]);
}, 60_000);
