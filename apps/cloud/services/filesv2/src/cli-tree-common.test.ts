import { expect, test } from "bun:test";
import type { CloudCliContext } from "@k2b/cloud/cli";
import { inReadableLines, localName, readableLine } from "./cli-tree-common";

test("every text becomes one line that shows all of it", () => {
  expect(readableLine("Icon\r")).toBe("Icon\\r");
  expect(readableLine("zz\nThe save is complete.\n\x1bP")).toBe("zz\\nThe save is complete.\\n\\x1bP");
  expect(readableLine("\x1b[31mrot\x7f\u009b0m\t\0")).toBe("\\x1b[31mrot\\x7f\\u009b0m\\t\\x00");
  expect(readableLine("a\u202Egpj.exe\u2066\u2028")).toBe("a\\u202egpj.exe\\u2066\\u2028");
  // A real backslash never looks like a written form, and everything else stays as it is.
  expect(readableLine("Icon\\r")).toBe("Icon\\\\r");
  for (const text of ["Müller & Söhne 🚀 👩‍💻", "u\u0308ber", "שלום", "\uFFFD"]) expect(readableLine(text)).toBe(text);
});

test("a byte that is not UTF-8 stays apart from every real name", () => {
  const bytes = (...parts: (string | number)[]) =>
    Buffer.concat(parts.map((part) => Buffer.from(typeof part === "string" ? part : [part])));
  const shown = (...parts: (string | number)[]) => readableLine(localName(bytes(...parts)));
  expect(shown("Gr", 0xfc, "n.txt")).toBe("Gr\\xfcn.txt");
  expect(shown("Gr\\xfcn.txt")).toBe("Gr\\\\xfcn.txt");
  expect(shown("Gr\uFFFDn.txt")).toBe("Gr\uFFFDn.txt");
  expect(shown("Grün.txt")).toBe("Grün.txt");
  // A byte and the control character with the same number, a letter that breaks off, and bytes between whole characters.
  expect(shown(0x9b)).toBe("\\x9b");
  expect(shown("\u009b")).toBe("\\u009b");
  expect(shown("a", 0xc3)).toBe("a\\xc3");
  expect(shown("📼", 0xf0, 0x9f, "é", 0xff)).toBe("📼\\xf0\\x9fé\\xff");
  for (const name of ["Grün 📼.txt", "\uFEFFa", "u\u0308\r", "\uFFFD"]) expect(localName(Buffer.from(name))).toBe(name);
  // Python reads the same bytes back out of the list.
  expect(JSON.stringify(localName(bytes("M", 0xe4)))).toBe('"M\\udce4"');
});

test("nothing leaves a command in text form past the readable lines, and JSON stays as it is", async () => {
  const written: string[] = [];
  const context = (output: "text" | "json") =>
    ({
      options: { profile: "test", server: "http://cloud.test", token: "token", output },
      print: (line = "") => void written.push(line),
      error: (line: string) => void written.push(line),
    }) as Partial<CloudCliContext> as CloudCliContext;
  const run = async (ctx: CloudCliContext) => {
    ctx.print("a\nb");
    ctx.error("c\rd");
    throw new Error("e\x1bP");
  };
  await expect(inReadableLines(context("text"), run)).rejects.toThrow("e\\x1bP");
  expect(written.splice(0)).toEqual(["a\\nb", "c\\rd"]);
  await expect(inReadableLines(context("json"), run)).rejects.toThrow("e\x1bP");
  const plain = new Error("nothing to show");
  await expect(inReadableLines(context("text"), () => Promise.reject(plain))).rejects.toBe(plain);
});
