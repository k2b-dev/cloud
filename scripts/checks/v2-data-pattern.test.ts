import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { dataPatternFindings, rule } from "./v2-data-pattern";

const screen = 'import { Button } from "@k2b/ui/v2";\n';
const busy = "const [saving, setSaving] = createSignal(false);\nclient.items.$post({});\n";
const file = "apps/cloud/services/notes/src/frontend/Screen.tsx";

test("reports one finding with the declaration line for a raw $post and a busy signal", () => {
  expect(dataPatternFindings(file, screen + busy)).toEqual([
    {
      file,
      line: 2,
      message:
        "saving is a hand-made busy signal beside a raw $post: load with query.create/createInfinite and change with mutation.create bound to Button mutation (docs: /en/docs/frontend/server-backed-island-state)",
    },
  ]);
});

test("flags a query without initial or enabled, also under another local name, and nothing else (#5101)", () => {
  const stdlib = 'import { query } from "@k2b/stdlib/solid";\n';
  expect(dataPatternFindings(file, `${stdlib}const items = query.create({ source, load });`)).toEqual([
    {
      file,
      line: 2,
      message:
        "query.create has no initial: render the first picture from the server's data (initial), or tie a load that waits for an interaction to enabled; never a client fetch on first paint (#5101)",
    },
  ]);
  const aliased = 'import { query as queries } from "@k2b/stdlib/solid";\nqueries.createInfinite({ source, loadPage });';
  expect(dataPatternFindings(file, aliased)[0]?.message).toStartWith("query.createInfinite has no initial");
  for (const options of [
    "{ source, initial: { source: props.source, data: props.data }, load }",
    "{ source, initial, load }",
    "{ source, enabled: open, load }",
    "{ ...shared, load }",
    "options",
  ])
    expect(dataPatternFindings(file, `${stdlib}query.create(${options});`)).toEqual([]);
  // another module's query, a type-only import, or a call that is not create
  expect(dataPatternFindings(file, 'import { query } from "./query";\nquery.create({ source, load });')).toEqual([]);
  expect(dataPatternFindings(file, 'import { type query } from "@k2b/stdlib/solid";\nquery.create({ source, load });')).toEqual([]);
  expect(dataPatternFindings(file, `${stdlib}query.refresh({ source });`)).toEqual([]);
});

test("accepts mutations without busy signals and busy signals without raw transport", () => {
  expect(dataPatternFindings(file, "const save = mutation.create({ run: () => api.save() });\n<Button mutation={save} />")).toEqual([]);
  expect(dataPatternFindings(file, "const [saving, setSaving] = createSignal(false);\napi.save();")).toEqual([]);
});

test("matches getter or setter, case-insensitively, once per declaration, including row and compound names", () => {
  const names = [
    "busy",
    "saving",
    "loading",
    "pending",
    "submitting",
    "sending",
    "working",
    "deleting",
    "removing",
    "creating",
    "updating",
    "running",
    "importing",
    "exporting",
    "uploading",
    "refreshing",
    "fetching",
    "isSaving",
    "savingId",
    "busyKey",
    "accessBusy",
    "countLoading",
    "SAVING",
  ];
  for (const name of names) {
    const findings = dataPatternFindings(file, `const [${name}, set${name}] = createSignal<string | null>(null);\nfetch('/api');`);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toStartWith(`${name} is a hand-made busy signal`);
  }
  expect(dataPatternFindings(file, "const [, setSaving] = createSignal(false);\nfetch('/api');")[0]?.message).toStartWith("setSaving ");
  expect(dataPatternFindings(file, "const [state, setLoading] = createSignal(false);\nfetch('/api');")[0]?.message).toStartWith(
    "setLoading ",
  );
  expect(
    dataPatternFindings(file, "const [busy, setBusy] = createSignal(false), [saving, setSaving] = createSignal(false); fetch('/api');"),
  ).toHaveLength(2);
});

test("recognizes fetch and every typed transport, including bracket access", () => {
  for (const call of [
    "fetch('/api')",
    ...["$get", "$post", "$put", "$patch", "$delete"].flatMap((name) => [`client.items.${name}({})`, `client.items["${name}"]({})`]),
  ])
    expect(dataPatternFindings(file, `const [busy, setBusy] = createSignal(false);\n${call};`)).toHaveLength(1);
});

test("does not mistake comments, strings, property names, or ordinary UI signals for data plumbing", () => {
  expect(
    dataPatternFindings(file, 'const [busy, setBusy] = createSignal(false);\n// fetch("/api")\nconst example = "client.$post()";'),
  ).toEqual([]);
  expect(
    dataPatternFindings(
      file,
      'const [open, setOpen] = createSignal(false); const [status, setStatus] = createSignal("loading"); fetch("/api");',
    ),
  ).toEqual([]);
  expect(dataPatternFindings(file, "const busy = { createSignal: true }; const call = client.$post;")).toEqual([]);
});

const fixture = async (sources: Record<string, string>, baseline?: string, others: Record<string, string> = {}) => {
  const root = await mkdtemp(join(tmpdir(), "v2-data-pattern-"));
  const baselinePath = join(root, "scripts/checks/v2-data-pattern.baseline/notes");
  await mkdir(dirname(baselinePath), { recursive: true });
  for (const [file, source] of Object.entries(sources)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), source);
  }
  if (baseline !== undefined) await writeFile(baselinePath, baseline);
  for (const [name, list] of Object.entries(others)) await writeFile(join(dirname(baselinePath), name), list);
  return {
    root,
    baselinePath,
    run: (fix = false) => rule.run({ workspaceRoot: root, fix, flags: new Set() }),
    dispose: () => rm(root, { recursive: true, force: true }),
  };
};

test("shares the native-control scope: v2 value imports, barrels, and folders; excludes types, tests, harnesses, fixtures, and ui", async () => {
  const data = await fixture({
    [file]: screen + busy,
    "apps/cloud/services/notes/src/frontend/v2/Part.tsx": busy,
    "apps/cloud/services/notes/src/frontend/ui.ts": 'export { Button } from "@k2b/ui/v2";',
    "apps/cloud/services/notes/src/frontend/Barrel.tsx": 'import { Button } from "./ui";\n' + busy,
    "apps/cloud/services/notes/src/frontend/Type.tsx": 'import type { ButtonProps } from "@k2b/ui/v2";\n' + busy,
    "apps/cloud/services/notes/src/frontend/NamedType.tsx": 'import { type ButtonProps } from "@k2b/ui/v2";\n' + busy,
    "apps/cloud/services/notes/src/frontend/Old.tsx": busy,
    "apps/cloud/services/notes/src/frontend/Screen.test.tsx": screen + busy,
    "apps/cloud/services/notes/src/frontend/Screen.spec.tsx": screen + busy,
    "apps/cloud/services/notes/src/frontend/v2/Screen.browser-harness.tsx": busy,
    "apps/cloud/services/notes/src/frontend/v2/fixture.tsx": busy,
    "packages/ui/src/v2/Screen.tsx": busy,
  });
  try {
    expect((await data.run()).map(({ file }) => file).sort()).toEqual([
      "apps/cloud/services/notes/src/frontend/Barrel.tsx",
      file,
      "apps/cloud/services/notes/src/frontend/v2/Part.tsx",
    ]);
  } finally {
    await data.dispose();
  }
});

test("baseline rejects new files and higher counts, even with --fix, and never raises or adds entries", async () => {
  const known = "apps/cloud/services/notes/src/frontend/Known.tsx";
  const baseline = `${known} | 1\n`;
  const data = await fixture({ [file]: screen + busy, [known]: screen + busy + busy }, baseline);
  try {
    expect(await data.run()).toHaveLength(3);
    expect(await data.run(true)).toHaveLength(3);
    expect(await readFile(data.baselinePath, "utf8")).toBe(baseline);
  } finally {
    await data.dispose();
  }
});

test("baseline requires lowering entries; --fix lowers or removes only, retaining unresolved increases", async () => {
  const gone = "apps/cloud/services/notes/src/frontend/Gone.tsx";
  const higher = "apps/cloud/services/notes/src/frontend/Higher.tsx";
  const data = await fixture({ [file]: screen + busy, [higher]: screen + busy + busy }, `${file} | 2\n${gone} | 1\n${higher} | 1\n`);
  try {
    const failures = await data.run();
    expect(failures).toHaveLength(4);
    expect(failures.filter(({ message }) => message.includes("lower the entry (bun scripts/check.ts v2-data-pattern --fix)"))).toHaveLength(
      2,
    );
    expect(await data.run(true)).toHaveLength(2);
    const lowered = await readFile(data.baselinePath, "utf8");
    expect(lowered).toContain(`${file} | 1\n`);
    expect(lowered).not.toContain(gone);
    expect(lowered).toContain(`${higher} | 1\n`);
    expect(lowered).toContain("must be gone to close #5080");
  } finally {
    await data.dispose();
  }
});

test("the lists per package count as one list; --fix rewrites only the lowered package and removes an emptied one", async () => {
  const mail = "apps/cloud/services/mail/src/frontend/Mail.tsx";
  const mailGone = "apps/cloud/services/mail/src/frontend/Gone.tsx";
  const files = "apps/cloud/services/files/src/frontend/Gone.tsx";
  const unlisted = "apps/cloud/services/chat/src/frontend/Chat.tsx";
  const notes = `${file} | 1\n`;
  const data = await fixture({ [file]: screen + busy, [mail]: screen + busy, [unlisted]: screen + busy }, notes, {
    mail: `${mail} | 1\n${mailGone} | 1\n`,
    files: `${files} | 2\n`,
  });
  try {
    expect((await data.run()).map(({ file }) => file).sort()).toEqual([
      unlisted,
      "scripts/checks/v2-data-pattern.baseline/files",
      "scripts/checks/v2-data-pattern.baseline/mail",
    ]);
    expect((await data.run(true)).map(({ file }) => file)).toEqual([unlisted]);
    expect(await readFile(data.baselinePath, "utf8")).toBe(notes);
    expect(await readFile(join(dirname(data.baselinePath), "mail"), "utf8")).toEndWith(`\n${mail} | 1\n`);
    expect(existsSync(join(dirname(data.baselinePath), "files"))).toBe(false);
  } finally {
    await data.dispose();
  }
});

test("an entry in another package's list is refused", async () => {
  const data = await fixture({}, "apps/cloud/services/mail/src/frontend/Mail.tsx | 1\n");
  try {
    await expect(data.run()).rejects.toThrow("baseline entry in notes");
  } finally {
    await data.dispose();
  }
});

/** The lines of the first-load findings (#5102) in a v2 screen with `body` below its import. */
const mounts = (body: string) =>
  dataPatternFindings(file, screen + body)
    .filter(({ message }) => message.includes("#5102"))
    .map(({ line, message }) => `${line}:${message.split(" ")[0]}`);

test("a mount that reaches a raw transport is a first load in the browser: inline, by name, through a function, or in an effect (#5102)", () => {
  const load = "const load = async () => {\n  const response = await client.items.$get({});\n};\n";
  expect(mounts("onMount(() => {\n  void fetch('/api/items');\n});")).toEqual(["2:onMount"]);
  expect(mounts(`${load}onMount(load);`)).toEqual(["5:onMount"]);
  expect(mounts(`${load}onMount(() => {\n  if (props.open) void load();\n});`)).toEqual(["5:onMount"]);
  expect(mounts(`${load}createEffect(() => void load());`)).toEqual(["5:createEffect"]);
  // an effect on a source runs at mount too, unless it waits for a change
  expect(mounts(`${load}createEffect(on(id, () => void load()));`)).toEqual(["5:createEffect"]);
  // a function that calls itself is read once
  expect(mounts("function load() {\n  if (again) load();\n  return client.items.$get({});\n}\nonMount(load);")).toEqual(["6:onMount"]);
});

test("a mount without a transport, a deferred effect and a reasoned client-only load are no first load", () => {
  const load = "const load = () => client.items.$get({});\n";
  expect(mounts("onMount(() => {\n  const clock = setInterval(tick, 1000);\n  onCleanup(() => clearInterval(clock));\n});")).toEqual([]);
  expect(mounts(`${load}createEffect(on(id, () => void load(), { defer: true }));`)).toEqual([]);
  expect(mounts(`${load}// client-only: resumes what this tab started, from its session storage\nonMount(() => void load());`)).toEqual([]);
  expect(mounts(`${load}/* client-only: the seed lives in this browser */\nonMount(load);`)).toEqual([]);
  // a marker without its reason is no reason
  expect(mounts(`${load}// client-only:\nonMount(load);`)).toEqual(["4:onMount"]);
  // a transport inside a function that is only handed on still runs at mount: the reader states it
  expect(mounts(`${load}onMount(() => setTimeout(() => void load(), 10));`)).toEqual(["3:onMount"]);
});

test("a query with a reasoned client-only comment needs no server data; the marker alone is no reason", () => {
  const screen = (comment: string) =>
    `import { query } from "@k2b/stdlib/solid";\nexport function Section(props) {\n  ${comment}\n  const list = query.createInfinite({ source, loadPage });\n}`;
  const lines = (comment: string) => dataPatternFindings("packages/cloud/src/Section.tsx", screen(comment)).map(({ line }) => line);
  expect(lines("// client-only: a slow optional source that the page does without")).toEqual([]);
  expect(lines("// client-only:")).toEqual([4]);
  expect(lines("")).toEqual([4]);
});

test("createResource without initialValue is a first load in the browser; with it, it is seeded", () => {
  expect(mounts("const [items] = createResource(() => api.items());")).toEqual(["2:createResource"]);
  expect(mounts("const [items] = createResource(query, (q) => api.items(q));")).toEqual(["2:createResource"]);
  expect(mounts("const [items] = createResource(query, (q) => api.items(q), { deferStream: true });")).toEqual(["2:createResource"]);
  expect(mounts("const [items] = createResource(query, (q) => api.items(q), { initialValue: props.items });")).toEqual([]);
  expect(mounts("const [items] = createResource(() => api.items(), { initialValue: props.items });")).toEqual([]);
  expect(mounts("// client-only: a chooser that opens on demand\nconst [items] = createResource(() => api.items());")).toEqual([]);
});

test("polling on an interval and listeners run later, not at mount: their functions are no first load", () => {
  const load = "const load = () => client.items.$get({});\n";
  expect(
    mounts(`${load}onMount(() => {\n  const clock = setInterval(() => void load(), 5000);\n  onCleanup(() => clearInterval(clock));\n});`),
  ).toEqual([]);
  expect(mounts(`${load}onMount(() => window.setInterval(load, 5000));`)).toEqual([]);
  expect(mounts(`${load}onMount(() => document.addEventListener("visibilitychange", () => void load()));`)).toEqual([]);
  // a load beside them still runs at mount
  expect(mounts(`${load}onMount(() => {\n  void load();\n  window.addEventListener("focus", load);\n});`)).toEqual(["3:onMount"]);
});

test("each function is read once per question, from the nearest declaration of its name", () => {
  const load = "const load = () => client.items.$get({});\n";
  // a self-recursive helper ends; a chain whose steps call the one before twice stays linear
  expect(mounts("function more(): void {\n  more();\n}\nonMount(() => more());")).toEqual([]);
  const chain = Array.from(
    { length: 40 },
    (_, step) => `const step${step} = () => ${step ? `step${step - 1}() + step${step - 1}()` : "tick()"};`,
  );
  const started = performance.now();
  expect(mounts(`${chain.join("\n")}\nonMount(step39);`)).toEqual([]);
  expect(performance.now() - started).toBeLessThan(1000);
  // a parameter of that name hides the file's function
  expect(mounts(`${load}const Part = (load: () => void) => {\n  onMount(() => load());\n};`)).toEqual([]);
});

test("the messages name the v2 way: query.create for createResource, a deferred on() for an effect that waits for a change", () => {
  const load = "const load = () => client.items.$get({});\n";
  const message = (body: string) => dataPatternFindings(file, screen + body).find(({ message }) => message.includes("#5102"))?.message;
  expect(message("const [items] = createResource(() => api.items());")).toBe(
    "createResource is not the v2 data pattern: load with query.create and the server's data as initial (#5102)",
  );
  expect(message(`${load}createEffect(() => void load());`)).toContain("on(source, fn, { defer: true })");
  expect(message(`${load}onMount(load);`)).toContain("enabled");
});

test("first loads count against the baseline like every other finding", async () => {
  const mount = `${screen}onMount(() => void fetch("/api/items"));\n`;
  const data = await fixture({ [file]: mount }, `${file} | 1\n`);
  try {
    expect(await data.run()).toEqual([]);
    await writeFile(join(data.root, file), mount + mount.slice(screen.length));
    expect((await data.run()).map(({ message }) => message.split(" ")[0])).toEqual(["onMount", "onMount"]);
  } finally {
    await data.dispose();
  }
});
