import { describe, expect, test } from "bun:test";
import { PDFDocument } from "@cantoo/pdf-lib";
import { compose, composeSteps, type Plan } from "./compose";
import * as fixtures from "./fixtures";
import { readBack } from "./read-back";

const page = (page: number, turn: 0 | 90 | 180 | 270 = 0) => ({ page, turn });
const made = async (file: Uint8Array<ArrayBuffer>, plan: Plan) => {
  const result = await compose(file, plan);
  if (!result.ok) throw new Error(result.error.code);
  return result.data;
};

describe("the new PDF", () => {
  test("has the pages in the new order and turned, and reports each step", async () => {
    const file = await fixtures.words(["A1", "A2", "A3", "A4"], [fixtures.A4, [842, 595]]);
    const plan = [page(4, 90), page(1), page(3, 270), page(2, 90)];
    const steps: [number, number][] = [];
    const before = file.slice();
    const result = await compose(file, plan, (done, total) => steps.push([done, total]));
    if (!result.ok) throw new Error(result.error.code);
    const { pages } = await readBack(result.data.bytes);
    expect(pages.map(({ text, rotation, width }) => [text, rotation, width])).toEqual([
      ["A4", 90, 842],
      ["A1", 0, 595],
      ["A3", 270, 595],
      ["A2", 90, 842],
    ]);
    expect(composeSteps(plan)).toBe(3);
    expect(steps).toEqual([0, 1, 2, 3].map((done) => [done, 3]));
    expect(file).toEqual(before);
  });

  test("of an unchanged file is the file itself", async () => {
    const bytes = await fixtures.signed();
    expect(await compose(bytes, [page(1), page(2)])).toEqual({ ok: true, data: { bytes, notices: [] } });
  });

  test("keeps links to their page, the attached invoice and the form", async () => {
    const linked = await made(await fixtures.linked(), [page(3, 90), page(2), page(1)]);
    const read = await readBack(linked.bytes);
    expect(read.pages.map(({ text }) => text)).toEqual(["A3", "A2", "A1"]);
    // the link on A1 led to A3, which now is the first page
    expect(read.links).toEqual([{ from: 3, to: 1 }]);
    expect(linked.notices).toEqual([]);
    expect((await readBack((await made(await fixtures.invoice(), [page(1, 180)])).bytes)).attachments).toEqual(["factur-x.xml"]);
    const form = await PDFDocument.load((await made(await fixtures.form("FORM"), [page(1, 90)])).bytes);
    expect(
      form
        .getForm()
        .getFields()
        .map((field) => field.getName()),
    ).toEqual(["FORM.name"]);
  });

  test("tells once what it does not keep, also after several steps", async () => {
    const { notices } = await made(await fixtures.signed("Approval"), [page(2, 90), page(1, 180)]);
    expect(notices).toEqual([
      { code: "signature_invalidated", field: "Approval" },
      { code: "document_entry_removed", entry: "Perms" },
    ]);
  });

  test("is not made from a broken file", async () => {
    const result = await compose(await fixtures.cutOff(), [page(1, 90)]);
    expect(result.ok ? undefined : result.error.code).toBe("DAMAGED");
  });
});
