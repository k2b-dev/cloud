import { z } from "zod";
import { FileProviderEntrySchema } from "../contracts/file-provider";
import { type FileProviderCaller, providerIcon, providerThumbnailHref } from "./file-providers";
import { type AppPlaces, type Place, placeKey, type WindowEntry, type WindowFile } from "./file-window-model";
import { signOutGeneration, userEpochKey, userStoragePrefix } from "./user-storage";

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

type Person = {
  /** The signed-in person; a visitor has none and nothing is kept. */
  userId?: string;
  /** `signOutGeneration()` as the page loaded: after a sign-out the page no longer belongs to the person. */
  generation: string | null;
};

const epochOf = (userId: string) => {
  try {
    return localStorage.getItem(userEpochKey(userId));
  } catch {
    return null;
  }
};

/** Longer than this nobody waits for the answer whose session it is; it then counts as unknown. */
const SESSION_LIMIT_MS = 10_000;

/** Whose session it is now: the person's ID, `null` for nobody, `undefined` when it is not to be found out. */
const sessionOf = async (caller: FileProviderCaller): Promise<string | null | undefined> => {
  try {
    const url = `${(caller.baseUrl ?? "/api").replace(/\/$/, "")}/me`;
    const init = { headers: { accept: "application/json" }, signal: AbortSignal.timeout(SESSION_LIMIT_MS) };
    const response = await (caller.fetch ?? fetch)(url, init);
    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null && "id" in body && typeof body.id === "string" ? body.id : null;
  } catch {
    return undefined;
  }
};

type Update = (memory: FileWindowMemory) => Partial<FileWindowMemory>;

/**
 * What the window keeps for the person in this browser, among the entries that `endUserStorage` removes as they sign
 * out. Nothing of one person is ever kept for or shown to another, who can sign in without a sign-out, after a session
 * ended, also in another tab. So every reading and every writing goes through one question here: does the session still
 * belong to the person of this page? What is written is fixed before the question, because an answer that arrives after
 * it may be someone else's. Without a clear yes nothing is read or written. Once it is someone else, this window reads and
 * writes nothing more.
 *
 * The open window asks the same question with `check` at every step, because what it shows and hands over belongs to one
 * person too. `onOther` hears of every change of the person, also of a second one.
 */
export const createFileWindowMemory = (person: Person, caller: () => FileProviderCaller) => {
  const { userId } = person;
  const key = userId ? `${userStoragePrefix(userId)}file-window` : undefined;
  const epoch = userId ? epochOf(userId) : null;
  const signedOut = () => signOutGeneration() !== person.generation || (userId !== undefined && epochOf(userId) !== epoch);
  let ended = key === undefined;
  let tell: (() => void) | undefined;
  let updates: Update[] = [];
  /** Whose files the window shows; `undefined` after a sign-out, until the server names the next person. */
  let shownTo: string | null | undefined = userId;
  const startOver = (next: string | null | undefined) => {
    shownTo = next;
    ended = true;
    updates = [];
    tell?.();
    return false;
  };
  const question = async (): Promise<boolean> => {
    if (!ended && signedOut()) return startOver(undefined);
    const session = await sessionOf(caller());
    if (!ended && signedOut()) return startOver(undefined);
    if (session === undefined) return false;
    if (shownTo === undefined) shownTo = session;
    return shownTo === session || startOver(session);
  };
  let asked: Promise<unknown> = Promise.resolve();
  let next: Promise<boolean> | undefined;
  /**
   * Whether the server says that the session is still of the person whose files the window shows. One question at a
   * time: whoever comes while one is out needs a later answer, and all of them share the next one.
   */
  const samePerson = (): Promise<boolean> => {
    next ??= asked.then(() => {
      next = undefined;
      const answer = question();
      asked = answer;
      return answer;
    });
    return next;
  };
  const kept = (): FileWindowMemory => {
    try {
      return key ? parse(localStorage.getItem(key)) : nothing();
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
      if (!(await samePerson()) || ended || !key) continue;
      const next = ready.reduce((memory, update) => ({ ...memory, ...update(memory) }), kept());
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Storage may be full or switched off; the window works without it.
      }
    }
    writing = false;
  };
  const change = (update: Update) => {
    // Nothing is kept any more, but the window still has to hear of the next person.
    if (ended) return void (userId && samePerson());
    updates.push(update);
    void write();
  };
  return {
    /** What is kept, asked for anew each time it is about to be shown. */
    recall: async (): Promise<FileWindowMemory> => (!ended && (await samePerson()) && !ended ? kept() : nothing()),
    /**
     * Asks whose session it is, at a step that neither reads nor writes what is kept. `false` when it is someone else's
     * or the server does not say. The page of a visitor belongs to nobody, so there is nothing to ask.
     */
    check: async (): Promise<boolean> => !userId || (await samePerson()),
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
    /** Runs each time the session turns out to belong to someone else: the window forgets what it holds. */
    onOther: (forget: () => void) => {
      tell = forget;
    },
  };
};
export type FileWindowMemoryStore = ReturnType<typeof createFileWindowMemory>;
