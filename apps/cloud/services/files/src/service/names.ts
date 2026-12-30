import { ok, type Result } from "@k2b/stdlib";
import { ENTRY_NAME_BYTES, STORAGE_NAME_LIMIT } from "../contracts";
import { refuse } from "./messages";

/** Something a person can see: not only spaces, joiners, marks, or direction signs. */
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** The name as it is stored: composed characters, no spaces around it. Names need not be unique. */
export const storageName = (input: string, locale: string): Result<string> => {
  const name = input.normalize("NFC").trim();
  if (!name.isWellFormed() || CONTROL.test(name)) return refuse(locale, "NAME_CONTROL");
  if (!VISIBLE.test(name)) return refuse(locale, "NAME_EMPTY");
  if ([...name].length > STORAGE_NAME_LIMIT) return refuse(locale, "STORAGE_NAME_LONG", { limit: STORAGE_NAME_LIMIT });
  return ok(name);
};

/**
 * The name of a file or folder as it is stored and compared: with composed characters, and otherwise exactly as given.
 * Capital letters and spaces around a name make it another name. The length counts after composing, which makes a few
 * names longer.
 */
export const entryName = (input: string, locale: string): Result<string> => {
  if (!input.isWellFormed()) return refuse(locale, "NAME_CONTROL");
  const name = input.normalize("NFC");
  if (CONTROL.test(name)) return refuse(locale, "NAME_CONTROL");
  if (!VISIBLE.test(name)) return refuse(locale, "NAME_EMPTY");
  if (name.includes("/")) return refuse(locale, "NAME_SLASH");
  if (name === "." || name === "..") return refuse(locale, "NAME_DOTS");
  const bytes = Buffer.byteLength(name);
  return bytes > ENTRY_NAME_BYTES ? refuse(locale, "NAME_LONG", { bytes, limit: ENTRY_NAME_BYTES }) : ok(name);
};
