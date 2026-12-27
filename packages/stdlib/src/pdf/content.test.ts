import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readable } from "../../test/pdf/collection";
import { type Content, onePage, packedSpaces, randomContent } from "../../test/pdf/content";
import { jpeg, png } from "../../test/pdf/pictures";
import { placesFor } from "../../test/pdf/placed";
import { readInstructions, wrongInstructions } from "../../test/pdf/readers";
import { type PdfPicturePlace, pdf } from ".";

// A picture may change nothing of what a page draws, and nothing of the page may change the picture. Whatever is not
// certain is refused. pdf.js reads the instructions of each page before and after.
setDefaultTimeout(60_000);

const PLACE = { page: 1, x: 150, y: 20, width: 120, height: 60 };
const picture = png();
/** The reason of a refusal, or what is wrong with the result. An empty list is a result that is right. */
const outcome = async (bytes: Uint8Array, places: readonly PdfPicturePlace[] = [PLACE]): Promise<string | string[]> => {
  const result = await pdf.placePicture(bytes, picture, places);
  if (!result.ok) return `${result.error.code}: ${result.error.message}`;
  const [before, after] = [await readInstructions(bytes), await readInstructions(result.data.bytes)];
  return before.flatMap((page, index) => {
    const pictures = places.filter((place) => place.page === index + 1).length;
    if (pictures === 0) return isDeepStrictEqual(page, after[index]) ? [] : [`page ${index + 1} changed`];
    return wrongInstructions(page, after[index]!, pictures).map((problem) => `page ${index + 1}: ${problem}`);
  });
};
const UNCLEAR = "PAGE_UNCLEAR: Page 1 cannot take a picture, because its content is not clear. ";

test("every page of the collection keeps its instructions", async () => {
  for (const { name, bytes } of readable()) {
    const info = await pdf.inspect(bytes);
    if (!info.ok || info.data.protection === "password") throw new Error(name);
    expect({ name, wrong: await outcome(bytes, placesFor(info.data.pages)) }).toEqual({ name, wrong: [] });
  }
});

const box = "1 0 0 rg 20 20 60 30 re f";
const image = (rest: string) => `q 40 0 0 40 20 20 cm BI /W 4 /H 4 /BPC 8 /CS /G ${rest}`;

describe("content that is certain", () => {
  const contents: Record<string, Content> = {
    "a picture as ASCII85 with other end marks in its data": `q 80 0 0 80 100 20 cm BI /W 4 /H 4 /BPC 8 /CS /G /F /A85 ID\n5s>q,5sdEI\nQ/5sd5sdq,~>\nEI Q ${box}`,
    "the same behind a change and without an end": `q 0.5 0 0 0.5 10 10 cm q BI /W 4 /H 4 /BPC 8 /CS /G /F /A85 ID 5s>q,5sdEI\n(/5sd5sdq,~>\nEI Q ${box}`,
    "a picture without a filter that holds end marks": `${image("ID EI\x80\xff~> Q EI \0\0\0q\nEI Q")} ${box}`,
    "a picture in colors of the page": `q BI /W 3 /H 2 /BPC 1 /CS /Own ID ab EI Q ${box}`,
    "a mask": `q BI /W 3 /H 2 /IM true ID ab EI Q ${box}`,
    "a mark that ends more than was begun": `EMC ${box} EMC`,
    "a comment at the end": `${box} % Q (`,
    "a picture as JPEG": `${image(`/F /DCT ID ${Buffer.from(jpeg({ width: 16, height: 16, colors: "gray" })).toString("latin1")}\nEI Q`)} ${box}`,
    "two pictures packed as fax": `${image("/F /CCF /DP <</K -1 /Columns 4 /Rows 4>> ID \x00\x10\x01\nEI Q")} ${image("/F [/CCF] ID \x00\x10\x01 EI Q")} ${box}`,
    "streams that meet without a space": ["q", "q 0.5 0 0 0.5 0 0 cm", "1 0 0 rg 20 20 60 30 re", "f", "Q", "", "Q"],
    "streams that end between two words": ["q 0.5 0 0 0.5 0", " 0 cm", "[(a)", "] 0 d", box, " Q"],
  };
  for (const [name, content] of Object.entries(contents)) test(name, async () => expect(await outcome(onePage(content))).toEqual([]));
});

describe("content that is not certain", () => {
  const MIDWAY = "It ends in the middle of an instruction, a text or a picture.";
  const NO_END = "The end of a picture in it is not certain.";
  const NOT_CHECKED = "It holds a picture that cannot be checked, for example a mask that is packed as fax.";
  const CUT_APART = "A text, a comment or a picture goes on from one part of it to the next.";
  const NO_INSTRUCTION = "It holds a word that is no instruction of a PDF.";
  const NO_STATE = "It restores a state that it did not save.";
  const DAMAGED_LIST = "It has a bracket too many, or a list that is damaged.";
  const contents: Record<string, [content: Content, reason: string]> = {
    "no space behind an instruction": [`q1 0 0 1 30 80 cm ${box} Q 0 0 1 rg 20 20 60 30 re f`, NO_INSTRUCTION],
    "a fraction behind an instruction": [`q.5 0 0 .5 60 90 cm ${box}`, NO_INSTRUCTION],
    "two instructions in one word": [`q ${box} Qq`, NO_INSTRUCTION],
    "a word that nobody knows": [`${box} xyz`, NO_INSTRUCTION],
    "a number with two dots": [`1.2.3 0 0 rg ${box}`, NO_INSTRUCTION],
    "the end of a picture without a picture": [`${box} EI`, NO_INSTRUCTION],
    "a restore too many": [`0.5 0 0 0.5 60 0 cm Q ${box}`, NO_STATE],
    "a restore too many at the end": [`q ${box} Q Q`, NO_STATE],
    "a bracket too many": [`${box} )`, DAMAGED_LIST],
    "a list that ends in another way": [`[1 2 >> 0 d ${box}`, DAMAGED_LIST],
    "a list with half an entry": [`/P << /MCID >> BDC ${box} EMC`, DAMAGED_LIST],
    "an instruction in a list": [`[1 Q] 0 d ${box}`, "An instruction stands inside a list or a picture."],
    "an instruction without its values": [`q cm ${box} Q`, "An instruction in it has too few values."],
    "more values than any instruction takes": [`${"1 ".repeat(34)} ${box}`, "It has values without an instruction."],
    "very deep lists": [`${"[".repeat(200)}${"]".repeat(200)} 0 d ${box}`, "Its lists are nested too deeply."],
    "a text without an end": [`${box} (never ends`, MIDWAY],
    "a hexadecimal text without an end": [`${box} <41`, MIDWAY],
    "a list without an end": [`${box} [1 2`, MIDWAY],
    "a dictionary without an end": [`${box} /P << /MCID 0`, MIDWAY],
    "values at the end": [`${box} 1 0 0`, MIDWAY],
    "a picture without an end": [image("ID 0123456789"), NO_END],
    "a picture as ASCII85 without its own end": [`${image("/F /A85 ID 5s>q,5sdEI\nQ/5sd5sdq,\nEI Q")} ${box}`, NO_END],
    "a picture that is shorter than its dots": [`${image("ID abc EI Q")} ${box}`, NO_END],
    "a picture that is longer than its dots": [`${image("ID 0123456789abcdef0123 EI Q")} ${box}`, NO_END],
    "a picture with an end that a reader could take too early": [`${image("ID 0123 EI Q 9abcdef EI Q")} ${box}`, NO_END],
    "a packed picture with too many bytes and an end in them": [
      `${image("/F /AHx ID 00112233445566778899AABBCCDDEEFF EI Q 00>\nEI Q")} ${box}`,
      NO_END,
    ],
    "a packed picture that is damaged": [`${image("/F /Fl ID 0123456789abcdef EI Q")} ${box}`, NO_END],
    "a picture, and an end mark in the comment behind it": [`${box} ${image("ID 0123456789abcdef EI % EI \n")}`, NO_END],
    "a picture as JPEG without its end": [`${image("/F /DCT ID \xff\xd8\xff\xda\x00\x02ab EI Q")} ${box}`, NO_END],
    "a picture as JPEG with an end mark in its data": [`${image("/F /DCT ID \xff\xd8 EI Q \xff\xd9 EI Q")} ${box}`, NO_END],
    "a mask that is packed as fax": [`${image("/IM true /F /CCF ID \x00\x10\x01 EI Q")} ${box}`, NOT_CHECKED],
    "a picture as fax with an end mark in its data": [`${image("/F /CCF ID \x00EI \x01\x02\x10 EI Q")} ${box}`, NO_END],
    "a picture packed in a way that no content may use": [`${image("/F /JPXDecode ID abc EI Q")} ${box}`, NO_END],
    "a picture without its size": [`q BI /BPC 8 /CS /G ID a EI Q ${box}`, NO_END],
    "a picture in colors that nobody knows": [`q BI /W 1 /H 1 /BPC 8 /CS /No ID a EI Q ${box}`, NO_END],
    "a word that is cut apart": [["B", `T ET ${box}`], NO_INSTRUCTION],
    "a text that is cut apart": [["BT /F1 12 Tf (a", `b) Tj ET ${box}`], CUT_APART],
    "a comment without a line end": [["% a", box], CUT_APART],
  };
  for (const [name, [content, reason]] of Object.entries(contents))
    test(name, async () => {
      const [bytes, input] = [onePage(content), onePage(content)];
      expect(await outcome(bytes)).toBe(UNCLEAR + reason);
      expect(bytes).toEqual(input);
    });
  test("the message names the page, and the other pages can take a picture", async () => {
    const bytes = readable().find(({ name }) => name === "plain")!.bytes;
    expect(await outcome(bytes, [{ ...PLACE, page: 2 }])).toEqual([]);
  });
});

test("content made at random ends in the same page with the picture, or in a refusal", async () => {
  const wrong: unknown[] = [];
  const seen = { right: 0, refused: 0 };
  for (let seed = 1; seed <= 800; seed++) {
    const content = randomContent(seed);
    const found = await outcome(onePage(content, { deflate: seed % 2 === 0 }));
    if (found.length === 0) seen.right++;
    else if (typeof found === "string" && found.startsWith(UNCLEAR)) seen.refused++;
    else wrong.push({ seed, content: content.map((part) => Buffer.from(part).toString("latin1")), found });
  }
  expect(wrong).toEqual([]);
  // Both must happen often, or this would show nothing.
  expect(seen.right).toBeGreaterThan(200);
  expect(seen.refused).toBeGreaterThan(200);
});

describe("content that is packed many times", () => {
  const MIB = 1024 * 1024;
  test("all steps together count", async () => {
    expect((await pdf.placePicture(packedSpaces(40 * MIB, 1), picture, [PLACE])).ok).toBe(true);
    for (const steps of [5, 30]) expect(await outcome(packedSpaces(40 * MIB, steps))).toStartWith("TOO_LARGE: ");
  });
  test("it takes little memory", async () => {
    const run = async (steps: number) => {
      const code = `
        import { pdf } from "./src/pdf";
        import { packedSpaces } from "./test/pdf/content";
        import { png } from "./test/pdf/pictures";
        const file = packedSpaces(${100 * MIB}, ${steps});
        const result = await pdf.placePicture(file, png(), [${JSON.stringify(PLACE)}]);
        console.log(result.ok ? "ok" : result.error.code);`;
      const child = Bun.spawn([process.execPath, "-e", code], { cwd: join(import.meta.dir, "../.."), stdout: "pipe" });
      const said = (await new Response(child.stdout).text()).trim();
      await child.exited;
      return { said, memory: child.resourceUsage()!.maxRSS };
    };
    const [one, many] = [await run(0), await run(30)];
    expect([one.said, many.said]).toEqual(["ok", "TOO_LARGE"]);
    expect(many.memory).toBeLessThan(one.memory * 1.5);
  });
  test("it stops soon after the signal, also inside a long step", async () => {
    const spaces = new Uint8Array(60 * MIB).fill(32);
    const marks = new Uint8Array(54 * MIB).map((_, at) => [0x80, 0x40, 0x20, 0x10, 0x08, 0x04, 0x02, 0x01, 0x00][at % 9]!);
    const files = {
      "many steps": packedSpaces(100 * MIB, 30),
      "one long step": packedSpaces(100 * MIB, 0),
      "a step that gives nothing": onePage(spaces, { filters: "/ASCIIHexDecode" }),
      "another one": onePage(spaces, { filters: "/ASCII85Decode" }),
      "marks that start anew": onePage(marks, { filters: "/LZWDecode" }),
    };
    for (const [name, bytes] of Object.entries(files)) {
      const control = new AbortController();
      let from = 0;
      const planned = performance.now() + 60;
      setTimeout(() => {
        from = performance.now();
        control.abort();
      }, 60);
      const result = await pdf.placePicture(bytes, picture, [PLACE], { signal: control.signal });
      const [late, after] = [from - planned, performance.now() - from];
      expect({ name, code: result.ok ? "ok" : result.error.code, late: late > 3000, after: after > 3000 }).toEqual({
        name,
        code: "ABORTED",
        late: false,
        after: false,
      });
    }
  });
});
