import { expect, test } from "bun:test";
import type { CloudCliContext } from "@k2b/cloud/cli";
import { inReadableLines, readableLine } from "./cli-tree-common";

test("every text becomes one line that shows all of it", () => {
  expect(readableLine("Icon\r")).toBe("Icon\\r");
  expect(readableLine("zz\nThe save is complete.\n\x1bP")).toBe("zz\\nThe save is complete.\\n\\x1bP");
  expect(readableLine("\x1b[31mrot\x7f\u009b0m\t\0")).toBe("\\x1b[31mrot\\x7f\\x9b0m\\t\\x00");
  expect(readableLine("a\u202Egpj.exe\u2066\u2028")).toBe("a\\u202egpj.exe\\u2066\\u2028");
  // A real backslash never looks like a written form, and everything else stays as it is.
  expect(readableLine("Icon\\r")).toBe("Icon\\\\r");
  for (const text of ["Müller & Söhne 🚀 👩‍💻", "u\u0308ber", "שלום", "\uFFFD"]) expect(readableLine(text)).toBe(text);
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
