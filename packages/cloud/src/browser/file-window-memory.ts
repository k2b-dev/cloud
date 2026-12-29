import { z } from "zod";
import { FileProviderEntrySchema } from "../contracts/file-provider";
import { type FileProviderCaller, providerIcon, providerThumbnailHref } from "./file-providers";
import { type AppPlaces, type Place, placeKey, type WindowEntry, type WindowFile } from "./file-window-model";
import { signOutGeneration, userStoragePrefix } from "./user-storage";

/** The folders the window offers first. */
export const REMEMBERED_FOLDERS = 3;
/** The recent files kept per application, so the window shows tiles before the application answers. */
const REMEMBERED_FILES = 24;
const REMEMBERED_PLACES = 200;

const StepSchema = z.object({ id: z.string().min(1), name: z.string().min(1), icon: z.string().optional() });
const FileSchema = FileProviderEntrySchema.and(z.object({ thumbnailHref: z.string().optional(), detail: z.string().optional() }));
const MemorySchema = z.object({
  view: z.enum(["tiles", "list"]),
  open: z.array(z.string()),
  folders: z.array(z.object({ appId: z.string().min(1), steps: z.array(StepSchema) })).max(REMEMBERED_FOLDERS),
  apps: z.record(z.string(), z.object({ folders: z.array(StepSchema), files: z.boolean(), recent: z.array(FileSchema) })),
});

export type RememberedApp = AppPlaces & { recent: WindowFile[] };
export type FileWindowMemory = {
  /** Pictures or rows. */
  view: "tiles" | "list";
  /** The applications whose places the person opened in full. */
  open: string[];
  /** The folders the person took a file from last, newest first. */
  folders: Place[];
  /** What each application answered last. */
  apps: Record<string, RememberedApp>;
};

const nothing = (): FileWindowMemory => ({ view: "tiles", open: [], folders: [], apps: {} });

const isFile = (entry: WindowEntry): entry is WindowFile => entry.kind === "file";

/** Kept entries pass the same checks as an answer: only a picture of the application itself is shown. */
const checked = (appId: string, entry: WindowFile): WindowFile => {
  const { thumbnailHref, icon, ...facts } = entry;
  const picture = providerThumbnailHref(thumbnailHref, appId);
  const symbol = providerIcon(icon, "");
  return { ...facts, ...(symbol ? { icon: symbol } : {}), ...(picture ? { thumbnailHref: picture } : {}) };
};

const parse = (text: string | null): FileWindowMemory => {
  if (!text) return nothing();
  try {
    const kept = MemorySchema.safeParse(JSON.parse(text));
    if (!kept.success) return nothing();
    const apps = Object.entries(kept.data.apps).map(([appId, app]): [string, RememberedApp] => [
      appId,
      { ...app, recent: app.recent.filter(isFile).map((entry) => checked(appId, entry)) },
    ]);
    return { ...kept.data, apps: Object.fromEntries(apps) };
  } catch {
    return nothing();
  }
};

/** The folder in front of the others; each folder stands there once. */
export const rememberFolder = (folders: readonly Place[], place: Place): Place[] =>
  [place, ...folders.filter((folder) => placeKey(folder) !== placeKey(place))].slice(0, REMEMBERED_FOLDERS);

/** Whose page the window opens on. The windows of one page share it. */
export type FilePage = {
  /** The person the page names. Where it names nobody, the first window writes down whom the server names. */
  userId?: string;
  /** `signOutGeneration()` as the page began to belong to someone: after a sign-out it no longer does. */
  generation: string | null;
  /** The page belonged to someone else before, so what it still says about the person is out of date. */
  changed: boolean;
};

/** Longer than this nobody waits for the answer whose session it is; it then counts as unknown. */
const SESSION_LIMIT_MS = 10_000;
/** Files are handed over on an answer that is no older than this. After a longer transfer the window asks once more. */
const ANSWER_HOLDS_MS = 1_000;

/** Whose session it is now: the person's ID, `null` for nobody, `undefined` when it is not to be found out. */
const sessionOf = async (caller: FileProviderCaller): Promise<string | null | undefined> => {
  try {
    const url = `${(caller.baseUrl ?? "/api").replace(/\/$/, "")}/me`;
    // Without the cache, because a browser lets a second question for the same address wait there for the first one.
    const init: RequestInit = { headers: { accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(SESSION_LIMIT_MS) };
    const response = await (caller.fetch ?? fetch)(url, init);
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null && "id" in body && typeof body.id === "string" ? body.id : null;
  } catch {
    return undefined;
  }
};

const keyOf = (userId: string) => `${userStoragePrefix(userId)}file-window`;

type Update = (memory: FileWindowMemory) => Partial<FileWindowMemory>;
/** One question to the server: how many steps had asked for it as it went out, and when its answer came. */
type Question = { covers: number; answer: Promise<boolean>; at?: number };

/**
 * What the window keeps for its person in this browser, among the entries that `endUserStorage` removes as they sign
 * out, and the one answer to whose window it is. A window belongs to one person: to the one the page names, or else to
 * the first one the server names. Someone else can sign in without a sign-out, after a session ended, also in another
 * tab. So every reading and every writing here, and every step of the window that shows or hands over files, goes
 * through one question: does the session still belong to that person? What is written is fixed before the question,
 * because an answer that arrives after it may be someone else's. Without a clear yes nothing is read or written. Until
 * somebody is named, the window lists no applications and holds no files, so there is nothing yet that could be of
 * someone else. Once the session is someone else's, or a sign-out happened, `onOther` runs once and the window is over.
 */
export const createFileWindowMemory = (page: FilePage, caller: () => FileProviderCaller) => {
  const { generation } = page;
  /** `null` for a visitor, `undefined` until somebody is named. */
  let owner: string | null | undefined = page.userId;
  let over = false;
  let tell: (() => void) | undefined;
  let listed = () => false;
  let updates: Update[] = [];
  const end = () => {
    if (over) return false;
    over = true;
    updates = [];
    // Even the very first question may end it, before the window stands and listens.
    queueMicrotask(() => tell?.());
    return false;
  };
  /** What the browser says by itself, without a question: `false` once the window is over or somebody signed out. */
  const still = () => (over || signOutGeneration() !== generation ? end() : true);
  /** A visitor costs one question, because without applications there is nothing of anybody. */
  const visits = () => owner === null && !listed();
  const question = async (): Promise<boolean> => {
    const session = await sessionOf(caller());
    if (!still() || session === undefined) return false;
    if (owner === undefined) {
      owner = session;
      page.userId ??= session ?? undefined;
    }
    return owner === session || end();
  };
  /** The steps that asked so far, and the question that went out last. */
  let steps = 0;
  let latest: Question = { covers: 0, answer: Promise.resolve(false), at: Number.NEGATIVE_INFINITY };
  const ask = () => {
    const sent: Question = { covers: steps, answer: question() };
    latest = sent;
    void sent.answer.then(() => {
      sent.at = performance.now();
    });
    return sent.answer;
  };
  let asked: Promise<unknown> = Promise.resolve();
  let next: Promise<boolean> | undefined;
  /**
   * Whether the window still belongs to its person; `false` also when the server does not say. One question at a time:
   * whoever comes while one is out needs a later answer, and all of them share the next one. Until somebody is named
   * the running one is enough.
   */
  const check = async (): Promise<boolean> => {
    if (!still()) return false;
    if (visits()) return true;
    if (owner === undefined && latest.at === undefined) return latest.answer;
    steps++;
    next ??= asked.then(() => {
      next = undefined;
      const answer = ask();
      asked = answer;
      return answer;
    });
    return next;
  };
  const kept = (): FileWindowMemory => {
    try {
      return owner ? parse(localStorage.getItem(keyOf(owner))) : nothing();
    } catch {
      // A browser that keeps nothing starts as if the window opened for the first time.
      return nothing();
    }
  };
  let writing = false;
  const write = async () => {
    if (writing) return;
    writing = true;
    while (updates.length > 0) {
      const ready = updates;
      updates = [];
      if (!(await check()) || !owner) continue;
      const next = ready.reduce((memory, update) => ({ ...memory, ...update(memory) }), kept());
      try {
        localStorage.setItem(keyOf(owner), JSON.stringify(next));
      } catch {
        // Storage may be full or switched off; the window works without it.
      }
    }
    writing = false;
  };
  const change = (update: Update) => {
    updates.push(update);
    void write();
  };
  return {
    /** What is kept, asked for anew each time it is about to be shown. */
    recall: async (): Promise<FileWindowMemory> => ((await check()) ? kept() : nothing()),
    /** Asks whose session it is, at a step that neither reads nor writes what is kept. */
    check,
    still,
    /** Whether somebody is named, be it a visitor. Until then the window lists and holds nothing. */
    named: () => owner !== undefined,
    /**
     * The same before files are handed over. The question goes out at once and waits for no earlier one. The function it
     * returns gives the last word, right before the handover: it waits for every step that asked meanwhile, asks anew
     * when the answer is no longer fresh, and looks for a sign-out at the very end.
     */
    confirm: () => {
      if (still() && !visits()) void ask();
      return async (): Promise<boolean> => {
        while (still()) {
          if (visits()) return true;
          const old = latest.at !== undefined && performance.now() - latest.at > ANSWER_HOLDS_MS;
          if (old || latest.covers < steps) void ask();
          const { covers, answer } = latest;
          if (!(await answer)) return false;
          if (covers === steps) return still();
        }
        return false;
      };
    },
    /** Changes what is kept. The update may hold only values, because it runs later. */
    change,
    rememberApp: (appId: string, answer: Partial<RememberedApp>) =>
      change(({ apps }) => {
        const before = apps[appId] ?? { folders: [], files: false, recent: [] };
        const app = { ...before, ...answer };
        return {
          apps: {
            ...apps,
            [appId]: { ...app, folders: app.folders.slice(0, REMEMBERED_PLACES), recent: app.recent.slice(0, REMEMBERED_FILES) },
          },
        };
      }),
    /** A folder that is gone, or that the person may no longer open, is forgotten without a word. */
    forgetFolder: (place: Place) =>
      change(({ folders }) => ({ folders: folders.filter((folder) => placeKey(folder) !== placeKey(place)) })),
    /** The window says whether it lists applications. */
    describe: (lists: () => boolean) => {
      listed = lists;
    },
    /** Runs once, when the session turns out to belong to someone else. */
    onOther: (leave: () => void) => {
      tell = leave;
    },
  };
};
export type FileWindowMemoryStore = ReturnType<typeof createFileWindowMemory>;
