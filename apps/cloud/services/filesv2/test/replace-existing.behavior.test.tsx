import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { createRoot } from "solid-js";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import { FolderBatchInputSchema } from "../src/contracts";
import type { FilesUploadGroup, FilesUploads } from "../src/frontend/files-uploads";
import type { ReplaceAnswer, ReplaceQuestion } from "../src/frontend/ReplaceDialog";
import type { UploadAnnouncement } from "../src/frontend/upload-batch";

/*
 * Which files a question about existing names counts and which it lets the upload replace, against a small storage that
 * answers as the service does: names are exact, a taken name refuses a new file, and only `overwrite` replaces one.
 */
const storage = new Map<string, "file" | "folder">();
/** What the storage was asked to do, one line per file that got there. */
const done: string[] = [];
const made: string[] = [];
const inFile = (path: string) => storage.get(path.split("/").slice(0, -1).join("/")) === "file";
const notDirectory = () => Response.json({ code: "not_directory", message: "The selected path is not a directory." }, { status: 400 });
let checks = 0;
let refuseCheck = false;
/** Names the check refuses, and with them every other path of the same check. */
let refused = "";
const toasts: string[] = [];
const questions: (ReplaceQuestion & { answer: (value: ReplaceAnswer | null) => void })[] = [];
mock.module("../src/frontend/ReplaceDialog", () => ({
  openReplaceDialog: (question: ReplaceQuestion) => new Promise<ReplaceAnswer | null>((answer) => questions.push({ ...question, answer })),
}));
mock.module("../src/api/client", () => ({
  apiClient: {
    bases: {
      ":baseId": {
        directories: {
          $post: async ({ json }: { json: { path: string } }) => {
            if (inFile(json.path)) return notDirectory();
            if (storage.has(json.path)) return Response.json({ code: "path_conflict", message: "exists" }, { status: 409 });
            made.push(json.path);
            storage.set(json.path, "folder");
            return Response.json({});
          },
          batch: {
            $post: async ({ json }: { json: unknown }) => {
              const input = FolderBatchInputSchema.parse(json);
              expect(input.dryRun).toBe(true);
              checks++;
              if (refuseCheck || (refused && input.paths.includes(refused)))
                return Response.json({ code: "invalid_path", message: "The path is invalid." }, { status: 400 });
              return Response.json({
                results: input.paths.map((path) => {
                  const there = storage.get(path);
                  if (there === "file") return { path, state: "failed", error: "path_conflict" };
                  return { path, state: there ? "existing" : "planned" };
                }),
              });
            },
          },
        },
        uploads: {
          $post: async ({ json }: { json: { path: string; size: number; onConflict: "error" | "overwrite" } }) => {
            if (inFile(json.path)) return notDirectory();
            const there = storage.get(json.path);
            if (there && json.onConflict === "error") return Response.json({ code: "path_conflict", message: "exists" }, { status: 409 });
            if (there === "folder") return Response.json({ code: "not_file", message: "not a file" }, { status: 409 });
            return Response.json({
              id: json.path,
              path: json.path,
              size: 0,
              chunkSize: 4,
              state: "open",
              url: "https://files.test/lease",
              expires: "2099-01-01T00:00:00Z",
            });
          },
          ":id": {
            commit: {
              $post: async ({ param }: { param: { id: string } }) => {
                done.push(`${storage.has(param.id) ? "replaced" : "new"} ${param.id}`);
                storage.set(param.id, "file");
                return Response.json({ entry: { path: param.id, name: param.id, directory: false, size: 0 } });
              },
            },
            abort: { $post: async () => Response.json({}) },
          },
        },
      },
    },
  },
}));
const dom = createDomTestHarness();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: dom.window.localStorage });
const { toast } = await import("@k2b/ui");
const { createFilesUploads } = await import("../src/frontend/files-uploads");
const nativeFetch = globalThis.fetch;
let queue: FilesUploads;
/** The end of each upload, as the spoken status counts it. */
const ends: UploadAnnouncement[] = [];
spyOn(toast, "error").mockImplementation((message, options) => {
  toasts.push(`${options?.title}: ${message}`);
  return { dismiss: () => {} } as ReturnType<typeof toast.error>;
});
let dispose = () => {};

beforeEach(() => {
  globalThis.fetch = Object.assign(
    async () => Response.json({ id: "s", root: "cloud", size: 0, chunkSize: 4, state: "open", received: 0, uploadedSegments: 0 }),
    { preconnect: nativeFetch.preconnect },
  );
  createRoot((end) => {
    dispose = end;
    queue = createFilesUploads();
    queue.listen((said) => said.kind === "finished" && ends.push(said));
  });
});
afterEach(() => {
  dispose();
  globalThis.fetch = nativeFetch;
  storage.clear();
  done.length = 0;
  made.length = 0;
  toasts.length = 0;
  ends.length = 0;
  refused = "";
  questions.length = 0;
  checks = 0;
  refuseCheck = false;
});
afterAll(() => dom.cleanup());

const until = async (condition: () => boolean) => {
  const deadline = performance.now() + 2000;
  while (!condition() && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 2));
  expect(condition()).toBe(true);
};
/** One drop into the folder "Team". */
const drop = (files: string[], value: Partial<FilesUploadGroup> = {}) => {
  const folders = [
    ...new Set(
      files.flatMap((file) =>
        file
          .split("/")
          .slice(0, -1)
          .map((_, index, all) => all.slice(0, index + 1).join("/")),
      ),
    ),
  ];
  queue.add(
    {
      baseId: "home",
      root: "Team",
      folders,
      notFolders: new Set(),
      files,
      versioned: true,
      existing: "ask",
      replace: new Set(),
      stored: new Set(),
      ...value,
    },
    { key: "Team", label: "Team" },
    files.map((path) => ({ path, file: new File([], path.split("/").at(-1)!) })),
  );
};
const asked = async (count: number) => {
  await until(() => questions.length === count);
  const { names, total, versioned } = questions[count - 1]!;
  return { names, total, versioned };
};
const answer = (value: ReplaceAnswer | null) => questions.at(-1)!.answer(value);
const settledAs = async (status: string) => {
  await until(() => queue.batch.phase === status);
  return queue.batch.rows.map((row) => row.status);
};

test("files of a dropped folder are counted in their subfolders, and only the new ones arrive", async () => {
  for (const path of ["Team/Photos/a.jpg", "Team/Photos/2026/b.jpg"]) storage.set(path, "file");
  drop(["Photos/a.jpg", "Photos/2026/b.jpg", "Photos/2026/c.jpg"]);
  expect(await asked(1)).toEqual({ names: ["a.jpg", "b.jpg"], total: 3, versioned: true });
  answer("skip");
  expect(await settledAs("done")).toEqual(["skipped", "skipped", "success"]);
  expect(done).toEqual(["new Team/Photos/2026/c.jpg"]);
  expect(questions).toHaveLength(1);
});

test("a file this upload has put there itself is not in its way", async () => {
  storage.set("Team/b.txt", "file");
  drop(["a.txt", "b.txt"]);
  expect(await asked(1)).toEqual({ names: ["b.txt"], total: 2, versioned: true });
  answer("overwrite");
  await settledAs("done");
  expect(done).toEqual(["new Team/a.txt", "replaced Team/b.txt"]);
});

test("the same name in another case is another file and asks nothing", async () => {
  storage.set("Team/Plan.pdf", "file");
  drop(["plan.pdf"]);
  await settledAs("done");
  expect(done).toEqual(["new Team/plan.pdf"]);
  expect(questions).toEqual([]);
  expect(checks).toBe(0);
});

const FOLDER_THERE =
  "Not possible because a folder has this name. Rename the folder here and try again, or rename the file on your device and choose it again";
const fileThere = (name: string) =>
  `Not possible because “${name}” is a file here, not a folder. Rename the file here and try again, or rename the folder on your device and choose it again`;
const reasons = () => queue.batch.rows.map((row) => row.reason);

test.each([
  ["skip", ["failed", "skipped", "success"], ["new Team/c.txt"], 1],
  ["overwrite", ["failed", "success", "success"], ["replaced Team/b.txt", "new Team/c.txt"], 0],
] as const)(
  "a file whose name a folder has counts neither as new nor as there, and says why it stays out (%s)",
  async (value, rows, stored, skipped) => {
    storage.set("Team/Plan", "folder");
    storage.set("Team/b.txt", "file");
    drop(["Plan", "b.txt", "c.txt"]);
    expect(await asked(1)).toEqual({ names: ["b.txt"], total: 2, versioned: true });
    answer(value);
    expect(await settledAs("errors")).toEqual([...rows]);
    expect(reasons()).toEqual([FOLDER_THERE, null, null]);
    expect(done).toEqual([...stored]);
    expect(ends.at(-1)).toMatchObject({ failed: 1, skipped });
    expect(storage.get("Team/Plan")).toBe("folder");
  },
);

test("behind the answer Only the new ones, a folder's name is still not possible and not skipped", async () => {
  storage.set("Team/a.txt", "file");
  storage.set("Team/Plan", "folder");
  drop(["a.txt", "Plan", "c.txt"]);
  expect(await asked(1)).toEqual({ names: ["a.txt"], total: 2, versioned: true });
  answer("skip");
  expect(await settledAs("errors")).toEqual(["skipped", "failed", "success"]);
  expect(reasons()).toEqual([null, FOLDER_THERE, null]);
});

/** Gives what lies in the storage another name, as a person does in Files. */
const renameThere = (from: string, to: string) => {
  storage.set(to, storage.get(from)!);
  storage.delete(from);
};

// Both ways out that the reasons name have to work: a new name in Files with Try again, a new local name chosen again.
test.each([
  ["a file where a folder has its name", "folder", "Plan", "Plan 2", FOLDER_THERE],
  ["a folder where a file has its name", "file", "Plan/a.txt", "Plan 2/a.txt", fileThere("Plan")],
] as const)("without a question the reason is the same, and what it says helps: %s", async (_, there, path, renamed, reason) => {
  storage.set("Team/Plan", there);
  drop([path]);
  expect(await settledAs("errors")).toEqual(["failed"]);
  expect(reasons()).toEqual([reason]);
  // Try again keeps the name the file was chosen with, so it alone changes nothing
  queue.retry();
  expect(await settledAs("errors")).toEqual(["failed"]);
  expect(reasons()).toEqual([reason]);
  drop([renamed]);
  await until(() => done.length === 1);
  expect(done).toEqual([`new Team/${renamed}`]);
  await settledAs("errors");
  renameThere("Team/Plan", "Team/Plan old");
  queue.retry();
  await settledAs("done");
  expect(done).toEqual([`new Team/${renamed}`, `new Team/${path}`]);
  expect(questions).toEqual([]);
});

test.each(["skip", "overwrite"] as const)(
  "a folder that takes a name after the question is answered is not possible either (%s)",
  async (value) => {
    storage.set("Team/a.txt", "file");
    drop(["a.txt", "b.txt", "c.txt"]);
    await asked(1);
    storage.set("Team/a.txt", "folder");
    storage.set("Team/c.txt", "folder");
    answer(value);
    expect(await settledAs("errors")).toEqual(["failed", "success", "failed"]);
    expect(reasons()).toEqual([FOLDER_THERE, null, FOLDER_THERE]);
    expect(questions).toHaveLength(1);
  },
);

test("one path the check refuses does not hide that a folder has the name of another", async () => {
  storage.set("Team/Plan", "folder");
  refused = "Team/refused.txt";
  drop(["Plan", "refused.txt"]);
  expect(await settledAs("errors")).toEqual(["failed", "success"]);
  expect(reasons()).toEqual([FOLDER_THERE, null]);
  expect(questions).toEqual([]);
});

test.each(["skip", "overwrite"] as const)("a folder whose name a file has takes no file, and the others arrive (%s)", async (value) => {
  storage.set("Team/Photos", "file");
  storage.set("Team/b.txt", "file");
  drop(["b.txt", "Photos/a.jpg", "Photos/2026/b.jpg", "Other/c.txt"]);
  expect(await asked(1)).toEqual({ names: ["b.txt"], total: 2, versioned: true });
  answer(value);
  expect(await settledAs("errors")).toEqual([value === "skip" ? "skipped" : "success", "failed", "failed", "success"]);
  expect(reasons()).toEqual([null, fileThere("Photos"), fileThere("Photos"), null]);
  expect(made).toEqual(["Team/Other"]);
  expect(storage.get("Team/Photos")).toBe("file");
  expect(toasts).toEqual([]);
});

test("a folder inside a folder whose name a file has blocks only its own files; Try again looks once more", async () => {
  storage.set("Team/Photos", "folder");
  storage.set("Team/Photos/2026", "file");
  drop(["Photos/a.jpg", "Photos/2026/b.jpg", "Photos/2026/May/c.jpg"]);
  expect(await settledAs("errors")).toEqual(["success", "failed", "failed"]);
  expect(reasons()).toEqual([null, fileThere("2026"), fileThere("2026")]);
  queue.retry();
  expect(await settledAs("errors")).toEqual(["success", "failed", "failed"]);
  storage.delete("Team/Photos/2026");
  queue.retry();
  expect(await settledAs("done")).toEqual(["success", "success", "success"]);
  expect(done).toEqual(["new Team/Photos/a.jpg", "new Team/Photos/2026/b.jpg", "new Team/Photos/2026/May/c.jpg"]);
  expect(questions).toEqual([]);
});

test("an empty folder whose name a file has has no row, so a message says it", async () => {
  storage.set("Team/Empty", "file");
  drop(["a.txt"], { folders: ["Empty"] });
  expect(await settledAs("done")).toEqual(["success"]);
  expect(toasts).toEqual(["Folder not created: “Empty” is a file here. Rename the file or the folder, then add the folder again."]);
});

test("the same files dropped twice: the second drop asks about what the first one brought", async () => {
  drop(["a.txt", "b.txt"]);
  drop(["a.txt", "b.txt", "c.txt"]);
  expect(await asked(1)).toEqual({ names: ["a.txt", "b.txt"], total: 3, versioned: true });
  expect(done).toEqual(["new Team/a.txt", "new Team/b.txt"]);
  answer("skip");
  await settledAs("done");
  expect(done.slice(2)).toEqual(["new Team/c.txt"]);
});

test("All replaces what the question counted; a file that came meanwhile is asked about on its own", async () => {
  storage.set("Team/a.txt", "file");
  drop(["a.txt", "b.txt", "c.txt"]);
  expect(await asked(1)).toEqual({ names: ["a.txt"], total: 3, versioned: true });
  storage.set("Team/c.txt", "file");
  answer("overwrite");
  expect(await asked(2)).toEqual({ names: ["c.txt"], total: 2, versioned: true });
  expect(done).toEqual(["replaced Team/a.txt", "new Team/b.txt"]);
  answer("skip");
  expect(await settledAs("done")).toEqual(["success", "success", "skipped"]);
  expect(done).toEqual(["replaced Team/a.txt", "new Team/b.txt"]);
});

test("Only the new ones replaces nothing, also not a file that came while the question stood", async () => {
  storage.set("Team/a.txt", "file");
  drop(["a.txt", "b.txt", "c.txt"]);
  await asked(1);
  storage.set("Team/c.txt", "file");
  answer("skip");
  expect(await settledAs("done")).toEqual(["skipped", "success", "skipped"]);
  expect(done).toEqual(["new Team/b.txt"]);
  expect(questions).toHaveLength(1);
});

test("a closed question stops the upload and replaces nothing", async () => {
  storage.set("Team/a.txt", "file");
  drop(["a.txt", "b.txt"]);
  await asked(1);
  answer(null);
  expect(await settledAs("cancelled")).toEqual(["cancelled", "cancelled"]);
  expect(done).toEqual([]);
});

test("more files than one check takes are counted in several checks", async () => {
  const files = Array.from({ length: 230 }, (_, index) => `file-${index}.txt`);
  for (const file of files.slice(0, 215)) storage.set(`Team/${file}`, "file");
  drop(files);
  const question = await asked(1);
  expect([question.names.length, question.total, checks]).toEqual([215, 230, 3]);
  answer("skip");
  await settledAs("done");
  expect(done).toHaveLength(15);
});

test("where the storage refuses the check, each file is asked about alone and one answer holds for one file", async () => {
  refuseCheck = true;
  for (const name of ["a.txt", "b.txt"]) storage.set(`Team/${name}`, "file");
  drop(["a.txt", "b.txt"], { versioned: false });
  expect(await asked(1)).toEqual({ names: ["a.txt"], total: 1, versioned: false });
  answer("overwrite");
  expect(await asked(2)).toEqual({ names: ["b.txt"], total: 1, versioned: false });
  answer("skip");
  expect(await settledAs("done")).toEqual(["success", "skipped"]);
  expect(done).toEqual(["replaced Team/a.txt"]);
});
