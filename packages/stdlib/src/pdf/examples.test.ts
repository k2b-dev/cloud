import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readable } from "../../test/pdf/collection";
import { exampleOf } from "../../test/pdf/examples";
import { pdf } from ".";

// Runs the example for a server as `docs/pdf.md` prints it. The example for a page runs in pdf.browser.test.ts.

setDefaultTimeout(60_000);
let folder = "";
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "pdf-example-"));
});
afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
});

/** The server of the documentation, with another program in the process and other limits when a test needs them. */
const server = async (name: string, { program, limits = {} }: { program?: string; limits?: Record<string, string> } = {}) => {
  const code = (await exampleOf("server.ts")).replace("./pdf-process.ts", `./${name}-process.ts`);
  const limited = Object.entries(limits).reduce((text, [from, to]) => {
    if (!text.includes(from)) throw new Error(`The example has no ${from}.`);
    return text.replace(from, to);
  }, code);
  await Bun.write(join(folder, `${name}-process.ts`), program ?? (await exampleOf("pdf-process.ts")));
  await Bun.write(join(folder, `${name}.ts`), limited);
  const module: { rotate: (file: Uint8Array) => Promise<{ ok: boolean; bytes?: Uint8Array; notices?: string; message?: string }> } =
    await import(join(folder, `${name}.ts`));
  return module.rotate;
};
const plain = readable().find((sample) => sample.name === "signed")!.bytes;

test("the process gives the same result as a call", async () => {
  const here = await pdf.rotatePages(plain, { degrees: 90 });
  if (!here.ok) throw new Error(here.error.message);
  const there = await (await server("normal"))(plain);
  expect(there).toMatchObject({ ok: true });
  expect(Buffer.from(there.bytes!).equals(here.data.bytes)).toBe(true);
  expect(JSON.parse(there.notices!)).toEqual(here.data.notices);
});
test("the process says why it refuses a file", async () => {
  const result = await (await server("refused"))(new Uint8Array(10));
  expect(result.ok).toBe(false);
  expect(JSON.parse(result.message!)).toMatchObject({ code: "DAMAGED" });
});
test("a process that never ends is stopped", async () => {
  const rotate = await server("endless", { program: "while (true);", limits: { "30_000": "500" } });
  expect((await rotate(plain)).ok).toBe(false);
});
// Only Linux knows this limit.
test.if(process.platform === "linux")("a process that takes too much memory is stopped", async () => {
  // Would end well after 3 GiB.
  const program = "const all = []; for (let i = 0; i < 48; i++) all.push(new Uint8Array(64 * 1024 * 1024).fill(1)); process.exit(0);";
  expect((await (await server("greedy", { program }))(plain)).ok).toBe(false);
});
