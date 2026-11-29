/**
 * Fetches DATEV's XSD and sample archives from the pinned URLs into the git-ignored
 * `.cache/datev-xml/archives/`, verifies their SHA-256 and extracts them (`datev-xml-cache.ts`).
 * DATEV's files are not part of this repository. A cached archive is reused only if its
 * hash still matches; CI starts empty, so a vanished URL fails the build.
 * Only this script downloads, and only the `stdlib` CI job runs it: unit tests read the
 * cache with `cachedDatevXmlFixtures()` and skip what needs it when it is absent.
 * Usage: bun scripts/datev-xml-fixtures.ts
 */

import { archivePath, cachedArchive, cachedDatevXmlFixtures, datevXmlArchives, sha256 } from "./datev-xml-cache";

/** Downloads missing archives, then returns the cache directory with `xsd/` and `samples/` filled and verified. */
export async function ensureDatevXmlFixtures(): Promise<string> {
  for (const { url, sha256: expected } of datevXmlArchives) {
    if (await cachedArchive(expected)) continue;
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`Download failed: ${url}: ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (sha256(bytes) !== expected) throw new Error(`Integrity failure: ${url} no longer matches the pinned SHA-256.`);
    await Bun.write(archivePath(expected), bytes);
  }
  const cache = await cachedDatevXmlFixtures();
  if (!cache) throw new Error("DATEV fixtures are missing after the download.");
  return cache;
}

if (import.meta.main) console.log(await ensureDatevXmlFixtures());
