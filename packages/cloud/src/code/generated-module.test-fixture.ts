import { randomUUID } from "node:crypto";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Longest a generated module may take to load before a test says so. It loads in 13–58 ms on the test VM, also with
 * 24 processes at once; a stall must fail on its own clear message well before the runner's 5 s test timeout (#6095).
 */
export const GENERATED_IMPORT_MS = 2000;

/**
 * Writes generated source (an SDK runtime, a checked bundle) into `directory` and imports it. The file appears whole
 * under its final name (written to a temporary name, then renamed), the name is new on every call so no module cache
 * can answer for it, and an import that does not settle fails within `GENERATED_IMPORT_MS`, naming the file.
 */
export async function importGenerated(directory: string, name: string, source: string) {
  const id = randomUUID();
  const file = join(directory, `${name}-${id}.mjs`);
  const partial = join(directory, `${name}-${id}.partial`);
  await writeFile(partial, source);
  await rename(partial, file);
  // what the module exports is the caller's to know, as with a plain `import()`
  const loading = import(file);
  // a module that fails after the guard already spoke is no second, unhandled failure
  loading.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(new Error(`import of the generated module ${file} (${source.length} B) did not settle within ${GENERATED_IMPORT_MS} ms`)),
      GENERATED_IMPORT_MS,
    );
  });
  try {
    return await Promise.race([loading, stalled]);
  } finally {
    clearTimeout(timer);
  }
}
