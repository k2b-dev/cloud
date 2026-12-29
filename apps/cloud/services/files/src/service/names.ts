import { err, fail, ok, type Result } from "@k2b/stdlib";
import { STORAGE_NAME_LIMIT } from "../contracts";

/** Something a person can see: not only spaces, joiners, marks, or direction signs. */
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/** The name as it is stored: composed characters, no spaces around it. Names need not be unique. */
export const storageName = (input: string): Result<string> => {
  const name = input.normalize("NFC").trim();
  if (!name.isWellFormed() || CONTROL.test(name)) return fail(err.badInput("The name contains characters that cannot be shown."));
  if (!VISIBLE.test(name)) return fail(err.badInput("Enter a name for the storage."));
  if ([...name].length > STORAGE_NAME_LIMIT) return fail(err.badInput(`The name can have at most ${STORAGE_NAME_LIMIT} characters.`));
  return ok(name);
};
