import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createFileWindowMemory, type FilePage, type FileWindowMemory, rememberFolder } from "./file-window-memory";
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
  createFileWindowMemory({ userId, generation: signOutGeneration(), changed: false }, session.caller);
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

  test("three folders, the last one first, each once; a gone one is ended", async () => {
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
  /** Ada's window has kept something, and tells when it is over. */
  const kept = async (...then: Parameters<typeof sessions>) => {
    const session = sessions("ada", "ada", ...then);
    const window = open("ada", session);
    let ended = 0;
    window.onOther(() => ended++);
    await window.recall();
    window.rememberApp("drive", { recent: [file("of-ada")] });
    await settle();
    expect(stored()).toContain("of-ada");
    return { window, session, ended: () => ended };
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

  test("between two answers: the second person's answer is not kept, and the window is over", async () => {
    const { window, session, ended } = await kept("ben");
    const before = stored();
    window.rememberApp("letters", { recent: [file("of-ben")] });
    await settle();
    expect(stored()).toBe(before);
    expect(ended()).toBe(1);
    // Nothing more is asked, read or written.
    const asked = session.asked.length;
    window.rememberApp("letters", { recent: [file("later")] });
    expect(await window.recall()).toEqual(nothing);
    await settle();
    expect(session.asked.length).toBe(asked);
    expect(stored()).toBe(before);
    expect(ended()).toBe(1);
  });

  test("during a write: an answer that comes while the server is asked waits for a question of its own", async () => {
    const asking = Promise.withResolvers<string>();
    const { window, ended } = await kept(asking.promise, "ben");
    window.rememberApp("letters", { recent: [file("still-ada")] });
    window.rememberApp("boards", { recent: [file("of-ben")] });
    await settle();
    // The session changes now; the running question is still answered for the first person.
    window.rememberApp("rooms", { recent: [file("of-ben-too")] });
    asking.resolve("ada");
    await settle();
    expect(stored()).toContain("still-ada");
    expect(stored()).not.toContain("of-ben");
    expect(ended()).toBe(1);
  });

  test("at a step that neither reads nor writes: a change is told once, also when the first person comes back", async () => {
    const { window, ended } = await kept("ada", 503, "ben", "ada");
    const seen: [boolean, number][] = [];
    for (let step = 0; step < 4; step++) seen.push([await window.check(), ended()]);
    // The server did not say at the second step.
    expect(seen.map(([same]) => same)).toEqual([true, false, false, false]);
    expect(ended()).toBe(1);
    window.change(() => ({ view: "list" }));
    await settle();
    expect(stored()).not.toContain('"list"');
  });

  test("a visitor costs one question, until applications are there: then somebody signed in", async () => {
    const session = sessions(null, "ben");
    const window = open(undefined, session);
    let [listed, ended] = [false, 0];
    window.describe(() => listed);
    window.onOther(() => ended++);
    expect(await window.recall()).toEqual(nothing);
    window.change(() => ({ view: "list" }));
    expect([await window.check(), await window.confirm()()]).toEqual([true, true]);
    expect(session.asked.length).toBe(1);
    listed = true;
    expect(await window.check()).toBe(false);
    await settle();
    expect(ended).toBe(1);
  });

  test("on a page that names nobody, the window belongs to the first person the server names", async () => {
    await kept();
    const page: FilePage = { generation: signOutGeneration(), changed: false };
    const first = createFileWindowMemory(page, sessions("ada").caller);
    expect((await first.recall()).apps.drive!.recent).toEqual([file("of-ada")]);
    first.change(() => ({ view: "list" }));
    await settle();
    expect(stored()).toContain('"list"');
    // The next window of the page knows the person before it asks.
    expect(page.userId).toBe("ada");
    let ended = 0;
    const next = createFileWindowMemory(page, sessions("ben").caller);
    next.onOther(() => ended++);
    expect(await next.recall()).toEqual(nothing);
    await settle();
    expect(ended).toBe(1);
  });

  test("nobody is named until the server says who it is, and steps before that share the running question", async () => {
    const asking = Promise.withResolvers<string>();
    const session = sessions(503, asking.promise);
    const window = createFileWindowMemory({ generation: signOutGeneration(), changed: false }, session.caller);
    expect(await window.check()).toBe(false);
    expect(window.named()).toBe(false);
    const steps = [window.check()];
    await settle();
    steps.push(window.check(), window.check());
    expect(window.named()).toBe(false);
    asking.resolve("ben");
    expect(await Promise.all(steps)).toEqual([true, true, true]);
    expect(window.named()).toBe(true);
    expect(session.asked.length).toBe(2);
  });

  test("the question before files are handed over goes out at once, beside one that hangs", async () => {
    const { window, session } = await kept(new Promise<string>(() => {}), "ada");
    const asked = session.asked.length;
    void window.check();
    await settle();
    expect(await window.confirm()()).toBe(true);
    expect(session.asked.length).toBe(asked + 2);
  });

  test("the last word before files are handed over sees a sign-out, a later step and an old answer", async () => {
    const signedOut = await kept("ada");
    const first = signedOut.window.confirm();
    await settle();
    endUserStorage("ada");
    const asked = signedOut.session.asked.length;
    expect(signedOut.window.still()).toBe(false);
    expect(await first()).toBe(false);
    expect(signedOut.session.asked.length).toBe(asked);
    await settle();
    expect(signedOut.ended()).toBe(1);

    // Another step asks after the question of Add, and its answer comes later.
    const asking = Promise.withResolvers<string>();
    const later = await kept("ada", asking.promise);
    const second = later.window.confirm();
    await settle();
    void later.window.check();
    await settle();
    let said: boolean | undefined;
    const word = second().then((same) => (said = same));
    await settle();
    expect(said).toBeUndefined();
    asking.resolve("ben");
    expect(await word).toBe(false);

    const old = await kept("ada", "ben");
    const now = spyOn(performance, "now").mockReturnValue(1_000);
    try {
      const third = old.window.confirm();
      await settle();
      now.mockReturnValue(2_001);
      expect(await third()).toBe(false);
      expect(old.ended()).toBe(1);
    } finally {
      now.mockRestore();
    }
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
    const { window, ended } = await kept("ada", "ben");
    expect((await window.recall()).apps.drive!.recent).toEqual([file("of-ada")]);
    expect(await window.recall()).toEqual(nothing);
    expect(ended()).toBe(1);
  });

  test("in a second tab: a sign-out ends the window without a question, also one that is running", async () => {
    const { window, session, ended } = await kept();
    endUserStorage("ada");
    const asked = session.asked.length;
    window.rememberApp("drive", { recent: [file("late")] });
    await settle();
    expect(session.asked.length).toBe(asked);
    expect(stored()).toBeNull();
    expect(ended()).toBe(1);
    const asking = Promise.withResolvers<string>();
    const running = open("ada", sessions(asking.promise));
    running.change(() => ({ view: "list" }));
    endUserStorage("ada");
    asking.resolve("ada");
    await settle();
    expect(stored()).toBeNull();
    // A new window on the page that was made before the sign-out.
    const stale = createFileWindowMemory({ userId: "ada", generation: "before", changed: false }, sessions("ada").caller);
    stale.change(() => ({ view: "list" }));
    await settle();
    expect(stored()).toBeNull();
  });

  test("nobody signed in counts as someone else; without an answer nothing is written and nothing ended", async () => {
    const gone = await kept(null);
    gone.window.change(() => ({ view: "list" }));
    await settle();
    expect(gone.ended()).toBe(1);
    const silent = await kept(503, "ada");
    silent.window.change(() => ({ view: "list" }));
    await settle();
    expect(silent.ended()).toBe(0);
    const later = await silent.window.recall();
    expect(later.view).toBe("tiles");
    expect(later.apps.drive!.recent).toEqual([file("of-ada")]);
  });
});
