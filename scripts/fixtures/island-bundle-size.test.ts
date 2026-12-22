import { expect, test } from "bun:test";
import { basename, resolve } from "node:path";
import { islandBundleSize } from "./island-bundle-size";
import { buildIslandClosure } from "./island-closure";

const panelIslandEntries = [resolve(import.meta.dir, "../../packages/cloud/src/ssr/GlobalSearchTrigger.tsx")];

// The search dialog now uses swapPage, so its lazy chunks need the mount runtime. The same import graph
// reaches the query helper but never calls it. Only such an unused module can exercise the guard in #2875.
const unused = resolve(import.meta.dir, "../../packages/ssr/src/nav-query.ts");
const source = await Bun.file(unused).text();
// Two different unused additions, the shapes that moved the size in #2875; the measured size stays the same for both.
const deadChanges = [
  `${source}
export const unusedProbe = (element: HTMLElement) => {
  const all = element.getElementsByTagName("*");
  const focused = [...all].indexOf(document.activeElement!);
  const node = all[focused];
  if (node instanceof HTMLElement) node.focus();
  return batch(() => createSignal(untrack(() => element.textContent)));
};
`,
  `${source}
export const unusedProbe = (element: HTMLElement) => {
${Array.from({ length: 30 }, (_, index) => `  const child${index} = element.children[${index}];`).join("\n")}
  return [${Array.from({ length: 30 }, (_, index) => `child${index}`).join(", ")}, batch(() => createSignal(untrack(() => element.textContent)))];
};
`,
];
// Whether one of them renames anything depends on the code around it and on the dependency versions, so the test does
// not rely on them: one more unused function uses the module's imports twice as often each round until the unmeasured
// build differs. The minifier names by use count, so enough uses always shift its choices; the function's single name
// stays the same in every round.
const deadRun = (count: number) => `${source}
export const unusedRun = (element: HTMLElement) => [
${Array.from(
  { length: count },
  (_, index) => `  createEffect(() => batch(() => createSignal(untrack(() => element.children[${index}]?.textContent)))),`,
).join("\n")}
];
`;
const RUN_LIMIT = 256;
const eagerText = async (files?: Record<string, string>) => {
  const build = await buildIslandClosure(panelIslandEntries, files);
  if (!files) {
    const meta = build.metafile!;
    const input = Object.keys(meta.inputs).find((path) => resolve(path) === unused);
    if (!input) throw new Error("The unused module must be part of the import graph");
    for (const output of Object.values(meta.outputs)) expect(output.inputs[input]?.bytesInOutput ?? 0).toBe(0);
  }
  const outputs = await Promise.all(build.outputs.map(async (output) => `${basename(output.path)}\n${await output.text()}`));
  return outputs.sort().join("\n");
};

test("unused code that only renames the minifier's choices or the chunk hashes does not change the measured size", async () => {
  // The unmeasured build really differs for the change the run finds: other names in the shared chunks, other chunk
  // hashes, or both. The search ends at a fixed size, so a build that no unused code can move fails here, loudly.
  const plain = await eagerText();
  let renaming: string | undefined;
  for (let count = 1; count <= RUN_LIMIT && renaming === undefined; count *= 2) {
    const code = deadRun(count);
    if ((await eagerText({ [unused]: code })) !== plain) renaming = code;
  }
  expect(renaming).toBeDefined();
  const base = await islandBundleSize(panelIslandEntries);
  for (const code of [...deadChanges, renaming!]) {
    const changed = await islandBundleSize(panelIslandEntries, { [unused]: code });
    expect(changed.eagerBrotliBytes).toBe(base.eagerBrotliBytes);
    expect(changed.eagerInputs).toEqual(base.eagerInputs);
  }
}, 300_000);

test("a real change of N compressed bytes stays visible as about N bytes", async () => {
  // 2,000 hex digits from a fixed hash chain carry about 1,000 bytes of data, used by the island at load.
  let digits = "";
  for (let seed = "panel"; digits.length < 2000; ) {
    seed = new Bun.CryptoHasher("sha256").update(seed).digest("hex");
    digits += seed;
  }
  const island = panelIslandEntries[0]!;
  // Keep the byte probe independent of application code: changing a real island also changes Brotli's context,
  // so its compressed delta need not equal the added data's size. The other tests cover real import graphs.
  const probe = (value: string) =>
    `export default () => null;\n(globalThis as { panelProbe?: string }).panelProbe = ${JSON.stringify(value)};\n`;
  const base = await islandBundleSize([island], { [island]: probe("") });
  const grown = await islandBundleSize([island], { [island]: probe(digits.slice(0, 2000)) });
  const delta = grown.eagerBrotliBytes - base.eagerBrotliBytes;
  expect(delta).toBeGreaterThanOrEqual(1000);
  expect(delta).toBeLessThanOrEqual(1060);
}, 300_000);

test("an island whose dead modules link modules the bundler dropped whole is measured (#4332)", async () => {
  // V2WorkspaceNavigation reaches preference-controller and locale-preference, which the bundler drops whole and leaves
  // out of the metafile; it still links their imports of shared/theme and shared/locale, two dead modules that the
  // measured build replaces by stubs with only the imported names.
  // an island of the same folder, drawn as a screen with that navigation (the build takes no entry that is not a file)
  const entry = resolve(import.meta.dir, "../../packages/cloud/src/ssr/PwaPartCount.island.tsx");
  const code =
    'import { V2WorkspaceNavigation } from "./islands";\nexport default () => <V2WorkspaceNavigation label="Probe" groups={[]} />;\n';
  const size = await islandBundleSize([entry], { [entry]: code });
  expect(size.eagerBrotliBytes).toBeGreaterThan(0);
}, 300_000);
