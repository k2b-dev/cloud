import { basename } from "node:path";
import { assemble, open } from "../../src/pdf/engine";
import { Source } from "../../src/pdf/source";

const p = process.argv[2]!;
const bytes = await Bun.file(p).bytes();
const t = performance.now();
let stage = "read";
const times: string[] = [];
const mark = (n: string) => {
  times.push(`${stage} ${Math.round(performance.now() - t)}`);
  stage = n;
};
try {
  const read = Source.read(bytes);
  mark("unlock");
  if (read.encrypted) {
    const s = await Source.unlock(bytes);
    console.log(basename(p), "ENCRYPTED unlock:", !!s);
    process.exit();
  }
  read.source.pages(5000);
  mark("open");
  const limits = { maxBytes: 1e9, maxPages: 5000 };
  const o = await open([bytes], limits);
  mark("assemble");
  const r = await assemble(
    o,
    o[0]!.pages.map((_, index) => ({ document: 0, index, turn: 0 })),
    limits,
  );
  mark("done");
  console.log(basename(p), "OK pages", o[0]!.pages.length, "bytes", bytes.length, "->", r.bytes.length, times.join(", "));
} catch (e) {
  console.log(
    basename(p),
    "ERR in",
    stage,
    String((e as Error).stack)
      .split("\n")
      .slice(0, 4)
      .join(" | ")
      .replace(/\/\S*\//g, ""),
  );
}
