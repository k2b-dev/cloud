import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { access, chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pageScript } from "./operations-page";

/**
 * The two scripts of the operations page, with a stand-in for `cld` and with tools that fail. Whatever goes wrong, the last
 * line on the screen says so, and no script says "complete" for a save that is not.
 */
/** The page asks for the tools of a Linux computer. */
const onLinux = test.skipIf(process.platform !== "linux");
const COMPLETE = "The save is complete.";
const INCOMPLETE = "The save is incomplete.";
const STOPPED = "The save is incomplete. The script stopped early.";
const UNCHANGED = "The save is complete and unchanged.";
const CHANGED = "The save is incomplete, or somebody changed it.";
const UNCHECKED = "The save could not be checked.";
/** What the screen can end with. A tool that breaks off in the middle of a line leaves the rest of it in front. */
const SENTENCES = [COMPLETE, INCOMPLETE, STOPPED, UNCHANGED, CHANGED, UNCHECKED];
const TOOLS = ["cat", "cmp", "comm", "find", "head", "jq", "mkdir", "mktemp", "rm", "sed", "sha256sum", "sort", "uniq", "wc", "xargs"];

/** Answers from the files beside it. A save holds the address that it was called with. */
const CLD = `#!/bin/bash
[ "$1 $2 $3 $4" = "--profile work filesv2 admin" ] || exit 9
shift 4
if [ -n "$SLOW" ]; then : > "$STATE/waiting"; sleep 30; fi
case "$1 $2" in
  "files get")
    [ "$5" = --recursive ] || exit 9
    mkdir -p "$4/files" && printf %s "$3" > "$4/files/who.txt" || exit 1
    jq -nc --arg source "$3" '{source: $source, files: 1}' > "$4/list.jsonl" ;;
  "archives list") cat "$STATE/$4-archives.json" ;;
  "inventory --kind") cat "$STATE/machines.json" ;;
  *) cat "$STATE/$3-$5\${7:+-$7}.json" ;;
esac
`;
/** \`FAIL\` is a tool, the number of its call or "all", and how it fails: at once, or after a part of its output. */
const failing = (tool: string, real: string) => `#!/bin/bash
echo x >> "$STATE/calls-${tool}"
read -r calls < <("$REAL_WC" -l < "$STATE/calls-${tool}")
case "$FAIL" in
  "${tool} $calls once" | "${tool} all once") echo "${tool}: made-up failure" >&2; exit 1 ;;
  "${tool} $calls part") "${real}" "$@" | "$REAL_HEAD" -c 30; echo "${tool}: No space left on device" >&2; exit 2 ;;
esac
exec "${real}" "$@"
`;

let directory = "";
let bin = "";
let saveFiles = "";
let checkSave = "";
let runs = 0;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "files-save-scripts-"));
  bin = join(directory, "bin");
  await mkdir(bin);
  const executable = async (name: string, source: string) => {
    await writeFile(join(bin, name), source);
    await chmod(join(bin, name), 0o755);
  };
  await executable("cld-itself", CLD.replaceAll("jq -nc", `${Bun.which("jq")} -nc`).replaceAll("cat ", `${Bun.which("cat")} `));
  await executable("cld", failing("cld", join(bin, "cld-itself")));
  for (const tool of TOOLS) await executable(tool, failing(tool, Bun.which(tool)!));
  await writeFile(join(directory, "save-files.sh"), await pageScript("save-files.sh"));
  await writeFile(join(directory, "check-save.sh"), await pageScript("check-save.sh"));
  saveFiles = join(directory, "save-files.sh");
  checkSave = join(directory, "check-save.sh");
});
afterAll(() => rm(directory, { recursive: true, force: true }));

type Row = { name: string; status?: string; identityId?: string | null; browse?: boolean };
/** A Cloud with these people, one page for each half of them, two archives, one group and one machine account. */
async function cloudWith(people: Row[]) {
  const state = await mkdtemp(join(directory, "cloud-"));
  const row = ({ name, status = "orphaned", identityId = null, browse = true }: Row) => ({
    name,
    status,
    identityId,
    uid: null,
    actions: { browse },
  });
  const answers: Record<string, unknown> = {
    "cloud-users": { issue: null, items: people.slice(0, 2).map(row), next: "2" },
    "cloud-users-2": { issue: null, items: people.slice(2).map(row), next: null },
    "cloud-groups": { issue: null, items: [row({ name: "team" })], next: null },
    "cloud-archives": { items: [{ id: "a1", kind: "users", name: "fort" }], next: null },
    "freeipa-users": { issue: "area_disabled", items: [], next: null },
    machines: { items: [{ address: "cloud/machines/m1" }], next: null },
  };
  for (const [name, answer] of Object.entries(answers)) await writeFile(join(state, `${name}.json`), JSON.stringify(answer));
  return state;
}
const environment = async (cloud: string, more: Record<string, string> = {}) => {
  // Every run counts the calls of its tools anew.
  const state = join(directory, `state-${++runs}`);
  await cp(cloud, state, { recursive: true });
  const env: Record<string, string> = {
    PATH: `${bin}:${process.env.PATH}`,
    LANG: "C.UTF-8",
    STATE: state,
    REAL_WC: Bun.which("wc")!,
    REAL_HEAD: Bun.which("head")!,
    TMPDIR: directory,
    ...more,
  };
  return { state, env };
};
type Ended = { exitCode: number; last: string; stdout: string; stderr: string; state: string };
async function run(script: string, args: string[], cloud: string, more: Record<string, string> = {}): Promise<Ended> {
  const { state, env } = await environment(cloud, more);
  // Nothing waits before a listing begins again.
  const quick = `sleep() { :; }; set -- "$@"; source "$0"`;
  const child = Bun.spawn({ cmd: ["bash", "-c", quick, script, ...args], env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, last: SENTENCES.find((text) => stdout.endsWith(`${text}\n`)) ?? "", stdout, stderr, state };
}
/** Every tool fails at each of its calls in turn, once at its start and once after a part of its output. */
async function everyFailure(clean: Ended, tools: string[], check: (fail: string) => Promise<void>) {
  const cases: string[] = [];
  for (const tool of tools) {
    const calls = (await readFile(join(clean.state, `calls-${tool}`), "utf8")).trimEnd().split("\n").length;
    for (let call = 1; call <= calls; call++) cases.push(`${tool} ${call} once`, `${tool} ${call} part`);
  }
  expect(cases.length).toBeGreaterThan(tools.length);
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let next = cases.shift(); next !== undefined; next = cases.shift()) await check(next);
    }),
  );
}
const newFolder = () => join(directory, `${++runs}-save`);
const lines = async (file: string) => (await readFile(file, "utf8")).split("\n").slice(0, -1);
const PEOPLE = ["max", "max ", " vorn", "-strich", "a  b", "Grüße 🚀"];
const ADDRESSES = ["cloud/archive/a1:/", ...PEOPLE.map((name) => `cloud/users/${name}:/`), "cloud/groups/team:/", "cloud/machines/m1:/"];

onLinux("save-files.sh saves every storage under its own name, with spaces at both ends and a dash in front", async () => {
  const target = newFolder();
  const saved = await run(saveFiles, ["work", target], await cloudWith(PEOPLE.map((name) => ({ name }))));
  expect(saved).toMatchObject({ exitCode: 0, last: COMPLETE, stderr: "" });
  expect(saved.stdout).toEndWith(
    `== Not saved, or not completely:\nSwitched off: freeipa\n== Storages listed: 9, saved completely: 9\n${COMPLETE}\n`,
  );
  expect(await lines(join(target, "storages.txt"))).toEqual(ADDRESSES);
  expect(await lines(join(target, "saved.txt"))).toEqual(ADDRESSES);
  for (const address of ADDRESSES) expect(await readFile(join(target, address.slice(0, -2), "files/who.txt"), "utf8")).toBe(address);
});

onLinux("save-files.sh names every storage that it cannot save, one line each", async () => {
  const people: Row[] = [
    { name: "gut" },
    { name: "tab\tname" },
    { name: `zwei\nzeilen\n${COMPLETE}` },
    { name: "rück\\strich" },
    { name: "doppel:punkt" },
    { name: "M\uFFFD", status: "missing", browse: false },
    { name: "zwei\uFFFD" },
    { name: "zwei\uFFFD" },
    // Neither of these is a gap: an account that never had a storage, and one whose archive is saved.
    { name: "ohne", status: "missing", identityId: "1", browse: false },
    { name: "fort", status: "retired", browse: false },
  ];
  const target = newFolder();
  const saved = await run(saveFiles, ["work", target], await cloudWith(people));
  expect(saved).toMatchObject({ exitCode: 1, last: INCOMPLETE });
  expect((await lines(join(target, "not-saved.txt"))).sort()).toEqual([
    "Cannot be opened: cloud/users/M\uFFFD:/ (missing)",
    "Cannot be opened: cloud/users/doppel:punkt:/ (orphaned)",
    "Cannot be opened: cloud/users/rück\\\\strich:/ (orphaned)",
    "Cannot be opened: cloud/users/tab\\tname:/ (orphaned)",
    `Cannot be opened: cloud/users/zwei\\nzeilen\\n${COMPLETE}:/ (orphaned)`,
    "Several folders have this name: cloud/users/zwei\uFFFD:/",
    "Switched off: freeipa",
  ]);
  // Nothing to save is no complete save.
  const empty = await cloudWith([]);
  for (const name of ["cloud-groups", "cloud-archives", "machines"])
    await writeFile(join(empty, `${name}.json`), JSON.stringify({ items: [], next: null }));
  expect(await run(saveFiles, ["work", newFolder()], empty)).toMatchObject({ exitCode: 1, last: INCOMPLETE });
});

onLinux(
  "save-files.sh never says complete for a save with a gap, whichever command fails and when",
  async () => {
    const cloud = await cloudWith(PEOPLE.map((name) => ({ name })));
    const clean = await run(saveFiles, ["work", newFolder()], cloud);
    await everyFailure(clean, ["cld", "jq", "mkdir", "sort", "uniq", "sed", "head", "cat", "cmp", "wc"], async (FAIL) => {
      const target = newFolder();
      const ended = await run(saveFiles, ["work", target], cloud, { FAIL });
      expect([COMPLETE, INCOMPLETE, STOPPED], `${FAIL}\n${ended.stderr}`).toContain(ended.last);
      expect(ended.exitCode === 0, FAIL).toBe(ended.last === COMPLETE);
      // A listing that failed begins again, so the save can be complete all the same. Then it has to hold everything.
      if (ended.exitCode === 0)
        for (const address of ADDRESSES)
          expect(await readFile(join(target, address.slice(0, -2), "files/who.txt"), "utf8"), FAIL).toBe(address);
    });
  },
  60_000,
);

onLinux(
  "save-files.sh ends with its last line on the screen, however early it stops",
  async () => {
    const cloud = await cloudWith(PEOPLE.map((name) => ({ name })));
    const file = join(directory, "eine-datei");
    await writeFile(file, "");
    for (const args of [[], ["work"], ["work", join(file, "darunter")]]) {
      const ended = await run(saveFiles, args, cloud);
      expect(ended.last).toBe(STOPPED);
      expect(ended.exitCode).not.toBe(0);
    }
    // No access or no connection: every call of cld fails.
    const target = newFolder();
    expect(await run(saveFiles, ["work", target], cloud, { FAIL: "cld all once" })).toMatchObject({ exitCode: 1, last: STOPPED });
    expect(await readFile(join(target, "storages.txt"), "utf8")).toBe("");
    // A full disk, at each file that the script writes.
    const names = ["storages.txt", "saved.txt", "not-saved.txt"];
    const listings = ["area.json", "page.json", "archives.jsonl", "users.jsonl", "groups.jsonl", "machines.jsonl"].map(
      (name) => `lists/${name}`,
    );
    await Promise.all(
      [...names, ...listings].map(async (name) => {
        const full = newFolder();
        await mkdir(join(full, "lists"), { recursive: true });
        await symlink("/dev/full", join(full, name));
        const ended = await run(saveFiles, ["work", full], cloud);
        expect(ended.last, name).toBe(STOPPED);
        expect(ended.exitCode, name).not.toBe(0);
      }),
    );
  },
  30_000,
);

onLinux(
  "save-files.sh ends with its last line after a signal, also while it lists the storages",
  async () => {
    const cloud = await cloudWith(PEOPLE.map((name) => ({ name })));
    await Promise.all(
      (["SIGINT", "SIGTERM", "SIGHUP"] as const).map(async (signal) => {
        const { state, env } = await environment(cloud, { SLOW: "1" });
        const child = Bun.spawn({
          cmd: ["bash", saveFiles, "work", newFolder()],
          env,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "ignore",
          detached: true,
        });
        const waiting = join(state, "waiting");
        while (
          !(await access(waiting).then(
            () => true,
            () => false,
          ))
        )
          await Bun.sleep(20);
        // The terminal sends it to everything that runs there.
        process.kill(-child.pid, signal);
        expect(await new Response(child.stdout).text()).toEndWith(`${STOPPED}\n`);
        expect(await child.exited).not.toBe(0);
      }),
    );
  },
  30_000,
);

/** A save as the command leaves it, with names that a line cannot hold. */
async function madeUpSave() {
  const folder = newFolder();
  const files = { "a.txt": "a", " b ": "b", "c/zwei\nzeilen.txt": "c", "c/\\x.txt": "d" };
  await mkdir(join(folder, "files", "c"), { recursive: true });
  const entries: object[] = [{ type: "folder", path: "c" }];
  for (const [path, content] of Object.entries(files)) {
    await writeFile(join(folder, "files", path), content);
    entries.push({ type: "file", path, size: 1, sha256: createHash("sha256").update(content).digest("hex") });
  }
  const list = async (more: { type: string; entries?: number }[] = [], kept: object[] = entries) => {
    const count = (type: string) => more.reduce((sum, line) => sum + (line.type === type ? (line.entries ?? 1) : 0), 0);
    const header = { files: 4, folders: 1, missing: count("missing"), extra: count("extra") };
    await writeFile(join(folder, "list.jsonl"), [header, ...kept, ...more].map((line) => `${JSON.stringify(line)}\n`).join(""));
  };
  await list();
  return { folder, entries, list, file: (path: string) => join(folder, "files", path) };
}

onLinux("check-save.sh says unchanged only for the save that the list describes", async () => {
  const cloud = await cloudWith([]);
  const save = await madeUpSave();
  const check = () => run(checkSave, [save.folder], cloud);
  expect(await check()).toMatchObject({ exitCode: 0, stdout: `${UNCHANGED}\n`, stderr: "" });

  // A link is no file, whether it leads nowhere or to the very same content.
  await symlink("nirgends", save.file("link"));
  expect(await check()).toMatchObject({ exitCode: 1, stdout: `> no file  ./link\n${CHANGED}\n` });
  await rm(save.file("link"));
  await writeFile(join(save.folder, "anderswo"), "a");
  await rm(save.file("a.txt"));
  await symlink("../anderswo", save.file("a.txt"));
  const linked = await check();
  expect(linked).toMatchObject({ exitCode: 1, last: CHANGED });
  expect(linked.stdout).toContain("> no file  ./a.txt\n");
  await rm(save.file("a.txt"));
  const missing = await check();
  expect(missing).toMatchObject({ exitCode: 1, last: CHANGED });
  expect(missing.stdout).toMatch(/^< [0-9a-f]{64} {2}\.\/a\.txt\n/);
  await writeFile(save.file("a.txt"), "a");

  // Names that are not UTF-8, in the folder and as the command writes them into the list.
  await writeFile(Buffer.concat([Buffer.from(save.file("Gr")), Buffer.from([0xfc])]), "x");
  await writeFile(save.file("Gr\\xfc"), "x");
  await save.list([
    { type: "extra", path: "Gr\udcfc", reason: "fremd" },
    { type: "extra", path: "Gr\\xfc", reason: "fremd" },
  ] as { type: string }[]);
  const strange = await check();
  expect(strange).toMatchObject({ exitCode: 1, last: CHANGED });
  expect(strange.stdout).toContain("Gr\uFFFD: fremd\nGr\\\\xfc: fremd\n");
  expect(strange.stdout.match(/^> [0-9a-f]{64} {2}\.\/Gr/gm)).toHaveLength(2);

  // Two entries under one name count twice.
  const several = await madeUpSave();
  await several.list([{ type: "missing", path: "M\uFFFD", reason: "zwei", entries: 2 }] as { type: string; entries: number }[]);
  expect(await run(checkSave, [several.folder], cloud)).toMatchObject({ exitCode: 1, stdout: `M\uFFFD: zwei\n${CHANGED}\n` });
});

onLinux(
  "check-save.sh has an exit code of its own when it cannot check, and never compares half a list",
  async () => {
    const cloud = await cloudWith([]);
    const unchecked = { exitCode: 2, last: UNCHECKED };
    const save = await madeUpSave();
    expect(await run(checkSave, [], cloud)).toMatchObject(unchecked);
    expect(await run(checkSave, [newFolder()], cloud)).toMatchObject(unchecked);
    expect(await run(checkSave, [save.folder], cloud, { TMPDIR: join(directory, "gibt-es-nicht") })).toMatchObject(unchecked);
    // A list without its end, although the folder lacks the same files, and one without anything.
    await rm(save.file("c/\\x.txt"));
    await save.list([], save.entries.slice(0, -1));
    expect(await run(checkSave, [save.folder], cloud)).toMatchObject({
      ...unchecked,
      stderr: "list.jsonl is not the whole list of a save.\n",
    });
    const nothing = newFolder();
    await mkdir(join(nothing, "files"), { recursive: true });
    await writeFile(join(nothing, "list.jsonl"), "");
    expect(await run(checkSave, [nothing], cloud)).toMatchObject(unchecked);

    // Whichever command fails and when: a save with a gap never passes, and a whole one is not called unchecked without a reason.
    const [whole, gap] = [await madeUpSave(), await madeUpSave()];
    await rm(gap.file("a.txt"));
    const clean = await run(checkSave, [whole.folder], cloud);
    expect(clean.exitCode).toBe(0);
    const tools = ["mktemp", "jq", "sort", "find", "xargs", "sha256sum", "comm", "cat", "cmp", "rm"];
    await everyFailure(clean, tools, async (FAIL) => {
      for (const { folder } of [whole, gap]) {
        const ended = await run(checkSave, [folder], cloud, { FAIL });
        const expected = { [UNCHANGED]: 0, [CHANGED]: 1, [UNCHECKED]: 2 }[ended.last];
        expect(ended.exitCode, `${FAIL}\n${ended.stdout}${ended.stderr}`).toBe(expected!);
        // Only the tidying at the end may fail without a word about the result.
        if (folder === gap.folder || !FAIL.startsWith("rm")) expect(ended.exitCode, FAIL).not.toBe(0);
      }
    });
  },
  60_000,
);
