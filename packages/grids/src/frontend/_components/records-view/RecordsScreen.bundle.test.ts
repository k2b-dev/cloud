import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { cloudLanguageBuild, islandBundleSize } from "../../../../../../scripts/fixtures/island-bundle-size";

// The records island carries a table page's code (until v2 the route island did; the budget and the promises moved with it). Measured with this helper (#3849, Bun 1.4.2): with the barcode drawing
// code eager, 982,764 B for English and 999,105 B for German; on demand, 794,891 B and 811,880 B. The budget is the
// larger value plus about 2 %, rounded up to the next KiB: 809 KiB. It may only go down.
export const GRIDS_ROUTE_EAGER_BROTLI_BUDGET = 809 * 1024;

const entry = resolve(import.meta.dir, "RecordsScreen.island.tsx");

test("the records island loads its barcode drawing and preview code on demand and stays within its eager budget", async () => {
  for (const language of ["en", "de"]) {
    const size = await islandBundleSize([entry], undefined, cloudLanguageBuild(language));
    console.info(`Grids records eager (${language}): ${size.eagerBrotliBytes}/${GRIDS_ROUTE_EAGER_BROTLI_BUDGET} B Brotli`);
    expect(size.eagerBrotliBytes).toBeLessThanOrEqual(GRIDS_ROUTE_EAGER_BROTLI_BUDGET);
    // The search preview's block renderer serves one action (sync 69 found it eager). The Assistant client is not here at
    // all: on v2 the query, its only user, is a page of its own.
    expect(size.eagerInputs.filter((input) => /\/cloud\/src\/ai\/browser\.ts$/.test(input))).toEqual([]);
    for (const onDemand of [/\/barcode-rendering\.ts$/, /\/@bwip-js\/generic\//, /\/cloud\/src\/blocks\/BlockTree\.tsx$/]) {
      expect(
        size.dynamicInputs.some((input) => onDemand.test(input)),
        `${onDemand} on demand`,
      ).toBe(true);
      expect(
        size.eagerInputs.filter((input) => onDemand.test(input)),
        `${onDemand} not eager`,
      ).toEqual([]);
    }
  }
}, 300_000);
