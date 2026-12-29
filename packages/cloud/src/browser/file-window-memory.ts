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

/** Whether the session still belongs to the person the page was made for. */
const sessionBelongsTo = async (userId: string, caller: FileProviderCaller): Promise<boolean> => {
  try {
    const url = `${(caller.baseUrl ?? "/api").replace(/\/$/, "")}/me`;
    const response = await (caller.fetch ?? fetch)(url, { headers: { accept: "application/json" } });
    if (!response.ok) return false;
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null && "id" in body && body.id === userId;
  } catch {
    return false;
  }
};

/**
 * What the window keeps for the person in this browser, among the entries that `endUserStorage` removes as they sign
 * out. A page that stayed open over a sign-out reads and writes nothing. Another person can sign in without a sign-out,
 * after a session ended, so the first change waits until the server names the same person; nothing of one person is
 * ever kept for another.
 */
export const createFileWindowMemory = (person: Person, caller: () => FileProviderCaller) => {
  const { userId } = person;
  const key = userId ? `${userStoragePrefix(userId)}file-window` : undefined;
  const epoch = userId ? epochOf(userId) : null;
  const current = () => userId !== undefined && signOutGeneration() === person.generation && epochOf(userId) === epoch;
  let memory = nothing();
  if (key && current())
    try {
      memory = parse(localStorage.getItem(key));
    } catch {
      // A browser that keeps nothing starts as if the window opened for the first time.
    }
  let same: Promise<boolean> | undefined;
  const store = async () => {
    if (!key || !userId || !current()) return;
    same ??= sessionBelongsTo(userId, caller());
    if (!(await same) || !current()) return;
    try {
      localStorage.setItem(key, JSON.stringify(memory));
    } catch {
      // Storage may be full or switched off; the window works without it.
    }
  };
  return {
    read: () => memory,
    change(update: (memory: FileWindowMemory) => Partial<FileWindowMemory>) {
      memory = { ...memory, ...update(memory) };
      void store();
    },
    rememberApp(appId: string, answer: Partial<RememberedApp>) {
      this.change(({ apps }) => {
        const before = apps[appId] ?? { folders: [], files: false, recent: [] };
        const app = { ...before, ...answer };
        return {
          apps: {
            ...apps,
            [appId]: { ...app, folders: app.folders.slice(0, REMEMBERED_PLACES), recent: app.recent.slice(0, REMEMBERED_FILES) },
          },
        };
      });
    },
    /** A folder that is gone, or that the person may no longer open, is forgotten without a word. */
    forgetFolder(place: Place) {
      this.change(({ folders }) => ({ folders: folders.filter((folder) => placeKey(folder) !== placeKey(place)) }));
    },
  };
};
export type FileWindowMemoryStore = ReturnType<typeof createFileWindowMemory>;
