import { describe, expect, test } from "bun:test";
import { PDFDocument } from "@cantoo/pdf-lib";
import { compose, composeSteps } from "./compose";
import type { Plan } from "./document";
import * as fixtures from "./fixtures";
import { readBack } from "./read-back";

const page = (file: number, number: number, turn: 0 | 90 | 180 | 270 = 0) => ({ file, page: number, turn });

describe("the new PDF", () => {
  test("puts files together, changes the order and turns pages, and reports each step", async () => {
    const [a, b] = [await fixtures.words(["A1", "A2"]), await fixtures.words(["B1", "B2"], [[842, 595]])];
    const plan: Plan = { files: ["a", "b"], pages: [page(1, 2, 90), page(0, 1), page(1, 1, 270), page(0, 2, 90)] };
    const steps: [number, number][] = [];
    const before = a.slice();
    const made = await compose([a, b], plan, (done, total) => steps.push([done, total]));
    if (!made.ok) throw new Error(made.error.code);
    const { pages } = await readBack(made.bytes);
    expect(pages.map(({ text, rotation }) => [text, rotation])).toEqual([
      ["B2", 90],
      ["A1", 0],
      ["B1", 270],
      ["A2", 90],
    ]);
    expect(pages.map(({ width }) => width)).toEqual([842, 595, 842, 595]);
    expect(composeSteps(plan)).toBe(4);
    expect(steps).toEqual([0, 1, 2, 3, 4].map((done) => [done, 4]));
    expect(a).toEqual(before);
  });

  test("one unchanged file is saved as it is", async () => {
    const bytes = await fixtures.words(["A1", "A2"]);
    const made = await compose([bytes], { files: ["a"], pages: [page(0, 1), page(0, 2)] });
    expect(made).toEqual({ ok: true, bytes, notices: [] });
  });

  test("keeps the attached invoice and names the file a finding is about", async () => {
    const made = await compose([await fixtures.words(["A1"]), await fixtures.invoice()], {
      files: ["a", "b"],
      pages: [page(0, 1), page(1, 1)],
    });
    if (!made.ok) throw new Error(made.error.code);
    expect((await readBack(made.bytes)).attachments).toEqual(["factur-x.xml"]);
    for (const notice of made.notices) expect(notice.file).toBeDefined();
  });

  test("a form file can be the first one", async () => {
    const made = await compose([await fixtures.form("FORM"), await fixtures.words(["A1"])], {
      files: ["f", "a"],
      pages: [page(1, 1), page(0, 1)],
    });
    if (!made.ok) throw new Error(made.error.code);
    expect((await readBack(made.bytes)).pages.map(({ text }) => text)).toEqual(["A1", "FORM"]);
    const fields = (await PDFDocument.load(made.bytes)).getForm().getFields();
    expect(fields.map((field) => field.getName())).toEqual(["FORM.name"]);
  });

  test("a form file at a later place is refused by name", async () => {
    const [a, f] = [await fixtures.words(["A1"]), await fixtures.form("FORM")];
    const plan: Plan = { files: ["a", "f"], pages: [page(0, 1), page(1, 1)] };
    expect(await compose([a, f], plan)).toEqual({ ok: false, error: { code: "FORM_NOT_FIRST", file: 1 } });
    expect(await compose([f, f], plan)).toEqual({ ok: false, error: { code: "SEVERAL_FORMS", file: 1 } });
  });

  test("a broken file is named by its place", async () => {
    const made = await compose([await fixtures.words(["A1"]), await fixtures.cutOff()], {
      files: ["a", "b"],
      pages: [page(0, 1), page(1, 1)],
    });
    expect(made).toEqual({ ok: false, error: { code: "DAMAGED", file: 1 } });
  });
});
