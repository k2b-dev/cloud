import { afterEach, beforeEach, expect, jest, mock, setSystemTime, spyOn, test } from "bun:test";
import { setImmediate } from "node:timers";
import { sha256 } from "@k2b/filegate/utils";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import type { DirectoryResult } from "../src/contracts";
import type { ReplaceAnswer, ReplaceQuestion } from "../src/frontend/ReplaceDialog";
import { menuButton } from "./browser-with-uploads";

const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
const calls: string[] = [];
const targetBases = new Set<string>();
let openStatus = 200;
let commitCode = "";
const existingNames = new Set<string>();
const starts: { path: string; onConflict: string; idempotencyKey: string }[] = [];
let holdDirectories = false;
let restoreTimeout = () => {};
const existingFolders = new Set<string>();
const checked: string[][] = [];
let checkFails = false;
const questions: (ReplaceQuestion & { answer: (value: ReplaceAnswer | null) => void })[] = [];
mock.module("../src/frontend/ReplaceDialog", () => ({
  openReplaceDialog: (question: ReplaceQuestion) => new Promise<ReplaceAnswer | null>((answer) => questions.push({ ...question, answer })),
}));
mock.module("../src/api/client", () => ({
  apiClient: {
    bases: {
      ":baseId": {
        entry: { $get: () => new Promise(() => {}) },
        directories: {
          $post: async (input: { param: { baseId: string }; json: { path: string } }, options?: { init?: { signal?: AbortSignal } }) => {
            targetBases.add(input.param.baseId);
            calls.push(`mkdir ${input.json.path}`);
            if (holdDirectories)
              return new Promise<Response>((_, reject) => {
                const signal = options?.init?.signal;
                signal?.throwIfAborted();
                signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
              });
            if (existingNames.has(input.json.path)) return Response.json({ code: "path_conflict", message: "exists" }, { status: 409 });
            return Response.json({ base: initial.base, entry: { name: "", path: input.json.path, directory: true } });
          },
          // the check before a question: which of these files are there
          batch: {
            $post: async (input: { json: { paths: string[]; dryRun: boolean } }) => {
              expect(input.json.dryRun).toBe(true);
              checked.push(input.json.paths);
              if (checkFails) return Response.json({ message: "Storage is not available" }, { status: 503 });
              return Response.json({
                base: initial.base,
                results: input.json.paths.map((path) =>
                  existingNames.has(path)
                    ? { path, state: "failed", error: "path_conflict" }
                    : { path, state: existingFolders.has(path) ? "existing" : "planned" },
                ),
              });
            },
          },
        },
        uploads: {
          $post: async (input: {
            param: { baseId: string };
            json: { path: string; size: number; onConflict: string; idempotencyKey: string };
          }) => {
            targetBases.add(input.param.baseId);
            calls.push(`open ${input.json.path} ${input.json.size} ${input.json.onConflict}`);
            starts.push(input.json);
            if (openStatus === 429)
              return Response.json({ message: "Rate limit exceeded" }, { status: 429, headers: { "Retry-After": "5" } });
            if (existingNames.has(input.json.path) || existingFolders.has(input.json.path))
              return Response.json({ code: "path_conflict", message: "exists" }, { status: 409 });
            if (openStatus !== 200) return Response.json({ code: "path_conflict", message: "exists" }, { status: openStatus });
            return Response.json({
              id: "s1",
              path: input.json.path,
              size: input.json.size,
              chunkSize: 4,
              state: "open",
              url: "https://files.test/lease/s1",
              expires: "2099-01-01T00:00:00Z",
            });
          },
          ":id": {
            commit: {
              $post: async () => {
                calls.push("commit");
                if (commitCode)
                  return Response.json({ code: commitCode, message: "This file changed. Check it before replacing." }, { status: 409 });
                return Response.json({ base: initial.base, entry: { ...file, size: 6 } });
              },
            },
            abort: {
              $post: async () => {
                calls.push("abort");
                return Response.json({ aborted: true });
              },
            },
            lease: { $post: async () => Response.json({ url: "https://files.test/lease/s1-renewed", expires: "2099-01-01T00:00:00Z" }) },
          },
        },
      },
    },
  },
}));
const file = { name: "notes.txt", path: "Documents/notes.txt", directory: false, size: 6, modified: "2026-09-18T00:00:00Z" };
const initial: DirectoryResult = {
  base: {
    id: "home",
    name: "Home",
    area: "cloud",
    kind: "users",
    status: "existing",
    reason: null,
    indexEnabled: false,
    versioningEnabled: false,
  },
  path: "Documents",
  items: [],
  next: null,
};
let received = 0;
const originalFetch = globalThis.fetch;
const flush = async () => {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 5));
};
// Flush async work without advancing the retry clock.
const flushRetry = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
};
const until = async (condition: () => boolean) => {
  const deadline = performance.now() + 1000;
  while (!condition() && performance.now() < deadline) await flushRetry();
  expect(condition()).toBe(true);
};
const advance = async (ms: number) => {
  jest.advanceTimersByTime(ms);
  await flushRetry();
};
let cleanup = () => {};
type BrowserProps = Omit<Parameters<typeof import("../src/frontend/Browser").default>[0], "uploads">;
/** Browser as the workspace mounts it: with the workspace's upload queue and its panel in the toast rail. */
async function mountWithUploads(root: HTMLElement, props: BrowserProps) {
  const { default: Browser } = await import("../src/frontend/Browser");
  const { createFilesUploads } = await import("../src/frontend/files-uploads");
  const { UploadSurface } = await import("../src/frontend/UploadPanel");
  return render(() => {
    const uploads = createFilesUploads();
    return (
      <>
        <UploadSurface queue={uploads} />
        <Browser {...props} uploads={uploads} />
      </>
    );
  }, root);
}
beforeEach(() => setSystemTime(new Date("2026-10-15T00:00:00Z")));
afterEach(async () => {
  cleanup();
  cleanup = () => {};
  restoreTimeout();
  restoreTimeout = () => {};
  if (jest.isFakeTimers()) jest.clearAllTimers();
  jest.useRealTimers();
  setSystemTime();
  // Let work a test left running settle before its calls are cleared, so it cannot leak into the next test.
  await flush();
  if (storageDescriptor) Object.defineProperty(globalThis, "localStorage", storageDescriptor);
  else Reflect.deleteProperty(globalThis, "localStorage");
  calls.length = 0;
  targetBases.clear();
  received = 0;
  openStatus = 200;
  commitCode = "";
  starts.length = 0;
  existingNames.clear();
  existingFolders.clear();
  checked.length = 0;
  checkFails = false;
  questions.length = 0;
  holdDirectories = false;
  globalThis.fetch = originalFetch;
});

test("uploads stream to the session lease without Cloud credentials, then commit and refresh the folder", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    expect(url.startsWith("https://files.test/lease/s1")).toBeTrue();
    expect(init?.credentials).toBe("omit");
    const status = () => ({
      id: "s1",
      root: "cloud",
      size: 6,
      chunkSize: 4,
      expires: "2099-01-01T00:00:00Z",
      state: "open",
      uploadedSegments: 0,
      received,
    });
    if (new URL(url).searchParams.has("segments")) return Response.json({ items: [] });
    if (init?.method === "PUT") {
      calls.push(`put ${new URL(url).searchParams.get("segment")}`);
      received += (await new Response(init.body as BodyInit).arrayBuffer()).byteLength;
    } else calls.push("status");
    return Response.json(status());
  }) as typeof fetch;
  const dom = createDomTestHarness();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
  let created = "";
  const dispose = await mountWithUploads(dom.root, {
    directory: initial,
    bases: [initial.base],
    onNavigate: async () => {},
    onChanged: (path) => {
      created = path ?? "";
    },
  });
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  const input = dom.root.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["abcdef"], "notes.txt")] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
  expect(calls).toEqual(["open Documents/notes.txt 6 error", "status", "put 0", "put 1", "commit"]);
  expect(received).toBe(6);
  expect(created).toBe("Documents/notes.txt");
});

test("an existing name asks before replacing and skipping leaves the file untouched", async () => {
  globalThis.fetch = (async () =>
    Response.json({
      id: "s1",
      root: "cloud",
      size: 0,
      chunkSize: 4,
      expires: "2099-01-01T00:00:00Z",
      state: "open",
      uploadedSegments: 0,
      received: 0,
    })) as typeof fetch;
  openStatus = 409;
  const dom = createDomTestHarness();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
  let created = "";
  const dispose = await mountWithUploads(dom.root, {
    directory: initial,
    bases: [initial.base],
    onNavigate: async () => {},
    onChanged: (path) => {
      created = path ?? "";
    },
  });
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  const input = dom.root.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File([], "notes.txt")] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
  expect(questions).toHaveLength(1);
  expect(questions[0]).toMatchObject({ names: ["notes.txt"], total: 1, versioned: false });
  questions[0]!.answer("skip");
  await flush();
  expect(calls).toEqual(["open Documents/notes.txt 0 error"]);
  expect(created).toBe("");
  // Replacing reopens the session with overwrite.
  openStatus = 200;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
  expect(calls.at(-1)).toBe("commit");
});

// Hidden system files: one question per folder upload, asked before anything is created.
const emptySession = (async () =>
  Response.json({
    id: "s1",
    root: "cloud",
    size: 0,
    chunkSize: 4,
    expires: "2099-01-01T00:00:00Z",
    state: "open",
    uploadedSegments: 0,
    received: 0,
  })) as unknown as typeof fetch;
async function mountBrowser(
  directory: () => DirectoryResult = () => initial,
  callbacks: Partial<Pick<BrowserProps, "onChanged" | "onReread">> = {},
) {
  globalThis.fetch = emptySession;
  const dom = createDomTestHarness();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
  const dispose = await mountWithUploads(dom.root, {
    get directory() {
      return directory();
    },
    bases: [initial.base],
    onNavigate: async () => {},
    onChanged: () => {},
    ...callbacks,
  });
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  return dom;
}
const picked = (path: string) => {
  const value = new File([], path.split("/").at(-1)!);
  Object.defineProperty(value, "webkitRelativePath", { value: path });
  return value;
};
const pickFolder = (dom: ReturnType<typeof createDomTestHarness>, paths: string[]) => {
  const input = dom.root.querySelector<HTMLInputElement>("input[webkitdirectory]")!;
  Object.defineProperty(input, "files", { configurable: true, value: paths.map(picked) });
  input.dispatchEvent(new Event("change", { bubbles: true }));
};
const answer = (dom: ReturnType<typeof createDomTestHarness>, label: string) =>
  [...dom.document.querySelectorAll<HTMLButtonElement>("dialog button")].find((button) => button.textContent?.trim() === label)!.click();
const pickedFolder = [
  "Photos/beach.jpg",
  "Photos/.DS_Store",
  "Photos/.gitignore",
  "Photos/2026/Thumbs.db",
  "Photos/.Spotlight-V100/Store-V2/index",
];

test("a picked folder with system files asks once and skipping them never creates their folders", async () => {
  const dom = await mountBrowser();
  pickFolder(dom, pickedFolder);
  await flush();
  const dialog = dom.document.querySelector("dialog")!;
  expect(dialog.textContent).toContain("This upload contains 3 hidden system files (e.g. .DS_Store, Thumbs.db). Include them?");
  expect(dialog.textContent).toContain(".gitignore or .env, are not affected by this choice");
  expect(calls).toEqual([]);
  answer(dom, "Upload without system files");
  await flush();
  expect(dom.document.querySelector("dialog")).toBeNull();
  expect(calls.filter((call) => call.startsWith("mkdir"))).toEqual(["mkdir Documents/Photos", "mkdir Documents/Photos/2026"]);
  expect(calls.filter((call) => call.startsWith("open"))).toEqual([
    "open Documents/Photos/beach.jpg 0 error",
    "open Documents/Photos/.gitignore 0 error",
  ]);
});

test("navigating while the system-files question is open still uploads into the folder the upload started in", async () => {
  const [directory, setDirectory] = createSignal(initial);
  const dom = await mountBrowser(directory);
  pickFolder(dom, pickedFolder);
  await flush();
  // Browser history moves the same mounted browser to a group base behind the open dialog.
  setDirectory({ ...initial, base: { ...initial.base, id: "team", name: "Team", kind: "groups" }, path: "Shared" });
  await flush();
  answer(dom, "Upload without system files");
  await flush();
  expect([...targetBases]).toEqual(["home"]);
  expect(calls.filter((call) => call.startsWith("mkdir"))).toEqual(["mkdir Documents/Photos", "mkdir Documents/Photos/2026"]);
  expect(calls.filter((call) => call.startsWith("open"))).toEqual([
    "open Documents/Photos/beach.jpg 0 error",
    "open Documents/Photos/.gitignore 0 error",
  ]);
});

test("uploading everything keeps system files and cancelling uploads nothing", async () => {
  const dom = await mountBrowser();
  pickFolder(dom, pickedFolder);
  await flush();
  answer(dom, "Cancel");
  await flush();
  expect(calls).toEqual([]);
  pickFolder(dom, pickedFolder);
  await flush();
  answer(dom, "Upload all");
  await flush();
  expect(calls.filter((call) => call.startsWith("mkdir"))).toEqual([
    "mkdir Documents/Photos",
    "mkdir Documents/Photos/.Spotlight-V100",
    "mkdir Documents/Photos/.Spotlight-V100/Store-V2",
    "mkdir Documents/Photos/2026",
  ]);
  expect(calls.filter((call) => call.startsWith("open"))).toHaveLength(5);
});

test("uploads without system files, and files picked directly, start without a question", async () => {
  const dom = await mountBrowser();
  pickFolder(dom, ["Project/.gitignore", "Project/src/.env"]);
  await flush();
  expect(dom.document.querySelector("dialog")).toBeNull();
  expect(calls.filter((call) => call.startsWith("open"))).toEqual([
    "open Documents/Project/.gitignore 0 error",
    "open Documents/Project/src/.env 0 error",
  ]);
  calls.length = 0;
  const input = dom.root.querySelector<HTMLInputElement>('input[type="file"]:not([webkitdirectory])')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File([], ".DS_Store")] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
  expect(dom.document.querySelector("dialog")).toBeNull();
  expect(calls).toEqual(["open Documents/.DS_Store 0 error", "commit"]);
});

function fileEntry(name: string): FileSystemEntry {
  return {
    name,
    isDirectory: false,
    isFile: true,
    file: (resolve: (file: File) => void) => resolve(new File([], name)),
  } as FileSystemFileEntry;
}
function directoryEntry(name: string, children: FileSystemEntry[]): FileSystemEntry {
  return {
    name,
    isDirectory: true,
    isFile: false,
    createReader: () => {
      let done = false;
      return {
        readEntries: (resolve: (entries: FileSystemEntry[]) => void) => {
          resolve(done ? [] : children);
          done = true;
        },
      };
    },
  } as FileSystemDirectoryEntry;
}

test("files dropped on a folder row upload into that folder, and dropped anywhere else into the open one", async () => {
  const folder = { name: "Invoices", path: "Documents/Invoices", directory: true, size: 0, modified: "2026-09-18T00:00:00Z" };
  const dom = await mountBrowser(() => ({ ...initial, items: [folder] }));
  await flush();
  const drop = (target: Element, name: string) => {
    const dropped = new File(["report"], name, { type: "text/plain" });
    const event = new dom.window.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { items: [], files: [dropped], types: ["Files"] } });
    target.dispatchEvent(event);
  };
  const row = [...dom.root.querySelectorAll(".filesv2-list__row")].find((element) => element.textContent?.includes("Invoices"))!;
  drop(row, "march.txt");
  await flush();
  drop(dom.root.querySelector(".filesv2-browser__header")!, "notes-2.txt");
  await flush();
  expect(calls.filter((call) => call.startsWith("open"))).toEqual([
    "open Documents/Invoices/march.txt 6 error",
    "open Documents/notes-2.txt 6 error",
  ]);
});

test("a dropped folder skips Windows and macOS system entries, including everything under a system folder", async () => {
  const dom = await mountBrowser();
  const entries = [
    directoryEntry("Docs", [
      fileEntry("report.txt"),
      fileEntry("desktop.ini"),
      fileEntry("._report.txt"),
      directoryEntry("$RECYCLE.BIN", [directoryEntry("S-1-5-21", [fileEntry("$I1.txt")])]),
      directoryEntry("Empty", []),
    ]),
  ];
  const event = new dom.window.Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { items: entries.map((entry) => ({ webkitGetAsEntry: () => entry })), files: [], types: ["Files"] },
  });
  dom.root.querySelector(".filesv2-browser__surface")!.dispatchEvent(event);
  await flush();
  const dialog = dom.document.querySelector("dialog")!;
  expect(dialog.textContent).toContain("This upload contains 3 hidden system files (e.g. desktop.ini, ._report.txt). Include them?");
  answer(dom, "Upload without system files");
  await flush();
  expect(calls).toEqual(["mkdir Documents/Docs", "mkdir Documents/Docs/Empty", "open Documents/Docs/report.txt 0 error", "commit"]);
});

test("a loose dot-file WebKit refuses next to a dropped folder is named in the summary, not reported as an error", async () => {
  const dom = await mountBrowser();
  // WebKit hands out the loose .env as an entry but rejects reading it, as it does for every name starting with a dot.
  const refused = {
    name: ".env",
    isDirectory: false,
    isFile: true,
    file: (_: unknown, reject: (error: unknown) => void) => reject(new DOMException("Path does not exist", "NotFoundError")),
  } as unknown as FileSystemFileEntry;
  const entries = [directoryEntry("Docs", [fileEntry("report.txt")]), refused];
  const event = new dom.window.Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { items: entries.map((entry) => ({ webkitGetAsEntry: () => entry })), files: [], types: ["Files"] },
  });
  dom.root.querySelector(".filesv2-browser__surface")!.dispatchEvent(event);
  await flush();
  expect(calls).toEqual(["mkdir Documents/Docs", "open Documents/Docs/report.txt 0 error", "commit"]);
  // The reading notice is already leaving; its exit animation may still keep it in the DOM, so only staying toasts count.
  const toasts = [...dom.document.querySelectorAll("[data-k2b-toast]:not([data-custom]):not([data-closing])")];
  expect(toasts.map((toast) => toast.querySelector(".k2b-toast__description")?.textContent)).toEqual([
    "The browser left out 1 hidden file. Upload it on its own.",
  ]);
  expect(toasts.some((toast) => toast.querySelector('[role="alert"]'))).toBeFalse();
  expect(dom.document.querySelector(".filesv2-upload__title")?.textContent).toBe("Uploaded to “Documents”");
});

test("files picked while an upload runs join the same batch instead of being refused", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let session = "";
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    // Each file gets a fresh session on the file server.
    const opened = calls.filter((call) => call.startsWith("open")).at(-1)!;
    if (opened !== session) {
      session = opened;
      received = 0;
    }
    if (new URL(String(input)).searchParams.has("segments")) return Response.json({ items: [] });
    if (init?.method === "PUT") {
      await held;
      received += (await new Response(init.body as BodyInit).arrayBuffer()).byteLength;
    }
    return Response.json({ id: "s1", root: "cloud", size: 6, chunkSize: 4, expires: "2099-01-01T00:00:00Z", state: "open", received });
  }) as typeof fetch;
  const dom = createDomTestHarness();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
  const dispose = await mountWithUploads(dom.root, {
    directory: initial,
    bases: [initial.base],
    onNavigate: async () => {},
    onChanged: () => {},
  });
  cleanup = () => {
    dispose();
    dom.cleanup();
  };
  const input = dom.root.querySelector<HTMLInputElement>('input[type="file"]:not([webkitdirectory])')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["abcdef"], "first.txt")] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["ghijkl"], "second.txt")] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
  expect(dom.document.querySelectorAll(".filesv2-upload")).toHaveLength(1);
  expect(dom.document.querySelector(".filesv2-upload__count")?.textContent).toBe("0 of 2 files");
  expect(dom.document.querySelectorAll("[data-k2b-toast]:not([data-custom])")).toHaveLength(0);
  release();
  await flush();
  expect(calls.filter((call) => call.startsWith("open"))).toEqual([
    "open Documents/first.txt 6 error",
    "open Documents/second.txt 6 error",
  ]);
  expect(dom.document.querySelector(".filesv2-upload__count")?.textContent).toBe("2 of 2 files");
});

test("a new empty file is created at once instead of waiting behind a running upload", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(String(input)).searchParams.has("segments")) return Response.json({ items: [] });
    if (init?.method === "PUT") {
      await held;
      received += (await new Response(init.body as BodyInit).arrayBuffer()).byteLength;
    }
    // The empty file's session is the latest one; it has nothing to receive.
    const size = Number(
      calls
        .filter((call) => call.startsWith("open"))
        .at(-1)!
        .split(" ")[2],
    );
    return Response.json({
      id: "s1",
      root: "cloud",
      size,
      chunkSize: 4,
      expires: "2099-01-01T00:00:00Z",
      state: "open",
      received: size ? received : 0,
    });
  }) as typeof fetch;
  const dom = createDomTestHarness();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
  const dispose = await mountWithUploads(dom.root, {
    directory: initial,
    bases: [initial.base],
    onNavigate: async () => {},
    onChanged: () => {},
  });
  cleanup = () => {
    release();
    dispose();
    dom.cleanup();
  };
  const input = dom.root.querySelector<HTMLInputElement>('input[type="file"]:not([webkitdirectory])')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["abcdef"], "large.bin")] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await flush();
  menuButton(dom.root, "New").click();
  await flush();
  [...dom.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) => node.textContent?.includes("New file"))!.click();
  await flush();
  const dialog = dom.document.querySelector("dialog")!;
  const name = dialog.querySelector<HTMLInputElement>("input")!;
  name.value = "notes.md";
  name.dispatchEvent(new Event("input", { bubbles: true }));
  dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  expect(calls).toEqual(["open Documents/large.bin 6 error", "open Documents/notes.md 0 error", "commit"]);
  // The running batch is untouched: the new file is not a row behind it.
  expect(dom.document.querySelector(".filesv2-upload__count")?.textContent).toBe("0 of 1 file");
  expect([...dom.document.querySelectorAll(".k2b-toast__description")].map((node) => node.textContent)).toContain("notes.md created.");
});

test("a folder request with no response fails its group visibly and the next group continues", async () => {
  const dom = await mountBrowser();
  jest.useFakeTimers();
  const deadlines: number[] = [];
  const timeout = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    deadlines.push(ms);
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
    return controller.signal;
  });
  restoreTimeout = () => timeout.mockRestore();
  holdDirectories = true;
  pickFolder(dom, ["Photos/first.txt", "Photos/second.txt"]);
  for (const [attempt, delay] of [2_000, 5_000, 15_000, 30_000, 60_000].entries()) {
    await until(() => deadlines.length === attempt + 1);
    expect(dom.document.querySelectorAll('.filesv2-upload-row[data-status="failed"]')).toHaveLength(0);
    await advance(60_000);
    await until(() => dom.document.querySelector(".filesv2-upload-row__reason")?.textContent === "No response, trying again soon");
    await advance(delay);
  }
  await until(() => deadlines.length === 6);
  await advance(60_000);
  await until(() => dom.document.querySelector(".filesv2-upload")?.getAttribute("data-phase") === "errors");
  expect(deadlines).toEqual(Array(6).fill(60_000));
  expect(calls).toEqual(Array(6).fill("mkdir Documents/Photos"));
  const rows = [...dom.document.querySelectorAll('.filesv2-upload-row[data-status="failed"]')];
  expect(rows).toHaveLength(2);
  expect(rows.map((row) => row.querySelector(".filesv2-upload-row__reason")?.textContent)).toEqual([
    "No response from the server",
    "No response from the server",
  ]);
  expect(dom.document.querySelector(".filesv2-upload")?.getAttribute("data-phase")).toBe("errors");
  const input = dom.root.querySelector<HTMLInputElement>('input[type="file"]:not([webkitdirectory])')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File([], "next.txt")] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await until(() => dom.document.querySelectorAll('.filesv2-upload-row[data-status="success"]').length === 1);
  expect(calls).toEqual([...Array(6).fill("mkdir Documents/Photos"), "open Documents/next.txt 0 error", "commit"]);
  expect(dom.document.querySelectorAll('.filesv2-upload-row[data-status="success"]')).toHaveLength(1);
});

const uploadKeys = () =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((key) => key.startsWith("filesv2:upload:"));
const pickFiles = (dom: ReturnType<typeof createDomTestHarness>, files: File[]) => {
  const input = dom.root.querySelector<HTMLInputElement>('input[type="file"]:not([webkitdirectory])')!;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  input.dispatchEvent(new Event("change", { bubbles: true }));
};
const retryFailed = (dom: ReturnType<typeof createDomTestHarness>) => {
  dom.document.querySelector<HTMLButtonElement>('button[aria-label^="Try again:"]')!.click();
};

test("Only new files leaves no resume keys for the five existing names", async () => {
  const dom = await mountBrowser();
  const files = Array.from({ length: 5 }, (_, i) => new File([], `file-${i}.txt`, { lastModified: 123 }));
  pickFiles(dom, files);
  await flush();
  expect(calls.filter((call) => call === "commit")).toHaveLength(5);
  for (const file of files) existingNames.add(`Documents/${file.name}`);
  pickFiles(dom, [...files, new File([], "new.txt", { lastModified: 123 })]);
  await flush();
  // the question knows all five before the first one is replaced or skipped
  expect(questions).toHaveLength(1);
  expect(questions[0]).toMatchObject({ names: files.map((file) => file.name), total: 6 });
  questions[0]!.answer("skip");
  await flush();
  // The panel renders only its visible rows, so the requests show what happened: one question, five skips, one new file.
  expect(calls.slice(10)).toEqual([
    ...files.map((file) => `open Documents/${file.name} 0 error`),
    "open Documents/new.txt 0 error",
    "commit",
  ]);
  expect(uploadKeys()).toEqual([]);
});

test("a commit write conflict asks exactly once and replacement uses a fresh overwrite key", async () => {
  const dom = await mountBrowser();
  commitCode = "write_conflict";
  pickFiles(dom, [new File([], "notes.txt", { lastModified: 123 })]);
  await flush();
  expect(calls).toContain("abort");
  expect(questions[0]).toMatchObject({ names: ["notes.txt"], total: 1 });
  questions[0]!.answer("overwrite");
  await flush();
  expect(starts.map((start) => start.onConflict)).toEqual(["error", "overwrite"]);
  expect(starts[1]!.idempotencyKey).not.toBe(starts[0]!.idempotencyKey);
  expect(questions).toHaveLength(1);
  expect(dom.document.querySelector('.filesv2-upload-row[data-status="failed"] .filesv2-upload-row__reason')?.textContent).toBe(
    "This file changed. Check it before replacing.",
  );
  expect(uploadKeys()).toEqual([]);
});

test("the question counts what the storage holds, not the part of the folder the page has loaded", async () => {
  // the page lists one of the three; another came since, and the listed one of another case is a different file
  const listed = (name: string) => ({ ...file, name, path: `Documents/${name}` });
  const dom = await mountBrowser(() => ({ ...initial, items: [listed("a.txt"), listed("C.txt")] }));
  for (const name of ["a.txt", "b.txt", "C.txt"]) existingNames.add(`Documents/${name}`);
  const files = ["a.txt", "b.txt", "c.txt"].map((name) => new File([], name));
  pickFiles(dom, files);
  await flush();
  expect(checked).toEqual([["Documents/a.txt", "Documents/b.txt", "Documents/c.txt"]]);
  expect(questions).toHaveLength(1);
  expect(questions[0]).toMatchObject({ names: ["a.txt", "b.txt"], total: 3 });
  questions[0]!.answer(null);
  await flush();
  expect(calls).toEqual([]);
  // without an answer from the storage the question still comes, about what the page lists
  checkFails = true;
  pickFiles(dom, files);
  await flush();
  expect(questions[1]).toMatchObject({ names: ["a.txt"], total: 3 });
  questions[1]!.answer("overwrite");
  await flush();
  expect(calls[0]).toBe("open Documents/a.txt 0 overwrite");
  expect(calls).not.toContain("open Documents/b.txt 0 overwrite");
});

test.each([false, true])("the question leaves out a name a folder has, and the upload says why (check fails: %s)", async (fails) => {
  const dom = await mountBrowser(() => ({
    ...initial,
    items: [
      { ...file, name: "Plan", path: "Documents/Plan", directory: true },
      { ...file, name: "b.txt", path: "Documents/b.txt" },
    ],
  }));
  existingFolders.add("Documents/Plan");
  existingNames.add("Documents/b.txt");
  checkFails = fails;
  pickFiles(
    dom,
    ["Plan", "b.txt", "n.txt"].map((name) => new File([], name)),
  );
  await flush();
  expect(questions).toHaveLength(1);
  expect(questions[0]).toMatchObject({ names: ["b.txt"], total: 2 });
  checkFails = false;
  questions[0]!.answer("skip");
  await flush();
  const failed = dom.document.querySelector('.filesv2-upload-row[data-status="failed"]')!;
  expect(failed.textContent).toContain("Plan");
  expect(failed.querySelector(".filesv2-upload-row__reason")?.textContent).toBe(
    "Not possible because a folder has this name. Rename the folder here and try again, or rename the file on your device and choose it again",
  );
  expect(calls).toContain("commit");
});

const toastText = (dom: ReturnType<typeof createDomTestHarness>) =>
  [...dom.document.querySelectorAll(".k2b-toast__description")].map((node) => node.textContent);

test("an empty folder whose name a file has is not left out without a word", async () => {
  const dom = await mountBrowser();
  existingNames.add("Documents/Notes");
  const event = new dom.window.Event("drop", { bubbles: true, cancelable: true });
  const entries = [directoryEntry("Notes", [directoryEntry("2026", [])]), directoryEntry("Other", [])];
  Object.defineProperty(event, "dataTransfer", {
    value: { items: entries.map((entry) => ({ webkitGetAsEntry: () => entry })), files: [], types: ["Files"] },
  });
  dom.root.querySelector(".filesv2-browser__surface")!.dispatchEvent(event);
  await flush();
  expect(calls).toEqual(["mkdir Documents/Notes", "mkdir Documents/Other"]);
  expect(toastText(dom)).toContain("“Notes” is a file here. Rename the file or the folder, then add the folder again.");
});

test("a new file with the name of a folder says so and offers no replacing", async () => {
  const dom = await mountBrowser();
  existingFolders.add("Documents/Plan");
  menuButton(dom.root, "New").click();
  await flush();
  [...dom.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((node) => node.textContent?.includes("New file"))!.click();
  await flush();
  const dialog = dom.document.querySelector("dialog")!;
  const name = dialog.querySelector<HTMLInputElement>("input")!;
  name.value = "Plan";
  name.dispatchEvent(new Event("input", { bubbles: true }));
  dialog.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
  expect(questions).toEqual([]);
  expect(toastText(dom)).toContain("New file is not possible because a folder has this name. Choose another name.");
});

test("a listed name that has left the storage since asks nothing", async () => {
  const dom = await mountBrowser(() => ({ ...initial, items: [file] }));
  pickFiles(dom, [new File([], "notes.txt")]);
  await flush();
  expect(questions).toEqual([]);
  expect(calls).toEqual(["open Documents/notes.txt 0 error", "commit"]);
});

test("receipt_unknown fails visibly and Try again reconciles the same upload key", async () => {
  const dom = await mountBrowser();
  commitCode = "receipt_unknown";
  pickFiles(dom, [new File([], "notes.txt", { lastModified: 123 })]);
  await flush();
  expect(dom.document.querySelectorAll('.filesv2-upload-row[data-status="failed"]')).toHaveLength(1);
  expect(calls).not.toContain("abort");
  // A missing receipt does not prove publication failed; a fresh key could duplicate or overwrite it.
  const unresolved = uploadKeys();
  expect(unresolved).toHaveLength(1);
  retryFailed(dom);
  await flush();
  expect(starts).toHaveLength(2);
  expect(starts[1]!.idempotencyKey).toBe(starts[0]!.idempotencyKey);
  expect(uploadKeys()).toEqual(unresolved);
  expect(dom.document.querySelectorAll('.filesv2-upload-row[data-status="failed"]')).toHaveLength(1);
  commitCode = "";
  retryFailed(dom);
  await flush();
  expect(starts).toHaveLength(3);
  expect(starts[2]!.idempotencyKey).toBe(starts[0]!.idempotencyKey);
  expect(uploadKeys()).toEqual([]);
  expect(dom.document.querySelectorAll('.filesv2-upload-row[data-status="success"]')).toHaveLength(1);
});

test("Filegate capacity preserves progress and Try again reuses the upload key", async () => {
  const dom = await mountBrowser();
  jest.useFakeTimers();
  let busy = true;
  const accepted = new Map<number, string>();
  const puts: number[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.searchParams.has("segments")) return Response.json({ items: [...accepted].map(([index, hash]) => ({ index, hash })) });
      if (init?.method === "PUT") {
        const index = Number(url.searchParams.get("segment"));
        puts.push(index);
        if (busy && index === 1)
          return Response.json({ error: "upload_capacity", message: "capacity" }, { status: 503, headers: { "Retry-After": "5" } });
        const bytes = await new Response(init.body).arrayBuffer();
        accepted.set(index, await sha256(bytes));
        received += bytes.byteLength;
      }
      return Response.json({ id: "s1", root: "cloud", size: 6, chunkSize: 4, state: "open", received });
    },
    { preconnect: originalFetch.preconnect },
  );
  pickFiles(dom, [new File(["abcdef"], "notes.txt", { lastModified: 123 })]);
  await until(() => dom.document.querySelector(".filesv2-upload-row__reason")?.textContent === "File server busy, trying again soon");
  expect(calls).not.toContain("abort");
  const keys = uploadKeys();
  expect(keys).toHaveLength(1);
  expect(received).toBe(4);
  await advance(16);
  const progress = () => dom.document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow");
  expect(progress()).toBe("66");
  // Retry-After is a lower bound on the normal backoff; all five tries keep the acknowledged first segment.
  for (const [attempt, delay] of [5_000, 5_000, 15_000, 30_000, 60_000].entries()) {
    await advance(delay - (attempt === 0 ? 17 : 1));
    expect(starts).toHaveLength(attempt + 1);
    expect(progress()).toBe("66");
    await advance(1);
    await until(() => puts.length === attempt + 3);
    await until(
      () =>
        dom.document.querySelector(".filesv2-upload-row__reason")?.textContent ===
        (attempt === 4 ? "The file server is busy" : "File server busy, trying again soon"),
    );
    expect(uploadKeys()).toEqual(keys);
    expect(starts.every((start) => start.idempotencyKey === starts[0]!.idempotencyKey)).toBe(true);
    expect(received).toBe(4);
  }
  expect(dom.document.querySelectorAll('.filesv2-upload-row[data-status="failed"]')).toHaveLength(1);
  expect(calls).not.toContain("abort");
  busy = false;
  retryFailed(dom);
  await until(() => dom.document.querySelectorAll('.filesv2-upload-row[data-status="success"]').length === 1);
  expect(starts).toHaveLength(7);
  expect(puts).toEqual([0, 1, 1, 1, 1, 1, 1, 1]);
  expect(starts[6]!.idempotencyKey).toBe(starts[0]!.idempotencyKey);
  expect(uploadKeys()).toEqual([]);
  expect(received).toBe(6);
  expect(dom.document.querySelectorAll('.filesv2-upload-row[data-status="success"]')).toHaveLength(1);
});

test("a platform rate limit names the cause and keeps the upload key", async () => {
  const dom = await mountBrowser();
  jest.useFakeTimers();
  openStatus = 429;
  pickFiles(dom, [new File([], "notes.txt", { lastModified: 123 })]);
  await until(() => dom.document.querySelector(".filesv2-upload-row__reason")?.textContent === "Short pause after many uploads");
  const keys = uploadKeys();
  expect(keys).toHaveLength(1);
  await advance(4_999);
  expect(starts).toHaveLength(1);
  expect(uploadKeys()).toEqual(keys);
  openStatus = 200;
  await advance(1);
  await until(() => dom.document.querySelectorAll('.filesv2-upload-row[data-status="success"]').length === 1);
  expect(starts).toHaveLength(2);
  expect(starts[1]!.idempotencyKey).toBe(starts[0]!.idempotencyKey);
  expect(uploadKeys()).toEqual([]);
  expect(calls).not.toContain("abort");
});

test("a platform rate limit fails visibly after ten waits and keeps the upload key for Try again", async () => {
  const dom = await mountBrowser();
  jest.useFakeTimers();
  openStatus = 429;
  pickFiles(dom, [new File([], "notes.txt", { lastModified: 123 })]);
  await until(() => dom.document.querySelector(".filesv2-upload-row__reason")?.textContent === "Short pause after many uploads");
  const keys = uploadKeys();
  expect(keys).toHaveLength(1);
  for (let attempt = 1; attempt <= 10; attempt++) {
    await advance(4_999);
    expect(starts).toHaveLength(attempt);
    expect(dom.document.querySelector(".filesv2-upload-row__reason")?.textContent).toBe("Short pause after many uploads");
    expect(uploadKeys()).toEqual(keys);
    await advance(1);
    await until(() => starts.length === attempt + 1);
    await until(
      () =>
        dom.document.querySelector(".filesv2-upload-row__reason")?.textContent ===
        (attempt === 10 ? "Too many uploads in a short time" : "Short pause after many uploads"),
    );
  }
  expect(dom.document.querySelectorAll('.filesv2-upload-row[data-status="failed"]')).toHaveLength(1);
  expect(uploadKeys()).toEqual(keys);
  expect(starts.every((start) => start.idempotencyKey === starts[0]!.idempotencyKey)).toBe(true);
  openStatus = 200;
  retryFailed(dom);
  await until(() => dom.document.querySelectorAll('.filesv2-upload-row[data-status="success"]').length === 1);
  expect(starts).toHaveLength(12);
  expect(starts[11]!.idempotencyKey).toBe(starts[0]!.idempotencyKey);
  expect(uploadKeys()).toEqual([]);
  expect(calls).not.toContain("abort");
});

test("files stored in the open folder appear while a later file still uploads", async () => {
  const changes: unknown[] = [];
  const dom = await mountBrowser(undefined, {
    onChanged: (path) => void changes.push(["moved to", path]),
    onReread: () => void changes.push("read again in place"),
  });
  // The large file never finishes; only the empty ones before it are stored.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    calls.includes("open Documents/large.bin 6 error")
      ? new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
        })
      : emptySession(input, init)) as typeof fetch;
  jest.useFakeTimers();
  pickFiles(dom, [new File([], "a.txt"), new File([], "b.txt"), new File(["abcdef"], "large.bin")]);
  await until(() => calls.filter((call) => call === "commit").length === 2);
  await until(() => calls.includes("open Documents/large.bin 6 error"));
  await advance(1_999);
  expect(changes).toEqual([]);
  await advance(1);
  // One read for both files, in place: what is chosen or open beside the list stays.
  expect(changes).toEqual(["read again in place"]);
  expect(dom.document.querySelector(".filesv2-upload")?.getAttribute("data-phase")).toBe("running");
  await advance(10_000);
  expect(changes).toEqual(["read again in place"]);
});
