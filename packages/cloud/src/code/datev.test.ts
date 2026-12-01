import { expect, test } from "bun:test";
import { datev } from "@k2b/stdlib/finance";
import { generateCodeSdk } from "./generator";

const header = {
  format: "datev-700-13" as const,
  currency: "EUR" as const,
  createdAt: "2026-09-30T12:00:00.000Z",
  consultantNumber: "29098",
  clientNumber: "55003",
  fiscalYearStart: "2026-01-01",
  accountLength: 4,
  periodStart: "2026-09-01",
  periodEnd: "2026-09-30",
  label: "September 2026",
  finalize: false,
};
const row = {
  amount: "123.45",
  direction: "S" as const,
  account: "00440",
  counterAccount: "70000",
  documentDate: "2026-09-11",
  documentNumber: "RE-1",
  text: 'Büro; "Miete"',
};

test("SDK DATEV writer yields the canonical BOM, header and individual rows", async () => {
  const sdk = generateCodeSdk([], { mode: "personal" });
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(sdk.runtime).toString("base64")}`);
  const writer = runtime.datevCsv(header);
  expect(writer.header).toStartWith('\uFEFF"EXTF";700;21;');
  const formatted = writer.row(row);
  const expected = datev.serialize({ ...header, rows: [row] });
  expect(expected.ok).toBe(true);
  if (expected.ok) expect([...new TextEncoder().encode(writer.header + formatted)]).toEqual([...expected.data.bytes]);
});

test("SDK DATEV rejects rows outside the batch period and invalid amounts", async () => {
  const sdk = generateCodeSdk([], { mode: "personal" });
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(sdk.runtime).toString("base64")}`);
  for (const invalid of [
    { ...row, documentDate: "2026-10-01" },
    { ...row, amount: "-1.00" },
  ]) {
    expect(() => runtime.datevCsv(header).row(invalid)).toThrow();
  }
});

test("SDK runtime stays identical when its generator is bundled", async () => {
  const entry = import.meta.dir + "/datev-sdk-bundle-fixture.ts";
  const result = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: `import { generateCodeSdk } from "./generator"; export default generateCodeSdk([], {mode: "personal"}).runtime;` },
    target: "bun",
  });
  if (!result.success) throw new AggregateError(result.logs);
  const bundled = await import(`data:text/javascript;base64,${Buffer.from(await result.outputs[0]!.text()).toString("base64")}`);
  expect(bundled.default).toBe(generateCodeSdk([], { mode: "personal" }).runtime);
});
