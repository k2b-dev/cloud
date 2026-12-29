import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createFileWindowMemory, type FileWindowMemory, rememberFolder } from "./file-window-memory";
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

/** The server's answers to whose session it is, one after the other; the last one stays. */
const sessions = (...answers: (string | null | number | Promise<string>)[]) => {
  const asked: string[] = [];
  const fetch = async (url: string | URL | Request) => {
    asked.push(String(url));
    const next = answers.length > 1 ? answers.shift() : answers[0];
    const id = await next;
    if (typeof id === "number") return Response.json({}, { status: id });
    return id === null || id === undefined ? Response.json({}, { status: 401 }) : Response.json({ id });
  };
  return { asked, caller: () => ({ locale: "en", fetch }) };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const place = (id: string): Place => ({ appId: "drive", steps: [{ id, name: id }] });
const file = (id: string, extra: Partial<WindowFile> = {}): WindowFile => ({ kind: "file", id, name: `${id}.txt`, size: 1, ...extra });
const open = (userId: string | undefined, session = sessions(userId ?? null)) =>
  createFileWindowMemory({ userId, generation: signOutGeneration() }, session.caller);
const nothing: FileWindowMemory = { view: "tiles", open: [], folders: [], apps: {} };
const stored = () => localStorage.getItem("cloud:user:ada:file-window");

describe("what the window remembers", () => {
  test("view, open groups, folders and the last answers come back for the same person", async () => {
    const first = open("ada");
    first.change(() => ({ view: "list", open: ["drive"], folders: rememberFolder([], place("plans")) }));
    first.rememberApp("drive", { folders: [{ id: "plans", name: "Plans" }], files: true });
    first.rememberApp("drive", { recent: [file("a", { detail: "From Ben", thumbnailHref: "/api/drive/a.png" })] });
    await settle();
    expect(await open("ada").recall()).toEqual({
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

  test("two windows of one person keep what each of them adds", async () => {
    const [one, two] = [open("ada"), open("ada")];
    await Promise.all([one.recall(), two.recall()]);
    one.rememberApp("drive", { recent: [file("a")] });
    two.rememberApp("letters", { recent: [file("b")] });
    await settle();
    expect(Object.keys((await open("ada").recall()).apps)).toEqual(["drive", "letters"]);
  });

  test("three folders, the last one first, each once; a gone one is forgotten", async () => {
    let folders: Place[] = [];
    for (const id of ["a", "b", "c", "a", "d"]) folders = rememberFolder(folders, place(id));
    expect(folders.map((folder) => folder.steps[0]!.id)).toEqual(["d", "a", "c"]);
    const window = open("ada");
    window.change(() => ({ folders }));
    window.forgetFolder(place("a"));
    await settle();
    expect((await window.recall()).folders.map((folder) => folder.steps[0]!.id)).toEqual(["d", "c"]);
  });

  test("broken entries and a picture of another application are left out", async () => {
    localStorage.setItem("cloud:user:ada:file-window", "{not json");
    expect((await open("ada").recall()).view).toBe("tiles");
    localStorage.setItem("cloud:user:ada:file-window", JSON.stringify({ view: "wall" }));
    expect((await open("ada").recall()).view).toBe("tiles");
    const window = open("ada");
    window.rememberApp("drive", { recent: [file("a", { thumbnailHref: "https://example.com/x.png", icon: "evil" })] });
    await settle();
    expect((await open("ada").recall()).apps.drive!.recent).toEqual([file("a")]);
  });
});

describe("whose data it is", () => {
  /** Ada's window has kept something, and tells when it has to forget. */
  const kept = async (...then: Parameters<typeof sessions>) => {
    const session = sessions("ada", "ada", ...then);
    const window = open("ada", session);
    let forgotten = 0;
    window.onOther(() => forgotten++);
    await window.recall();
    window.rememberApp("drive", { recent: [file("of-ada")] });
    await settle();
    expect(stored()).toContain("of-ada");
    return { window, session, forgotten: () => forgotten };
  };

  test("another person, a visitor and the same person after a sign-out start with nothing", async () => {
    open("ada").change(() => ({ view: "list" }));
    await settle();
    expect((await open("ben").recall()).view).toBe("tiles");
    expect((await open(undefined).recall()).view).toBe("tiles");
    endUserStorage("ada");
    expect((await open("ada").recall()).view).toBe("tiles");
    expect(
      Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!).filter((key) => key.includes("file-window")),
    ).toEqual([]);
  });

  test("before the first answer: nothing that is kept is shown, and nothing is written", async () => {
    await kept();
    const before = stored();
    const window = open("ada", sessions("ben"));
    window.rememberApp("drive", { recent: [file("of-ben")] });
    expect(await window.recall()).toEqual(nothing);
    await settle();
    expect(stored()).toBe(before);
  });

  test("between two answers: the second person's answer is not kept, and the window forgets the first one's", async () => {
    const { window, session, forgotten } = await kept("ben");
    const before = stored();
    window.rememberApp("letters", { recent: [file("of-ben")] });
    await settle();
    expect(stored()).toBe(before);
    expect(forgotten()).toBe(1);
    // Nothing more is read or written. An answer still asks once, because the person may change again.
    const asked = session.asked.length;
    window.rememberApp("letters", { recent: [file("later")] });
    expect(await window.recall()).toEqual(nothing);
    await settle();
    expect(session.asked.length).toBe(asked + 1);
    expect(stored()).toBe(before);
    expect(forgotten()).toBe(1);
  });

  test("during a write: an answer that comes while the server is asked waits for a question of its own", async () => {
    const asking = Promise.withResolvers<string>();
    const { window, forgotten } = await kept(asking.promise, "ben");
    window.rememberApp("letters", { recent: [file("still-ada")] });
    window.rememberApp("boards", { recent: [file("of-ben")] });
    await settle();
    // The session changes now; the running question is still answered for the first person.
    window.rememberApp("rooms", { recent: [file("of-ben-too")] });
    asking.resolve("ada");
    await settle();
    expect(stored()).toContain("still-ada");
    expect(stored()).not.toContain("of-ben");
    expect(forgotten()).toBe(1);
  });

  test("at a step that neither reads nor writes: every change of the person is told, also a second one", async () => {
    const { window, forgotten } = await kept("ada", 503, "ben", "ben", null, "ben", "ada");
    const seen: [boolean, number][] = [];
    for (let step = 0; step < 7; step++) seen.push([await window.check(), forgotten()]);
    expect(seen).toEqual([
      [true, 0],
      // The server did not say.
      [false, 0],
      [false, 1],
      // From now on the window shows Ben's files.
      [true, 1],
      [false, 2],
      [false, 3],
      [false, 4],
    ]);
    // The first person is back, but this window has shown others since: it stays without what is kept.
    window.change(() => ({ view: "list" }));
    await settle();
    expect(stored()).not.toContain('"list"');
  });

  test("the page of a visitor asks nobody", async () => {
    const session = sessions(401);
    expect(await open(undefined, session).check()).toBe(true);
    expect(session.asked).toEqual([]);
  });

  test("steps that come while the server is asked share one more question", async () => {
    const asking = Promise.withResolvers<string>();
    const { window, session } = await kept(asking.promise, "ada");
    const asked = session.asked.length;
    const first = window.check();
    await settle();
    const later = [window.check(), window.check(), window.recall()];
    asking.resolve("ada");
    await Promise.all([first, ...later]);
    expect(session.asked.length - asked).toBe(2);
  });

  test("before what is kept is shown once more, such as after Try again", async () => {
    const { window, forgotten } = await kept("ada", "ben");
    expect((await window.recall()).apps.drive!.recent).toEqual([file("of-ada")]);
    expect(await window.recall()).toEqual(nothing);
    expect(forgotten()).toBe(1);
  });

  test("in a second tab: a sign-out ends the window without a question, also one that is running", async () => {
    const { window, session, forgotten } = await kept();
    endUserStorage("ada");
    const asked = session.asked.length;
    window.rememberApp("drive", { recent: [file("late")] });
    await settle();
    expect(session.asked.length).toBe(asked);
    expect(stored()).toBeNull();
    expect(forgotten()).toBe(1);
    const asking = Promise.withResolvers<string>();
    const running = open("ada", sessions(asking.promise));
    running.change(() => ({ view: "list" }));
    endUserStorage("ada");
    asking.resolve("ada");
    await settle();
    expect(stored()).toBeNull();
    // A new window on the page that was made before the sign-out.
    const stale = createFileWindowMemory({ userId: "ada", generation: "before" }, sessions("ada").caller);
    stale.change(() => ({ view: "list" }));
    await settle();
    expect(stored()).toBeNull();
  });

  test("nobody signed in counts as someone else; without an answer nothing is written and nothing forgotten", async () => {
    const gone = await kept(null);
    gone.window.change(() => ({ view: "list" }));
    await settle();
    expect(gone.forgotten()).toBe(1);
    const silent = await kept(503, "ada");
    silent.window.change(() => ({ view: "list" }));
    await settle();
    expect(silent.forgotten()).toBe(0);
    const later = await silent.window.recall();
    expect(later.view).toBe("tiles");
    expect(later.apps.drive!.recent).toEqual([file("of-ada")]);
  });
});
