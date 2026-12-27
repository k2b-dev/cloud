import { beforeAll, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { browserName } from "./browser";
import { type BuiltList, buildList } from "./virtual-list.browser-harness";
import { timeScroll } from "./virtual-list-scroll.browser-harness";

let reference: BuiltList;
const out: unknown[] = [];
beforeAll(async () => {
  reference = await buildList(process.env.VIRTUAL_LIST_REFERENCE!);
  console.info(cpus()[0]?.model);
}, 60000);

for (const width of [1440, 390])
  for (const mode of ["list", "table"] as const)
    test(`${mode} ${width}`, async () => {
      for (let pair = 0; pair < 16; pair++) {
        const times: number[][] = [];
        for (const side of pair % 2 ? [1, 0] : [0, 1])
          times[side] = (await timeScroll(reference, mode, width, 1200)).map((time) => Math.round(time * 100) / 100);
        out.push({ browserName, cpu: cpus()[0]?.model, mode, width, pair, times });
        writeFileSync(process.env.OUT!, JSON.stringify(out));
      }
    }, 1200000);
