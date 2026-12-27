import { afterAll, afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createRoot } from "solid-js";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import { FolderBatchInputSchema } from "../src/contracts";
import type { FilesUploadGroup, FilesUploads } from "../src/frontend/files-uploads";
import type { ReplaceAnswer, ReplaceQuestion } from "../src/frontend/ReplaceDialog";

/*
 * Which files a question about existing names counts and which it lets the upload replace, against a small storage that
 * answers as the service does: names are exact, a taken name refuses a new file, and only `overwrite` replaces one.
 */
const storage = new Map<string, "file" | "folder">();
/** What the storage was asked to do, one line per file that got there. */
const done: string[] = [];
let checks = 0;
let refuseCheck = false;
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
            if (storage.has(json.path)) return Response.json({ code: "path_conflict", message: "exists" }, { status: 409 });
            storage.set(json.path, "folder");
            return Response.json({});
          },
          batch: {
            $post: async ({ json }: { json: unknown }) => {
              const input = FolderBatchInputSchema.parse(json);
              expect(input.dryRun).toBe(true);
              checks++;
              if (refuseCheck) return Response.json({ code: "invalid_path", message: "The path is invalid." }, { status: 400 });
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
const { createFilesUploads } = await import("../src/frontend/files-uploads");
const nativeFetch = globalThis.fetch;
let queue: FilesUploads;
let dispose = () => {};

beforeEach(() => {
  globalThis.fetch = Object.assign(
    async () => Response.json({ id: "s", root: "cloud", size: 0, chunkSize: 4, state: "open", received: 0, uploadedSegments: 0 }),
    { preconnect: nativeFetch.preconnect },
  );
  createRoot((end) => {
    dispose = end;
    queue = createFilesUploads();
  });
});
afterEach(() => {
  dispose();
  globalThis.fetch = nativeFetch;
  storage.clear();
  done.length = 0;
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
  const folders = [...new Set(files.flatMap((file) => (file.includes("/") ? [file.split("/").slice(0, -1).join("/")] : [])))];
  queue.add(
    { baseId: "home", root: "Team", folders, files, versioned: true, existing: "ask", replace: new Set(), stored: new Set(), ...value },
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

test("a folder with the name of a file is never offered for replacing; the file says why it stays out", async () => {
  storage.set("Team/Plan", "folder");
  storage.set("Team/b.txt", "file");
  drop(["Plan", "b.txt", "c.txt"]);
  // the question that follows is about the file, not about the folder
  expect(await asked(1)).toEqual({ names: ["b.txt"], total: 3, versioned: true });
  answer("overwrite");
  expect(await settledAs("errors")).toEqual(["failed", "success", "success"]);
  expect(queue.batch.rows[0]!.reason).toBe("Not possible because a folder has this name. Rename the file or the folder");
  expect(done).toEqual(["replaced Team/b.txt", "new Team/c.txt"]);
  expect(storage.get("Team/Plan")).toBe("folder");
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
