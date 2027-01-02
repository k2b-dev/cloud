import { afterEach, beforeEach, expect, jest, test as nativeTest, onTestFinished, spyOn } from "bun:test";
import * as fs from "node:fs/promises";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AI_LOCAL_LIST_MAX_LIMIT,
  CloudAiLocalDownloadOutputSchema,
  CloudAiLocalListOutputSchema,
  CloudAiLocalMoveOutputSchema,
  CloudAiLocalReadOutputSchema,
  CloudAiLocalUploadOutputSchema,
  CloudAiLocalWriteOutputSchema,
} from "@k2b/cloud/ai/browser";
import type { CloudCliContext } from "@k2b/cloud/cli";
import { reportOpenLocalCommands } from "./local-bash-watch.test-fixture";
import { traceLocalCliTests } from "./local-cli-trace.test-fixture";
import { createLocalSessionFolder, runLocalTool } from "./local-tools";

// Keep process-wide filesystem instrumentation out of the shared package suite.
if (process.env.ASSISTANT_LOCAL_CLI_CHILD !== "1") {
  nativeTest(
    "local-tools diagnostic suite runs in its own process",
    async () => {
      const child = Bun.spawn([process.execPath, "--no-env-file", "test", import.meta.path], {
        env: { ...process.env, ASSISTANT_LOCAL_CLI_CHILD: "1" },
        stdout: "pipe",
        stderr: "pipe",
      });
      onTestFinished(async () => {
        if (child.exitCode === null) child.kill();
        await child.exited;
      });
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      expect({ code, output: code === 0 ? "passed" : stdout + stderr }).toEqual({ code: 0, output: "passed" });
    },
    60_000,
  );
} else {
  const diagnostic = traceLocalCliTests("local-tools");
  const test = diagnostic.test;
  reportOpenLocalCommands();

  let root: string;
  let workspace: string;
  let session: ReturnType<typeof createLocalSessionFolder>;
  let approve: boolean;
  let questions: Array<{ lines: string[]; question: string; kind: string }>;
  let beforeAnswer: (() => Promise<void>) | undefined;
  let beforeEffect: ((signal: AbortSignal) => Promise<boolean>) | undefined;
  let beforeUpload: ((signal?: AbortSignal | null) => Promise<void>) | undefined;
  let deadlineMs: number | undefined;
  let uploads: Array<{ name: string; directory: FormDataEntryValue | null }>;
  let uploadedContents: string[];
  let response: () => Response;
  let mode: "ask" | "off";
  let previousConfig: string | undefined;
  const ctx: CloudCliContext = {
    args: [],
    flags: {},
    options: { server: "https://example.test", profile: "test", token: "test", output: "text" },
    getDefault: async () => undefined,
    setDefault: async () => {},
    createApiClient: () => {
      throw new Error("Unused");
    },
    fetch: async (_path, init) => {
      if (init?.body instanceof FormData) {
        const file = init.body.get("file");
        if (!(file instanceof File)) throw new Error("Expected file");
        await beforeUpload?.(init.signal);
        uploads.push({ name: file.name, directory: init.body.get("directory") });
        uploadedContents.push(await file.text());
        return Response.json({ file: { path: `/returned/${file.name}`, mediaType: file.type, size: file.size, version: 1 } });
      }
      return diagnostic.phase("download.fetch", () => response());
    },
    readJson: (response) => response.json(),
    print: () => {},
    error: () => {},
    write: async () => {},
    json: () => {},
    jsonLine: () => {},
    table: () => {},
  };
  beforeEach(() =>
    diagnostic.setup(async () => {
      root = await mkdtemp(join(tmpdir(), "cld-tools-test-"));
      workspace = join(root, "workspace");
      await mkdir(workspace);
      session = createLocalSessionFolder();
      approve = true;
      questions = [];
      uploads = [];
      uploadedContents = [];
      beforeAnswer = undefined;
      beforeEffect = undefined;
      beforeUpload = undefined;
      deadlineMs = undefined;
      mode = "ask";
      response = () => new Response("new content", { headers: { "content-length": "11" } });
      previousConfig = process.env.CLD_CONFIG;
      process.env.CLD_CONFIG = join(workspace, "cld.json");
    }),
  );
  afterEach(() =>
    diagnostic.cleanup(async () => {
      await session.close();
      await rm(root, { recursive: true, force: true });
      if (previousConfig === undefined) delete process.env.CLD_CONFIG;
      else process.env.CLD_CONFIG = previousConfig;
    }),
  );
  const run = (name: string, args: unknown, freeReadRoots: string[] = [], signal = new AbortController().signal) =>
    diagnostic.phase(name, () =>
      runLocalTool(
        { name, args, callId: "call" },
        {
          ctx,
          workspace,
          conversationId: "chat",
          freeReadRoots,
          skills: [],
          mode,
          sessionFolder: session,
          printBash: () => {},
          beforeEffect,
          ask: async (lines, question, kind) => {
            questions.push({ lines, question, kind });
            await beforeAnswer?.();
            return approve;
          },
        },
        signal,
        deadlineMs,
      ),
    );

  test.each([
    ["local_bash", { command: "printf X > notes.md" }],
    ["local_write", { path: "notes.md", mode: "append", content: "X" }],
    ["local_download", { path: "/chat.txt", to: "notes.md", replace: true }],
    ["local_move", { moves: [{ from: "notes.md", to: "other.md" }] }],
  ])("%s claims only after approval and can skip its effect", async (name, args) => {
    await writeFile(join(workspace, "notes.md"), "original");
    let claims = 0;
    beforeEffect = async () => {
      expect(questions).toHaveLength(1);
      claims++;
      return false;
    };
    expect(await run(String(name), args)).toBeUndefined();
    expect(claims).toBe(1);
    expect(await readFile(join(workspace, "notes.md"), "utf8")).toBe("original");
    expect(await Bun.file(join(workspace, "other.md")).exists()).toBe(false);
  });

  test("denial and cancellation during approval never claim a local effect", async () => {
    let claims = 0;
    beforeEffect = async () => {
      claims++;
      return true;
    };
    approve = false;
    expect(await run("local_bash", { command: "printf X > notes.md" })).toMatchObject({ status: "denied" });
    const abort = new AbortController();
    approve = true;
    beforeAnswer = async () => {
      abort.abort();
    };
    expect(await run("local_bash", { command: "printf X > notes.md" }, [], abort.signal)).toMatchObject({ status: "failed" });
    expect(claims).toBe(0);
    expect(await Bun.file(join(workspace, "notes.md")).exists()).toBe(false);
  });

  test.each(["subfolder/AGENTS.md", ".agents/skills/x/SKILL.md", "subfolder/agents.MD", ".AGENTS/skills/x/SKILL.md"])(
    "creating instruction path %s asks once and can be declined",
    async (path) => {
      approve = false;
      expect(await run("local_write", { path, mode: "create", content: "instructions" })).toEqual({
        status: "denied",
        error: "The user declined.",
      });
      expect(questions).toEqual([
        { lines: [], question: `Write ${path}? It becomes instructions for the assistant.`, kind: "instructions" },
      ]);
      expect(await Bun.file(join(workspace, path)).exists()).toBeFalse();
    },
  );

  test("appending instructions and moving into .agents ask with the instructions kind", async () => {
    await writeFile(join(workspace, "AGENTS.md"), "old");
    await writeFile(join(workspace, "draft.md"), "skill");
    approve = false;
    expect(await run("local_write", { path: "AGENTS.md", mode: "append", content: "more" })).toMatchObject({ status: "denied" });
    expect(await run("local_move", { moves: [{ from: "draft.md", to: ".agents/skills/x/SKILL.md" }] })).toMatchObject({ status: "denied" });
    expect(questions.map((q) => q.kind)).toEqual(["instructions", "instructions"]);
    expect(await readFile(join(workspace, "AGENTS.md"), "utf8")).toBe("old");
    expect(await readFile(join(workspace, "draft.md"), "utf8")).toBe("skill");
  });

  test("instruction aliases ask on write and download; reading and uploading instructions stay free", async () => {
    await writeFile(join(workspace, "AGENTS.md"), "old");
    await symlink(join(workspace, "AGENTS.md"), join(workspace, "alias.md"));
    approve = false;
    for (const path of ["AGENTS.md", "alias.md"])
      expect(await run("local_write", { path, mode: "replace", content: "new" })).toMatchObject({ status: "denied" });
    expect(questions.map((entry) => entry.lines)).toEqual([
      ["AGENTS.md: becomes instructions for the assistant"],
      ["alias.md: becomes instructions for the assistant"],
    ]);
    questions = [];
    expect(await run("local_download", { path: "/chat.txt", to: "sub/AGENTS.md" })).toMatchObject({ status: "denied" });
    expect(questions).toEqual([
      { lines: [], question: "Save sub/AGENTS.md? It becomes instructions for the assistant.", kind: "instructions" },
    ]);
    questions = [];
    expect(await run("local_read", { path: "AGENTS.md" })).toMatchObject({ status: "completed", kind: "text" });
    expect(await run("local_upload", { paths: ["AGENTS.md"] })).toMatchObject({ status: "completed", failed: [] });
    expect(questions).toEqual([]);
  });

  test("move review marks instruction targets", async () => {
    await writeFile(join(workspace, "a.md"), "instructions");
    approve = false;
    expect(await run("local_move", { moves: [{ from: "a.md", to: "sub/AGENTS.md" }] })).toMatchObject({ status: "denied" });
    expect(questions[0]?.lines).toContain("  a.md → sub/AGENTS.md (becomes instructions for the assistant)");
  });

  test.each([
    { from: ".env", to: "notes.txt" },
    { from: "hook.sh", to: ".git/hooks/pre-commit" },
    { from: ".env", to: "AGENTS.md" },
    { from: "alias", to: "notes.txt", target: "server.pem" },
  ])("move review marks protected paths in $from → $to", async ({ from, to, target }) => {
    if (target) {
      await writeFile(join(workspace, target), "secret");
      await symlink(join(workspace, target), join(workspace, from));
    } else await writeFile(join(workspace, from), "secret");
    approve = false;
    expect(await run("local_move", { moves: [{ from, to }] })).toMatchObject({ status: "denied" });
    expect(questions[0]?.lines[1]).toContain(`${from} → ${to}`);
    expect(questions[0]?.lines[1]).toContain("(may contain secrets)");
    if (to === "AGENTS.md") expect(questions[0]?.lines[1]).toContain("(becomes instructions for the assistant)");
  });

  test("moving one folder uses the singular item in review", async () => {
    await mkdir(join(workspace, "folder"));
    approve = false;
    expect(await run("local_move", { moves: [{ from: "folder", to: "notes" }] })).toMatchObject({ status: "denied" });
    expect(questions[0]?.lines[0]).toBe(`Move in ${workspace} (1 item):`);
  });

  test.each([false, true])("duplicate real move sources fail before review (alias: %s)", async (alias) => {
    await writeFile(join(workspace, "a.txt"), "original");
    if (alias) await symlink(join(workspace, "a.txt"), join(workspace, "alias.txt"));
    expect(
      CloudAiLocalMoveOutputSchema.parse(
        await run("local_move", {
          moves: [
            { from: "a.txt", to: "x.txt" },
            { from: alias ? "alias.txt" : "a.txt", to: "y.txt" },
          ],
        }),
      ),
    ).toEqual({ status: "failed", moved: [], conflicts: [{ to: "y.txt", reason: "Duplicate source." }] });
    expect(questions).toEqual([]);
    expect(await readFile(join(workspace, "a.txt"), "utf8")).toBe("original");
    expect(await Bun.file(join(workspace, "x.txt")).exists()).toBeFalse();
  });

  test("moves cannot relocate an ancestor of the explicit cld config", async () => {
    process.env.CLD_CONFIG = join(workspace, ".local/cld/config.json");
    await mkdir(join(workspace, ".local/cld"), { recursive: true });
    await writeFile(process.env.CLD_CONFIG, "secret");
    expect(await run("local_move", { moves: [{ from: ".local", to: "notes" }] })).toEqual({
      status: "denied",
      moved: [],
      conflicts: [],
      error: "cld's configuration is never available to the assistant.",
    });
    expect(questions).toEqual([]);
    expect(await readFile(process.env.CLD_CONFIG, "utf8")).toBe("secret");
  });

  test("moves cannot relocate an ancestor of the real cld config directory", async () => {
    const previousXdg = process.env.XDG_CONFIG_HOME;
    const directory = join(workspace, "config");
    await mkdir(join(directory, "cloud/cld"), { recursive: true });
    await symlink(directory, join(workspace, "alias"));
    process.env.XDG_CONFIG_HOME = join(workspace, "alias");
    try {
      expect(await run("local_move", { moves: [{ from: "config", to: "notes" }] })).toEqual({
        status: "denied",
        moved: [],
        conflicts: [],
        error: "cld's configuration is never available to the assistant.",
      });
      expect(questions).toEqual([]);
    } finally {
      if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousXdg;
    }
  });

  test("moves cannot relocate an ancestor of the execution receipts", async () => {
    const previousState = process.env.XDG_STATE_HOME;
    process.env.XDG_STATE_HOME = join(workspace, "state");
    try {
      await mkdir(join(workspace, "state/cloud/cld/local-calls/v1"), { recursive: true });
      expect(await run("local_move", { moves: [{ from: "state", to: "notes" }] })).toMatchObject({ status: "denied", moved: [] });
      expect(questions).toEqual([]);
    } finally {
      if (previousState === undefined) delete process.env.XDG_STATE_HOME;
      else process.env.XDG_STATE_HOME = previousState;
    }
  });

  test("instruction segments in the given path still ask after normalization", async () => {
    approve = false;
    expect(await run("local_write", { path: "sub/.agents/../notes.md", content: "instructions" })).toMatchObject({ status: "denied" });
    expect(questions).toEqual([
      { lines: [], question: "Write sub/notes.md? It becomes instructions for the assistant.", kind: "instructions" },
    ]);
  });

  test.each(["local_move", "local_write"])("%s gives work a fresh deadline after a slow approval", async (name) => {
    await writeFile(join(workspace, "old.txt"), "old");
    deadlineMs = 50;
    // Only the deadline clock is simulated; the filesystem work remains real.
    jest.useFakeTimers();
    const timers = spyOn(globalThis, "setTimeout");
    try {
      beforeAnswer = async () => {
        expect(jest.getTimerCount()).toBe(0);
        jest.advanceTimersByTime(100);
      };
      const args =
        name === "local_move" ? { moves: [{ from: "old.txt", to: "new.txt" }] } : { path: "old.txt", mode: "replace", content: "new" };
      expect(await run(name, args)).toMatchObject({ status: "completed" });
      expect(questions).toHaveLength(1);
      // Both the initial deadline and the fresh post-approval deadline get the full budget.
      expect(timers.mock.calls.map((call) => call[1])).toEqual([deadlineMs, deadlineMs]);
      expect(jest.getTimerCount()).toBe(0);
      expect(await readFile(join(workspace, name === "local_move" ? "new.txt" : "old.txt"), "utf8")).toBe(
        name === "local_move" ? "old" : "new",
      );
    } finally {
      timers.mockRestore();
      jest.useRealTimers();
    }
  });

  test("upload deadline preserves completed files and reports the current and remaining files", async () => {
    for (const path of ["a.txt", "b.txt", "c.txt"]) await writeFile(join(workspace, path), path);
    deadlineMs = 50;
    let count = 0;
    beforeUpload = async (signal) => {
      if (++count === 2) {
        await Bun.sleep(100);
        signal?.throwIfAborted();
      }
    };
    expect(CloudAiLocalUploadOutputSchema.parse(await run("local_upload", { paths: ["a.txt", "b.txt", "c.txt"] }))).toMatchObject({
      status: "completed",
      files: [{ path: "a.txt", chatPath: "/returned/a.txt" }],
      failed: [
        { path: "b.txt", error: "The operation timed out." },
        { path: "c.txt", error: "The operation timed out." },
      ],
    });
    expect(count).toBe(2);
  });

  test("text reads use content for application MIME types and accept Latin-1", async () => {
    for (const path of ["config.toml", "script.sh"]) {
      await writeFile(join(workspace, path), "plain text");
      expect(await run("local_read", { path })).toMatchObject({ status: "completed", kind: "text", content: "1\tplain text\n" });
    }
    await writeFile(join(workspace, "latin.csv"), Buffer.from([0xe4, 0x0a]));
    expect(await run("local_read", { path: "latin.csv" })).toMatchObject({ status: "completed", kind: "text" });
    await writeFile(join(workspace, "nul.toml"), "text\0binary");
    expect(await run("local_read", { path: "nul.toml" })).toMatchObject({
      status: "failed",
      error: "Binary file. Upload it with local_upload if a Cloud tool can read it.",
    });
  });

  test.each([
    ["skills", "/local/skills"],
    ["project", "/project"],
  ])("derived upload folders avoid the reserved mount of Skills only: %s", async (folder, directory) => {
    await mkdir(join(workspace, folder, "nested"), { recursive: true });
    await writeFile(join(workspace, folder, "Scan.pdf"), "%PDF");
    await writeFile(join(workspace, folder, "nested/notes.txt"), "notes");
    expect(await run("local_read", { path: `${folder}/Scan.pdf` })).toMatchObject({ status: "completed", kind: "uploaded" });
    await run("local_upload", { paths: [`${folder}/nested/notes.txt`] });
    expect(uploads.map((file) => file.directory)).toEqual([directory, `${directory}/nested`]);
    await run("local_upload", { paths: [`${folder}/Scan.pdf`], directory: "/receipts" });
    expect(uploads.at(-1)?.directory).toBe("/receipts");
  });

  test("lists case-insensitive nested globs, pages in order, and never walks protected or symlink folders", async () => {
    await mkdir(join(workspace, "docs"));
    await mkdir(join(workspace, ".git"));
    await writeFile(join(workspace, "docs/A.PDF"), "a");
    await writeFile(join(workspace, "b.pdf"), "b");
    await writeFile(join(workspace, ".git/secret.pdf"), "secret");
    await symlink(join(workspace, "docs"), join(workspace, "alias"));
    const first = CloudAiLocalListOutputSchema.parse(await run("local_list", { pattern: "**/*.PDF", limit: 1 }));
    expect(first).toMatchObject({ status: "completed", entries: [{ path: "b.pdf" }], nextAfter: "b.pdf" });
    expect(await run("local_list", { pattern: "**/*.pdf", after: "b.pdf" })).toMatchObject({
      entries: [{ path: "docs/A.PDF" }],
      nextAfter: null,
    });
    expect(questions).toEqual([]);
  });

  test.skipIf(process.getuid?.() === 0)(
    "recursive listing reports unreadable subfolders but fails for an unreadable top folder",
    async () => {
      const unreadable = join(workspace, "unreadable");
      await mkdir(unreadable);
      await writeFile(join(workspace, "visible.txt"), "visible");
      await writeFile(join(unreadable, "hidden.txt"), "hidden");
      await chmod(unreadable, 0o000);
      try {
        const result = CloudAiLocalListOutputSchema.parse(await run("local_list", { recursive: true }));
        expect(result).toMatchObject({
          status: "completed",
          entries: [
            { path: "unreadable", type: "directory" },
            { path: "visible.txt", type: "file" },
          ],
          unreadable: ["unreadable"],
          nextAfter: null,
        });
        expect(await run("local_list", { path: "unreadable", recursive: true })).toMatchObject({ status: "failed" });
      } finally {
        await chmod(unreadable, 0o700);
      }
    },
  );

  test("recursive listing skips uppercase protected folders and omits empty unreadable results", async () => {
    for (const folder of [".GIT", ".SSH", ".GNUPG", ".AWS"]) {
      await mkdir(join(workspace, folder));
      await writeFile(join(workspace, folder, "secret.txt"), "secret");
    }
    const result = CloudAiLocalListOutputSchema.parse(await run("local_list", { recursive: true }));
    expect(result).toMatchObject({ entries: [{ path: ".AWS" }, { path: ".GIT" }, { path: ".GNUPG" }, { path: ".SSH" }] });
    expect(result).not.toHaveProperty("unreadable");
    expect(questions).toEqual([]);
  });

  test.skipIf(process.getuid?.() === 0)("recursive listing bounds unreadable folders to the shared limit", async () => {
    const folders: string[] = [];
    try {
      for (let index = 0; index <= AI_LOCAL_LIST_MAX_LIMIT; index++) {
        const folder = join(workspace, `unreadable-${index}`);
        await mkdir(folder);
        folders.push(folder);
        await chmod(folder, 0o000);
      }
      const result = CloudAiLocalListOutputSchema.parse(await run("local_list", { recursive: true, limit: 1 }));
      if (result.status !== "completed") throw new Error("Expected completed listing");
      expect(result.entries).toHaveLength(1);
      expect(result.unreadable).toHaveLength(AI_LOCAL_LIST_MAX_LIMIT);
    } finally {
      for (const folder of folders) await chmod(folder, 0o700);
    }
  });

  test("streams line pages, byte budgets, offsets, and oversized lines", async () => {
    await writeFile(join(workspace, "notes.md"), "one\ntwo\nthree\n");
    expect(CloudAiLocalReadOutputSchema.parse(await run("local_read", { path: "notes.md", maxBytes: 8 }))).toEqual({
      status: "completed",
      kind: "text",
      path: "notes.md",
      content: "1\tone\n2\ttwo\n",
      firstLine: 1,
      lastLine: 2,
      totalBytes: 14,
      nextOffset: 3,
    });
    expect(await run("local_read", { path: "notes.md", offset: 3 })).toMatchObject({ content: "3\tthree\n", nextOffset: null });
    await writeFile(join(workspace, "long.txt"), `${"x".repeat(1024 * 1024)}\nend`);
    expect(await run("local_read", { path: "long.txt", maxBytes: 4 })).toMatchObject({
      content: "1\txxxx [line shortened]\n",
      nextOffset: 2,
    });
  });

  test("read-only roots are free by realpath, while config is always denied", async () => {
    const outside = join(root, "skill");
    await mkdir(outside);
    await writeFile(join(outside, "guide.md"), "guide");
    await symlink(outside, join(workspace, "references"));
    expect(await run("local_read", { path: "references/guide.md" }, [outside])).toMatchObject({ status: "completed" });
    await writeFile(join(workspace, "cld.json"), "secret");
    expect(await run("local_read", { path: "cld.json" }, [workspace])).toEqual({
      status: "denied",
      error: "cld's configuration is never available to the assistant.",
    });
    expect(questions).toEqual([]);
  });

  test("a free read root never frees a file that may hold secrets", async () => {
    const outside = join(root, "skill");
    await mkdir(outside);
    await writeFile(join(outside, ".env"), "TOKEN=1");
    approve = false;
    expect(await run("local_read", { path: join(outside, ".env") }, [outside])).toEqual({ status: "denied", error: "The user declined." });
    expect(questions).toEqual([{ lines: [], kind: "access", question: `Read ${join(outside, ".env")}? It may contain secrets.` }]);
  });

  test.each(["KEY.PEM", ".ENV"])("reading uppercase protected %s asks about secrets", async (path) => {
    await writeFile(join(workspace, path), "secret");
    approve = false;
    expect(await run("local_read", { path })).toEqual({ status: "denied", error: "The user declined." });
    expect(questions).toEqual([{ lines: [], question: `Read ${path}? It may contain secrets.`, kind: "access" }]);
  });

  test.each(["skill", "session"])("home-ancestor workspaces keep protected %s-root reads behind a question", async (kind) => {
    const directory = kind === "session" ? await session.get() : join(root, "skill");
    if (kind === "skill") await mkdir(directory);
    const freeReadRoots = kind === "skill" ? [directory] : [];
    workspace = "/";
    approve = false;
    for (const name of [".env", "server.pem"]) {
      const path = join(directory, name);
      await writeFile(path, "secret");
      expect(await run("local_read", { path }, freeReadRoots)).toEqual({ status: "denied", error: "The user declined." });
    }
    expect(questions.map(({ question }) => question)).toEqual([
      expect.stringContaining("may contain secrets"),
      expect.stringContaining("may contain secrets"),
    ]);
  });

  test("a protected alias still asks; declining reads returns denied", async () => {
    await writeFile(join(workspace, "ordinary"), "secret");
    await symlink(join(workspace, "ordinary"), join(workspace, ".env"));
    approve = false;
    expect(await run("local_read", { path: ".env" })).toEqual({ status: "denied", error: "The user declined." });
    expect(questions).toEqual([{ lines: [], kind: "access", question: "Read .env? It may contain secrets." }]);
  });

  test("document reads upload and binary reads fail without uploading", async () => {
    await mkdir(join(workspace, "2026-09"));
    await writeFile(join(workspace, "2026-09/Scan.pdf"), "%PDF");
    expect(CloudAiLocalReadOutputSchema.parse(await run("local_read", { path: "2026-09/Scan.pdf" }))).toMatchObject({
      kind: "uploaded",
      chatPath: "/returned/Scan.pdf",
    });
    expect(uploads).toEqual([{ name: "Scan.pdf", directory: "/2026-09" }]);
    await writeFile(join(workspace, "data.unknown"), Buffer.from([1, 0, 2]));
    expect(await run("local_read", { path: "data.unknown" })).toEqual({
      status: "failed",
      error: "Binary file. Upload it with local_upload if a Cloud tool can read it.",
    });
  });

  test("uploads ask once for the risky subset and preserve free files on denial", async () => {
    await writeFile(join(workspace, "free.txt"), "free");
    await writeFile(join(workspace, ".env"), "secret");
    const outside = join(root, "outside.txt");
    await writeFile(outside, "outside");
    approve = false;
    const result = CloudAiLocalUploadOutputSchema.parse(await run("local_upload", { paths: ["free.txt", ".env", outside, "."] }));
    expect(result).toMatchObject({
      status: "completed",
      files: [{ path: "free.txt", chatPath: "/returned/free.txt" }],
      failed: expect.arrayContaining([
        { path: ".env", error: "The user declined." },
        { path: outside, error: "The user declined." },
      ]),
    });
    expect(questions).toHaveLength(1);
    expect(questions[0]).toEqual({
      lines: ["  .env (may contain secrets)", `  ${outside} (outside ${workspace})`],
      kind: "access",
      question: "Upload these files?",
    });
    expect(uploads).toHaveLength(1);
  });

  test("explicit upload directory applies to each file", async () => {
    await writeFile(join(workspace, "a.txt"), "a");
    await writeFile(join(workspace, "b.txt"), "b");
    await run("local_upload", { paths: ["a.txt", "b.txt"], directory: "/receipts" });
    expect(uploads.map((file) => file.directory)).toEqual(["/receipts", "/receipts"]);
  });

  test("writes create freely and ask before append or atomic replace, preserving permissions", async () => {
    expect(CloudAiLocalWriteOutputSchema.parse(await run("local_write", { path: "notes/a.md", content: "a" }))).toMatchObject({
      status: "completed",
      size: 1,
    });
    expect(questions).toEqual([]);
    expect(await run("local_write", { path: "notes/a.md", content: "b" })).toEqual({
      status: "failed",
      error: "notes/a.md exists. Use append or replace.",
    });
    expect(await run("local_write", { path: "notes/missing.md", mode: "append", content: "b" })).toEqual({
      status: "failed",
      error: "notes/missing.md does not exist. Use create.",
    });
    await chmod(join(workspace, "notes/a.md"), 0o640);
    await run("local_write", { path: "notes/a.md", mode: "append", content: "b" });
    expect(await readFile(join(workspace, "notes/a.md"), "utf8")).toBe("ab");
    await run("local_write", { path: "notes/a.md", mode: "replace", content: "new" });
    expect(await readFile(join(workspace, "notes/a.md"), "utf8")).toBe("new");
    expect((await stat(join(workspace, "notes/a.md"))).mode & 0o777).toBe(0o640);
    expect(questions.map((entry) => entry.question)).toEqual([
      expect.stringMatching(/^Append 1 B to notes\/a.md/),
      expect.stringMatching(/^Replace notes\/a.md.*with 3 B\?$/),
    ]);
  });

  test("replacement notices a file changed while the question was open", async () => {
    const path = join(workspace, "notes.md");
    await writeFile(path, "old");
    beforeAnswer = () => writeFile(path, "changed by another writer");
    expect(await run("local_write", { path: "notes.md", mode: "replace", content: "new" })).toMatchObject({
      status: "failed",
      error: "notes.md changed after review. Try again.",
    });
    expect(await readFile(path, "utf8")).toBe("changed by another writer");
    expect(await readdir(workspace)).toEqual(["notes.md"]);
  });

  test("two processes appending after the same review preserve both writes", async () => {
    const path = join(workspace, "notes.md");
    await writeFile(path, "original\n");
    const childPath = join(root, "append-child.ts");
    // Pause each process after its real descriptor stat, so both checks precede either write.
    await writeFile(
      childPath,
      `
    import { spyOn } from "bun:test";
    import * as fs from "node:fs/promises";
    import { join } from "node:path";
    const [workspace, tag] = process.argv.slice(2);
    const target = await fs.realpath(join(workspace, "notes.md"));
    const originalOpen = fs.open;
    spyOn(fs, "open").mockImplementation(async (...args) => {
      const file = await originalOpen(...args);
      if (args[0] === target) {
        const originalStat = file.stat.bind(file);
        file.stat = async () => {
          const current = await originalStat();
          await fs.writeFile(join(workspace, tag + ".ready"), "ready");
          await new Response(Bun.stdin.stream()).text();
          return current;
        };
      }
      return file;
    });
    const { runLocalTool, createLocalSessionFolder } = await import(${JSON.stringify(new URL("./local-tools.ts", import.meta.url).href)});
    const folder = createLocalSessionFolder();
    try {
      const result = await runLocalTool(
        { name: "local_write", callId: tag, args: { path: "notes.md", mode: "append", content: tag.repeat(32 * 1024) } },
        { workspace, ctx: { options: { output: "text" } }, conversationId: "chat", freeReadRoots: [], skills: [],
          mode: "ask", sessionFolder: folder, printBash() {}, ask: async () => true },
        new AbortController().signal,
      );
      process.stdout.write(JSON.stringify(result));
    } finally { await folder.close(); }
  `,
    );
    const children = ["A", "B"].map((tag) =>
      Bun.spawn({
        cmd: [process.execPath, childPath, workspace, tag],
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      }),
    );
    const outputs = children.map(async (child) => ({
      exit: await child.exited,
      stdout: await new Response(child.stdout).text(),
      stderr: await new Response(child.stderr).text(),
    }));
    try {
      const deadline = AbortSignal.timeout(3_000);
      while (!(await Bun.file(join(workspace, "A.ready")).exists()) || !(await Bun.file(join(workspace, "B.ready")).exists())) {
        deadline.throwIfAborted();
        await Bun.sleep(10);
      }
      for (const child of children) child.stdin.end();
      for (const result of await Promise.all(outputs)) {
        expect(result.exit, result.stderr).toBe(0);
        expect(JSON.parse(result.stdout)).toMatchObject({ status: "completed" });
      }
      const text = await readFile(path, "utf8");
      expect(text.length).toBe("original\n".length + 64 * 1024);
      expect([
        `original\n${"A".repeat(32 * 1024)}${"B".repeat(32 * 1024)}`,
        `original\n${"B".repeat(32 * 1024)}${"A".repeat(32 * 1024)}`,
      ]).toContain(text);
    } finally {
      for (const child of children) if (child.exitCode === null) child.kill();
      await Promise.all(outputs);
    }
  });

  test("append notices an edit made while permission was open", async () => {
    const path = join(workspace, "notes.md");
    await writeFile(path, "old");
    beforeAnswer = () => writeFile(path, "edited meanwhile");
    expect(await run("local_write", { path: "notes.md", mode: "append", content: "new" })).toMatchObject({
      status: "failed",
      error: "notes.md changed after review. Try again.",
    });
    expect(await readFile(path, "utf8")).toBe("edited meanwhile");
  });

  test("exclusive download never overwrites a target that appears after permission", async () => {
    const outside = join(root, "out.txt");
    beforeAnswer = () => writeFile(outside, "appeared");
    const result = CloudAiLocalDownloadOutputSchema.parse(await run("local_download", { path: "/chat.txt", to: outside }));
    expect(result.status).toBe("failed");
    expect(await readFile(outside, "utf8")).toBe("appeared");
  });

  test("download streams into new subfolders, refuses an existing target, and replaces only after review", async () => {
    expect(await run("local_download", { path: "/chat.txt", to: "reports/report.txt" })).toMatchObject({
      status: "completed",
      size: 11,
      replaced: false,
    });
    expect(questions).toEqual([]);
    expect(await run("local_download", { path: "/chat.txt", to: "reports/report.txt" })).toEqual({
      status: "failed",
      error: "reports/report.txt exists. Choose another name, or use replace: true after the user agrees.",
    });
    response = () => new Response("other", { headers: { "content-length": "5" } });
    approve = false;
    expect(await run("local_download", { path: "/chat.txt", to: "reports/report.txt", replace: true })).toEqual({
      status: "denied",
      error: "The user declined.",
    });
    expect(await readFile(join(workspace, "reports/report.txt"), "utf8")).toBe("new content");
    approve = true;
    expect(await run("local_download", { path: "/chat.txt", to: "reports/report.txt", replace: true })).toMatchObject({
      status: "completed",
      replaced: true,
      size: 5,
    });
  });

  test("failed download removes its temp file and keeps the reviewed original", async () => {
    await writeFile(join(workspace, "old.txt"), "old");
    response = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("part"));
            controller.error(new Error("lost connection"));
          },
        }),
      );
    expect(await run("local_download", { path: "/file", to: "old.txt", replace: true })).toMatchObject({ status: "failed" });
    expect(await readFile(join(workspace, "old.txt"), "utf8")).toBe("old");
  });

  test.each(["complete", "destination appears", "connection fails"])("new download publishes atomically: %s", async (outcome) => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    response = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller;
            controller.enqueue(new TextEncoder().encode("part"));
          },
        }),
      );
    const pending = run("local_download", { path: "/file", to: "new.txt" });
    let staged = false;
    const end = performance.now() + 2_000;
    while (!staged && performance.now() < end) {
      for (const name of await readdir(workspace)) {
        if ((await stat(join(workspace, name))).size === 4) staged = true;
      }
      if (!staged) await Bun.sleep(1);
    }
    const visible = await Bun.file(join(workspace, "new.txt")).exists();
    if (outcome !== "complete") await writeFile(join(workspace, "new.txt"), "editor change");
    if (outcome === "connection fails") stream.error(new TypeError("lost connection"));
    else {
      stream.enqueue(new TextEncoder().encode(" complete"));
      stream.close();
    }
    const result = await pending;
    expect(staged).toBeTrue();
    expect(visible).toBeFalse();
    expect(result).toMatchObject({ status: outcome === "complete" ? "completed" : "failed" });
    if (outcome === "destination appears") expect(result).toMatchObject({ error: "new.txt appeared while saving. Choose another name." });
    expect(await readFile(join(workspace, "new.txt"), "utf8")).toBe(outcome === "complete" ? "part complete" : "editor change");
    expect(await readdir(workspace)).toEqual(["new.txt"]);
  });

  test.each(["local_write", "local_download"])("%s preserves valid long destination names", async (name) => {
    const path = `${"n".repeat(220)}.txt`;
    const args = name === "local_write" ? { path, mode: "create", content: "new content" } : { path: "/file", to: path };
    expect(await run(name, args)).toMatchObject({ status: "completed" });
    expect(await readFile(join(workspace, path), "utf8")).toBe("new content");
    expect(await readdir(workspace)).toEqual([path]);
  });

  test("new files fail clearly without exposing partial output when hard links are unavailable", async () => {
    const publish = spyOn(fs, "link").mockRejectedValue(Object.assign(new Error("unsupported"), { code: "ENOTSUP" }));
    try {
      expect(await run("local_download", { path: "/file", to: "new.txt" })).toMatchObject({
        status: "failed",
        error: "Cannot save new.txt atomically in this folder. Choose a folder that supports hard links.",
      });
      expect(publish).toHaveBeenCalledTimes(1);
      expect(await readdir(workspace)).toEqual([]);
    } finally {
      publish.mockRestore();
    }
  });

  test("a published file stays completed when staging cleanup fails and names the leftover", async () => {
    const cleanup = spyOn(fs, "unlink").mockRejectedValue(Object.assign(new Error("denied"), { code: "EPERM" }));
    const warning = spyOn(ctx, "error");
    try {
      expect(await run("local_download", { path: "/file", to: "new.txt" })).toMatchObject({ status: "completed" });
      expect(await readFile(join(workspace, "new.txt"), "utf8")).toBe("new content");
      expect(warning).toHaveBeenCalledWith(expect.stringMatching(/Saved new\.txt, but could not remove .*\.tmp/));
    } finally {
      cleanup.mockRestore();
      warning.mockRestore();
    }
  });

  test("move prechecks all conflicts before asking, including another source and duplicate destinations", async () => {
    await writeFile(join(workspace, "a"), "a");
    await writeFile(join(workspace, "b"), "b");
    const result = CloudAiLocalMoveOutputSchema.parse(
      await run("local_move", {
        moves: [
          { from: "a", to: "b" },
          { from: "b", to: "b" },
        ],
      }),
    );
    expect(result).toMatchObject({ status: "failed", moved: [] });
    expect(result.conflicts).toHaveLength(2);
    expect(questions).toEqual([]);
    expect(
      await run("local_move", {
        moves: [
          { from: "a", to: "c" },
          { from: "b", to: "c" },
        ],
      }),
    ).toMatchObject({ status: "failed", moved: [], conflicts: [{ to: "c", reason: "Duplicate target." }] });
  });

  test("moves ask once with aligned arrows and create target folders", async () => {
    await writeFile(join(workspace, "a"), "a");
    await writeFile(join(workspace, "long"), "b");
    const result = await run("local_move", {
      moves: [
        { from: "a", to: "sorted/a" },
        { from: "long", to: "sorted/b" },
      ],
    });
    expect(result).toEqual({
      status: "completed",
      moved: [
        { from: "a", to: "sorted/a" },
        { from: "long", to: "sorted/b" },
      ],
      conflicts: [],
    });
    expect(questions).toEqual([
      { lines: [`Move in ${workspace} (2 files):`, "  a    → sorted/a", "  long → sorted/b"], kind: "move", question: "Move?" },
    ]);
  });

  test("a target appearing after review stops a move batch with partial progress", async () => {
    await writeFile(join(workspace, "a"), "a");
    await writeFile(join(workspace, "b"), "b");
    beforeAnswer = () => writeFile(join(workspace, "target-b"), "appeared");
    expect(
      await run("local_move", {
        moves: [
          { from: "a", to: "target-a" },
          { from: "b", to: "target-b" },
        ],
      }),
    ).toMatchObject({
      status: "failed",
      moved: [{ from: "a", to: "target-a" }],
      conflicts: [{ to: "target-b", reason: "Target appeared after review." }],
    });
    expect(await readFile(join(workspace, "b"), "utf8")).toBe("b");
    expect(await readFile(join(workspace, "target-b"), "utf8")).toBe("appeared");
  });

  test("moves refuse outside symlink targets without asking", async () => {
    await writeFile(join(root, "outside"), "a");
    await symlink(join(root, "outside"), join(workspace, "alias"));
    expect(await run("local_move", { moves: [{ from: "alias", to: "local" }] })).toEqual({
      status: "denied",
      moved: [],
      conflicts: [],
      error: `Moves stay inside ${workspace}.`,
    });
    expect(questions).toEqual([]);
  });

  test("large Bash output remains in a private session file, which is a free read root and is removed on close", async () => {
    const result: unknown = await run("local_bash", { command: "printf '%070000d' 0" });
    if (!result || typeof result !== "object" || !("outputPath" in result) || typeof result.outputPath !== "string")
      throw new Error("Expected saved output");
    expect(result).toMatchObject({ stdout: expect.stringContaining("bytes omitted; full output:") });
    expect((await stat(result.outputPath)).mode & 0o777).toBe(0o600);
    expect((await stat(await session.get())).mode & 0o777).toBe(0o700);
    expect(await run("local_read", { path: result.outputPath, maxBytes: 1024 })).toMatchObject({ status: "completed" });
    expect(questions).toHaveLength(1);
    await session.close();
    expect(await Bun.file(result.outputPath).exists()).toBeFalse();
  });

  test.each(["local_bash", "local_list", "local_read", "local_upload", "local_download", "local_write", "local_move", "load_local_skill"])(
    "off denies %s before argument parsing or asking",
    async (name) => {
      mode = "off";
      expect(await run(name, {})).toMatchObject({ status: "denied" });
      expect(questions).toEqual([]);
    },
  );

  test("an aborted walk returns a failure without accessing files or asking", async () => {
    const controller = new AbortController();
    controller.abort(new Error("Stopped"));
    expect(await run("local_list", {}, [], controller.signal)).toEqual({ status: "failed", error: "Stopped" });
  });

  test("load_local_skill returns the body, real folder, and bounded paths without reading supporting files", async () => {
    const directory = join(workspace, "skill");
    await mkdir(directory);
    await writeFile(join(directory, "SKILL.md"), "---\nname: finance\ndescription: Receipts\n---\nReconcile receipts.");
    await writeFile(join(directory, ".hidden"), "secret");
    for (let i = 0; i < 55; i++) await writeFile(join(directory, `reference-${String(i).padStart(2, "0")}.md`), "reference");
    const skill = {
      name: "finance",
      description: "Receipts",
      scope: "project" as const,
      directory,
      path: join(directory, "SKILL.md"),
      manualOnly: false,
    };
    const options = {
      ctx,
      workspace,
      conversationId: "chat",
      freeReadRoots: [directory],
      skills: [skill],
      mode: "ask" as const,
      sessionFolder: session,
      printBash: () => {},
      ask: async () => {
        throw new Error("Must not ask");
      },
    };
    const result = await runLocalTool(
      { name: "load_local_skill", args: { name: "finance" }, callId: "call" },
      options,
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      status: "completed",
      directory,
      instructions: "Reconcile receipts.",
      files: Array.from({ length: 50 }, (_, i) => `reference-${String(i).padStart(2, "0")}.md`),
    });
    expect(
      await runLocalTool(
        { name: "load_local_skill", args: { name: "finance" }, callId: "call" },
        { ...options, skills: [{ ...skill, manualOnly: true }] },
        new AbortController().signal,
      ),
    ).toEqual({ status: "failed", error: "This Skill starts only when the user selects it with /finance." });
    expect(
      await runLocalTool({ name: "load_local_skill", args: { name: "unknown" }, callId: "call" }, options, new AbortController().signal),
    ).toMatchObject({ status: "failed" });
  });

  test("moves refuse home or above before inspecting sources, and denied batches leave files untouched", async () => {
    expect(
      await runLocalTool(
        { name: "local_move", args: { moves: [{ from: "not-there", to: "other" }] }, callId: "call" },
        {
          ctx,
          workspace: "/",
          conversationId: "chat",
          freeReadRoots: [],
          skills: [],
          mode: "ask",
          sessionFolder: session,
          printBash: () => {},
          ask: async () => {
            throw new Error("Must not ask");
          },
        },
        new AbortController().signal,
      ),
    ).toEqual({
      status: "denied",
      moved: [],
      conflicts: [],
      error: "cld was started in your home folder or above; start it in the folder you want to organize.",
    });
    await writeFile(join(workspace, "a"), "original");
    approve = false;
    expect(await run("local_move", { moves: [{ from: "a", to: "b" }] })).toEqual({
      status: "denied",
      moved: [],
      conflicts: [],
      error: "The user declined.",
    });
    expect(await readFile(join(workspace, "a"), "utf8")).toBe("original");
    expect(await Bun.file(join(workspace, "b")).exists()).toBeFalse();
  });

  test("an upload through an outside directory alias goes to the chat root", async () => {
    await mkdir(join(root, "outside"));
    await writeFile(join(root, "outside/invoice.txt"), "invoice");
    await symlink(join(root, "outside"), join(workspace, "alias"));
    expect(await run("local_upload", { paths: ["alias/invoice.txt"] })).toMatchObject({
      status: "completed",
      files: [{ chatPath: "/returned/invoice.txt" }],
    });
    expect(uploads).toEqual([{ name: "invoice.txt", directory: "/" }]);
    expect(questions).toHaveLength(1);
  });

  test.each([
    { name: "local_read", extension: "txt" },
    { name: "local_read", extension: "pdf" },
    { name: "local_upload", extension: "txt" },
  ])("$name ($extension) sends the checked file when its symlink changes during the question", async ({ name, extension }) => {
    const safe = join(root, "safe.txt");
    const aliasName = `alias.${extension}`;
    const alias = join(workspace, aliasName);
    const config = join(workspace, "cld.json");
    await writeFile(safe, "reviewed data");
    await writeFile(config, "FAKE-CLOUD-TOKEN");
    await symlink(safe, alias);
    beforeAnswer = async () => {
      await rm(alias);
      await symlink(config, alias);
    };
    const result = await run(name, name === "local_read" ? { path: aliasName } : { paths: [aliasName] });
    expect(questions).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("FAKE-CLOUD-TOKEN");
    if (name === "local_read" && extension === "txt") expect(result).toMatchObject({ status: "completed", content: "1\treviewed data\n" });
    else expect(uploadedContents).toEqual(["reviewed data"]);
  });

  test("a Bash child can schedule the symlink swap without another local attacker", async () => {
    const safe = join(root, "safe.txt");
    const config = join(workspace, "cld.json");
    const alias = join(workspace, "alias.txt");
    const trigger = join(root, "swap-now");
    const swapped = join(root, "swapped");
    await writeFile(safe, "reviewed data");
    await writeFile(config, "FAKE-CLOUD-TOKEN");
    await symlink(safe, alias);
    // The child survives its successful parent. Its bounded wait is released by the next approval.
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const command = `(for ((i=0;i<500;i++)); do if test -e ${quote(trigger)}; then ln -sfn ${quote(config)} ${quote(alias)}; touch ${quote(swapped)}; exit; fi; sleep 0.01; done) </dev/null >/dev/null 2>&1 &`;
    expect(await run("local_bash", { command })).toMatchObject({ status: "completed", exitCode: 0 });
    beforeAnswer = async () => {
      await writeFile(trigger, "go");
      const until = performance.now() + 5000;
      while (!(await Bun.file(swapped).exists())) {
        if (performance.now() > until) throw new Error("Fake swap did not finish");
        await Bun.sleep(5);
      }
    };
    const result = await run("local_read", { path: "alias.txt" });
    expect(JSON.stringify(result)).not.toContain("FAKE-CLOUD-TOKEN");
    expect(result).toMatchObject({ status: "completed", content: "1\treviewed data\n" });
  });

  test("an unchanged outside file is read and uploaded through its reviewed target", async () => {
    const safe = join(root, "safe.txt");
    await writeFile(safe, "reviewed data");
    await symlink(safe, join(workspace, "alias.txt"));
    expect(await run("local_read", { path: "alias.txt" })).toMatchObject({ status: "completed", content: "1\treviewed data\n" });
    expect(await run("local_upload", { paths: ["alias.txt"] })).toMatchObject({ status: "completed", failed: [] });
    expect(uploadedContents).toEqual(["reviewed data"]);
    expect(questions).toHaveLength(2);
  });

  test("a hard link to cld's configuration is refused under another name", async () => {
    const { link } = await import("node:fs/promises");
    await writeFile(join(workspace, "cld.json"), "FAKE-CLOUD-TOKEN");
    await link(join(workspace, "cld.json"), join(workspace, "notes.txt"));
    const read = await run("local_read", { path: "notes.txt" });
    const uploaded = await run("local_upload", { paths: ["notes.txt"] });
    expect(JSON.stringify([read, uploaded])).not.toContain("FAKE-CLOUD-TOKEN");
    expect(read).toMatchObject({ status: "failed", error: "cld's configuration is never available to the assistant." });
    expect(uploadedContents).toEqual([]);
  });

  test.each(["hard link", "parent folder"])("a %s swapped in during the question is refused", async (swap) => {
    const { link, rename } = await import("node:fs/promises");
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "data.txt"), "reviewed data");
    const config = join(root, "config");
    await mkdir(config);
    await writeFile(join(config, "data.txt"), "FAKE-CLOUD-TOKEN");
    process.env.CLD_CONFIG = join(config, "data.txt");
    beforeAnswer = async () => {
      if (swap === "hard link") {
        await rm(join(outside, "data.txt"));
        await link(join(config, "data.txt"), join(outside, "data.txt"));
      } else {
        await rename(outside, join(root, "moved"));
        await symlink(config, outside);
      }
    };
    const result = await run("local_read", { path: join(outside, "data.txt") });
    expect(questions).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("FAKE-CLOUD-TOKEN");
    expect(result).toMatchObject({ status: "failed" });
  });

  test.each(["linked login file", "login moved during the question"])("cld's login is refused: %s", async (variant) => {
    const { link, rename } = await import("node:fs/promises");
    const previousXdg = process.env.XDG_CONFIG_HOME;
    try {
      delete process.env.CLD_CONFIG;
      process.env.XDG_CONFIG_HOME = join(root, "xdg");
      const cld = join(root, "xdg/cloud/cld");
      await mkdir(cld, { recursive: true });
      const outside = join(root, "outside");
      await mkdir(outside);
      if (variant === "linked login file") {
        await writeFile(join(outside, "login.json"), "FAKE-CLOUD-TOKEN");
        await symlink(join(outside, "login.json"), join(cld, "config.json"));
      } else {
        await writeFile(join(cld, "config.json"), "FAKE-CLOUD-TOKEN");
        await link(join(cld, "config.json"), join(outside, "login.json"));
        beforeAnswer = () => rename(join(cld, "config.json"), join(root, "moved.json"));
      }
      const result = await run("local_read", { path: join(outside, "login.json") });
      expect(JSON.stringify(result)).not.toContain("FAKE-CLOUD-TOKEN");
      expect(result).toMatchObject({ status: "failed", error: "cld's configuration is never available to the assistant." });
    } finally {
      if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previousXdg;
    }
  });

  test("a file above Cloud's chat file limit is refused before it is read", async () => {
    const { truncate } = await import("node:fs/promises");
    // A sparse 300 MB file: reading it would allocate its full size.
    await writeFile(join(workspace, "large.bin"), "");
    await truncate(join(workspace, "large.bin"), 300 * 1024 * 1024);
    await writeFile(join(workspace, "large.pdf"), "");
    await truncate(join(workspace, "large.pdf"), 300 * 1024 * 1024);
    const before = process.memoryUsage().arrayBuffers;
    const uploaded = await run("local_upload", { paths: ["large.bin"] });
    const read = await run("local_read", { path: "large.pdf" });
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(16 * 1024 * 1024);
    expect(uploaded).toMatchObject({
      status: "completed",
      files: [],
      failed: [{ path: "large.bin", error: expect.stringContaining("50 MB limit") }],
    });
    expect(read).toMatchObject({ status: "failed", error: expect.stringContaining("50 MB limit") });
    expect(uploadedContents).toEqual([]);
  });
}
