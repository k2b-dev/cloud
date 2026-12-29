import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createFileWindowMemory, rememberFolder } from "./file-window-memory";
import type { Place, WindowFile } from "./file-window-model";
import { endUserStorage, signOutGeneration } from "./user-storage";

/** A browser's storage as far as the module uses it. */
const storage = () => {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
    clear: () => entries.clear(),
  } satisfies Storage;
};
const before = { local: globalThis.localStorage, session: globalThis.sessionStorage };
beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", { value: storage(), configurable: true });
  Object.defineProperty(globalThis, "sessionStorage", { value: storage(), configurable: true });
});
afterEach(() => {
  Object.defineProperty(globalThis, "localStorage", { value: before.local, configurable: true });
  Object.defineProperty(globalThis, "sessionStorage", { value: before.session, configurable: true });
});

/** The server says which person the session belongs to. */
const signedIn = (id: string) => () => ({ locale: "en", fetch: (async () => Response.json({ id })) as unknown as typeof fetch });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const place = (id: string): Place => ({ appId: "drive", steps: [{ id, name: id }] });
const file = (id: string, extra: Partial<WindowFile> = {}): WindowFile => ({ kind: "file", id, name: `${id}.txt`, size: 1, ...extra });
const open = (userId: string | undefined, session = userId ?? "") =>
  createFileWindowMemory({ userId, generation: signOutGeneration() }, signedIn(session));

describe("what the window remembers", () => {
  test("view, open groups, folders and the last answers come back for the same person", async () => {
    const first = open("ada");
    first.change(() => ({ view: "list", open: ["drive"], folders: rememberFolder([], place("plans")) }));
    first.rememberApp("drive", { folders: [{ id: "plans", name: "Plans" }], files: true });
    first.rememberApp("drive", { recent: [file("a", { detail: "From Ben", thumbnailHref: "/api/drive/a.png" })] });
    await settle();
    expect(open("ada").read()).toEqual({
      view: "list",
      open: ["drive"],
      folders: [place("plans")],
      apps: {
        drive: {
          folders: [{ id: "plans", name: "Plans" }],
          files: true,
          recent: [file("a", { detail: "From Ben", thumbnailHref: "/api/drive/a.png" })],
        },
      },
    });
  });

  test("another person, a visitor and the same person after a sign-out start with nothing", async () => {
    open("ada").change(() => ({ view: "list" }));
    await settle();
    expect(open("ben").read().view).toBe("tiles");
    expect(open(undefined).read().view).toBe("tiles");
    endUserStorage("ada");
    expect(open("ada").read().view).toBe("tiles");
    expect(
      Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).filter((key) => key.includes("file-window")),
    ).toEqual([]);
  });

  test("a page that stayed open over a sign-out neither reads nor writes", async () => {
    const generation = signOutGeneration();
    const window = open("ada");
    window.change(() => ({ view: "list" }));
    await settle();
    endUserStorage("ada");
    // An answer that arrives in the window that was open meanwhile.
    window.rememberApp("drive", { recent: [file("late")] });
    // A new window on the page that was made before the sign-out.
    const stale = createFileWindowMemory({ userId: "ada", generation }, signedIn("ada"));
    stale.change(() => ({ view: "list" }));
    await settle();
    expect(open("ada").read()).toEqual({ view: "tiles", open: [], folders: [], apps: {} });
  });

  test("a page of one person keeps nothing once the session belongs to another", async () => {
    const window = open("ada", "ben");
    window.rememberApp("drive", { recent: [file("of-ben")] });
    await settle();
    expect(open("ada").read().apps).toEqual({});
  });

  test("three folders, the last one first, each once; a gone one is forgotten", async () => {
    let folders: Place[] = [];
    for (const id of ["a", "b", "c", "a", "d"]) folders = rememberFolder(folders, place(id));
    expect(folders.map((folder) => folder.steps[0]!.id)).toEqual(["d", "a", "c"]);
    const window = open("ada");
    window.change(() => ({ folders }));
    window.forgetFolder(place("a"));
    expect(window.read().folders.map((folder) => folder.steps[0]!.id)).toEqual(["d", "c"]);
  });

  test("broken entries and a picture of another application are left out", async () => {
    localStorage.setItem("cloud:user:ada:file-window", "{not json");
    expect(open("ada").read().view).toBe("tiles");
    localStorage.setItem("cloud:user:ada:file-window", JSON.stringify({ view: "wall" }));
    expect(open("ada").read().view).toBe("tiles");
    const window = open("ada");
    window.rememberApp("drive", { recent: [file("a", { thumbnailHref: "https://example.com/x.png", icon: "evil" })] });
    await settle();
    expect(open("ada").read().apps.drive!.recent).toEqual([file("a")]);
  });
});
