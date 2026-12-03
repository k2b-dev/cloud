/**
 * Reads parts of a table's configuration that come from separate requests (its fields, its rules) until they show the
 * same schema version, so a page never pairs the fields of one version with the rules of another: a save from it would
 * send the old fields' rules as the new version's. A change that lands between the reads is read again; after `tries`
 * reads that never agree, there is no answer and the page asks for a reload.
 */
export async function readAtOneVersion<T>(
  read: () => Promise<T>,
  versions: (value: T) => readonly (number | undefined)[],
  tries = 3,
): Promise<T | undefined> {
  for (let attempt = 0; attempt < tries; attempt++) {
    const value = await read();
    // a part that could not be read has no version: its refusal is the page's answer, as it is
    if (new Set(versions(value).filter((version) => version !== undefined)).size <= 1) return value;
  }
  return undefined;
}
