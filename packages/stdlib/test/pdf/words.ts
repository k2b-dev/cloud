import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const folder = resolve(import.meta.dir, "../../src/pdf");
/**
 * Everything in the code of `src/pdf` that can be a key or a type of a PDF. It is read from the code, so a word that
 * somebody adds later is in this list as well.
 */
export const KEYS = [
  ...new Set(
    readdirSync(folder)
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .flatMap((file) =>
        [...readFileSync(`${folder}/${file}`, "utf8").matchAll(/"([A-Z][A-Za-z0-9]*)"|\b([A-Z][A-Za-z0-9]*): ["{[]/g)].map(
          ([, text, key]) => (text ?? key)!,
        ),
      ),
  ),
].sort();
/** All of them that can stand beside a `Type`. */
export const WORDS = KEYS.filter((key) => key !== "Type");
