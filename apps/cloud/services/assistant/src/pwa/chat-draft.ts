import type { AiConversationDraft } from "@k2b/cloud/ai";
import type { createAiChatController } from "@k2b/cloud/ai/solid";
import { aiComposerDraft, aiComposerUploads, aiUploadAttachment } from "@k2b/cloud/ai/ui";
import { pwaDrafts } from "@k2b/cloud/browser/pwa-drafts";
import { type Accessor, createEffect, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import { z } from "zod";
import {
  type ComposerSession,
  confirmComposerSave,
  editComposerSession,
  holdComposerText,
  newComposerSession,
  observeComposerRevision,
  takeComposerText,
} from "../frontend/composer-session";
import { restoreIntoDraft } from "../frontend/queue-restore";

type Chat = ReturnType<typeof createAiChatController>;
export type ChatField = ReturnType<typeof aiComposerDraft>;
/** What a field holds as the parts of a message. `complete` is false while a file of it is not in the chat yet. */
type FieldMessage = { message: Omit<Parameters<Chat["saveDraft"]>[0], "conversationId">; complete: boolean };

/** The field on the start and of a new chat. Its text has no chat to be stored in, so only this device has it. */
export const NEW_DRAFT = "new";
const EMPTY: ChatField = { text: "", mentions: [], attachments: [], quotes: [] };
/**
 * The typed text of a chat that the server does not have yet, the version it is based on, and the files by their uploads,
 * finished or not.
 */
export const DraftUploadSchema = z.object({ id: z.string(), name: z.string(), mediaType: z.string(), size: z.number() });
const KeptFilesSchema = z.array(DraftUploadSchema);
const KeptSchema = z.object({
  text: z.string(),
  base: z.number().int().nonnegative(),
  emptied: z.boolean().optional(),
  files: KeptFilesSchema.optional(),
});
/** Undefined for a text that this version of the app cannot read. */
const fromJson = <Schema extends z.ZodType>(schema: Schema, text: string | undefined): z.infer<Schema> | undefined => {
  try {
    return schema.parse(JSON.parse(text ?? ""));
  } catch {
    return undefined;
  }
};
const SAVE_AFTER_MS = 2_000;

const isEmpty = (field: ChatField) => !field.text.trim() && !field.attachments.length && !field.quotes.length;
const shows = (field: ChatField, saved: ChatField) =>
  JSON.stringify({ ...field, text: field.text.trim() }) === JSON.stringify({ ...saved, text: saved.text.trim() });

/** What this device keeps over a restart. While it cannot keep something, only the open page has that. */
export const createDeviceStore = (userId: string) => {
  const [unkept, setUnkept] = createSignal<readonly string[]>([]);
  const note = (id: string, kept: boolean) =>
    setUnkept((all) => (all.includes(id) !== kept ? all : kept ? all.filter((other) => other !== id) : [...all, id]));
  return {
    read: (id: string) => pwaDrafts.read(userId, id),
    write: (id: string, text: string) => note(id, pwaDrafts.write(userId, id, text)),
    remove: (id: string) => {
      pwaDrafts.remove(userId, id);
      note(id, true);
    },
    full: () => unkept().length > 0,
  };
};

/**
 * The person's text in the chats of the phone. The server stores it for all of their devices, as on the computer; this
 * device keeps only what is not stored yet, together with the version it is based on. When another device stored a newer
 * version meanwhile, the field keeps its text and the person decides between the two.
 */
export const createChatDraft = (input: {
  chat: Chat;
  device: ReturnType<typeof createDeviceStore>;
  key: Accessor<string>;
  online: Accessor<boolean>;
  /** Reads the files' upload states, so that a finished upload is stored too. */
  message: (field: ChatField) => FieldMessage;
  /** Whether this stored text is a message that this device still keeps, because the server has not confirmed it. */
  unsent: (key: string, saved: ChatField) => boolean;
  /** Some files of this field may not exist any more: they came from the device, or the server says so. */
  checkFiles: (key: string) => void;
  saveFailed: () => string;
}) => {
  const { chat, device } = input;
  const opened = untrack(chat.draft);
  const openedKey = untrack(input.key);
  const [fields, setFields] = createSignal<Record<string, ChatField>>(opened ? { [openedKey]: aiComposerDraft(opened.content) } : {});
  const [version, setVersion] = createSignal(0);
  const touch = () => setVersion((value) => value + 1);
  const sessions = new Map<string, ComposerSession>(opened ? [[openedKey, newComposerSession(opened.revision)]] : []);
  const session = (key: string) => {
    const known = sessions.get(key);
    if (known) return known;
    const created = newComposerSession();
    sessions.set(key, created);
    return created;
  };
  const field = (key: string) => fields()[key] ?? EMPTY;
  const setField = (key: string, next: ChatField) => setFields((all) => ({ ...all, [key]: next }));

  // ---- what only this device has
  const storeId = (key: string) => (key === NEW_DRAFT ? `assistant.composer:${key}` : `assistant.draft:${key}`);
  /** The files at the start's field, which upload only once their chat exists. Beside the text, which is stored as it is. */
  const NEW_FILES = "assistant.composer-files";
  /** Fields whose content went into a message. What the version they are based on holds does not belong to them any more. */
  const emptied = new Set<string>();
  /** What the start sent while its chat does not exist yet. The field is empty already. */
  let starting: Pick<ChatField, "text" | "attachments"> = EMPTY;
  /** What this window wrote or read there. Another window of the app may keep its own text there since. */
  const known = new Map<string, string>();
  const ours = (key: string) => device.read(storeId(key)) === known.get(key);
  const keep = (key: string) => {
    const { text, attachments } = untrack(() => field(key));
    const isNew = key === NEW_DRAFT;
    const files = aiComposerUploads(isNew ? [...starting.attachments, ...attachments] : attachments);
    const value = isNew
      ? [starting.text, text].filter(Boolean).join("\n")
      : JSON.stringify({ text, base: session(key).baseRevision, emptied: emptied.has(key), files });
    if (isNew && files.length) device.write(NEW_FILES, JSON.stringify(files));
    else if (isNew) device.remove(NEW_FILES);
    known.set(key, value);
    device.write(storeId(key), value);
  };
  const forget = (key: string) => {
    emptied.delete(key);
    if (!ours(key)) return;
    known.delete(key);
    device.remove(storeId(key));
    if (key === NEW_DRAFT) device.remove(NEW_FILES);
  };
  /** Texts that came from the device alone: the quotes and what they name in the chat still come from the version they are based on. */
  const textOnly = new Set<string>();
  /** Texts from before this device kept their files as well. Those come from the stored version too. */
  const withoutFiles = new Set<string>();
  /** Texts from before an update of the app, which did not say what they are based on. */
  const unknownBase = new Set<string>();
  const restored = new Set<string>();
  const restore = (key: string) => {
    if (restored.has(key)) return;
    restored.add(key);
    const kept = device.read(storeId(key));
    if (kept !== undefined) known.set(key, kept);
    if (key === NEW_DRAFT) {
      const files = fromJson(KeptFilesSchema, device.read(NEW_FILES)) ?? [];
      if (kept !== undefined || files.length) setField(key, { ...EMPTY, text: kept ?? "", attachments: files.map(aiUploadAttachment) });
      if (files.length) input.checkFiles(key);
      return;
    }
    let value = fromJson(KeptSchema, kept);
    const former = device.read(`assistant.composer:${key}`);
    if (!value && former?.trim()) {
      value = { text: former, base: 0 };
      unknownBase.add(key);
    }
    // These words are a message that this device keeps already: the field starts empty and takes the place of the stored text.
    const local = (kept: z.infer<typeof KeptSchema>) => ({
      ...EMPTY,
      text: kept.text,
      attachments: (kept.files ?? []).map(aiUploadAttachment),
    });
    if (input.unsent(key, value ? local(value) : field(key)))
      value = { text: "", base: value?.base ?? session(key).baseRevision, emptied: true };
    if (value) {
      setField(key, local(value));
      session(key).baseRevision = value.base;
      editComposerSession(session(key));
      (value.emptied ? emptied : textOnly).add(key);
      if (!value.files) withoutFiles.add(key);
      keep(key);
      if (value.files?.length) input.checkFiles(key);
    }
    if (former !== undefined) device.remove(`assistant.composer:${key}`);
    follow(key);
  };

  // ---- the server's version
  const hydrate = (key: string, draft: AiConversationDraft) => {
    const local = session(key);
    setField(key, aiComposerDraft(draft.content));
    local.editGeneration++;
    local.baseRevision = draft.revision;
    local.dirty = false;
    local.conflict = false;
    forget(key);
    touch();
  };
  /** Brings a newer stored text into the field, unless the field holds another one that is not stored yet. */
  const follow = (key: string) => {
    const draft = chat.draftOf(key);
    if (!draft || key === NEW_DRAFT || chat.uncertainSubmissions()[key] !== undefined) return;
    const local = session(key);
    if (local.saving) return;
    // The field continues from what this page stored or sent itself.
    local.baseRevision = Math.max(local.baseRevision, chat.ownDraftRevision(key));
    const saved = aiComposerDraft(draft.content);
    // The stored text is a message that this device still keeps: the field takes its place, empty or with what was written since.
    const isMessage = input.unsent(key, saved);
    if (isMessage) emptied.add(key);
    if (isMessage && !local.dirty && draft.revision > local.baseRevision) {
      setField(key, EMPTY);
      editComposerSession(local);
    }
    const now = field(key);
    const fromDevice = textOnly.delete(key) && !isMessage;
    if (fromDevice && draft.revision === local.baseRevision) {
      const stored = saved.attachments.filter(({ kind }) => kind !== "upload" || withoutFiles.has(key));
      setField(key, { ...saved, text: now.text, attachments: [...stored, ...now.attachments], mentions: [] });
    }
    if (unknownBase.delete(key) && isEmpty(saved)) local.baseRevision = draft.revision;
    // Or the message arrived and took the stored text along.
    if (isMessage || (emptied.has(key) && isEmpty(saved))) {
      local.baseRevision = draft.revision;
      local.conflict = false;
    }
    const sameWords = () =>
      now.text.trim() === saved.text.trim() && now.attachments.every(({ id }) => saved.attachments.some((other) => other.id === id));
    const same = () => (isEmpty(now) || (fromDevice && sameWords()) ? "replace" : shows(now, saved) && "same");
    const seen = observeComposerRevision(local, draft.revision, same);
    if (seen === "hydrate") hydrate(key, draft);
    // The card with both texts takes the place of an earlier save that failed.
    if (seen === "conflict" && chat.error() === input.saveFailed()) chat.setError(null);
    touch();
  };

  const queues = new Map<string, Promise<unknown>>();
  /** One save or send of a chat after the other. */
  const exclusively = <T>(key: string, action: (local: ComposerSession) => Promise<T>): Promise<T> => {
    const run = async () => {
      const local = session(key);
      local.saving = true;
      try {
        return await action(local);
      } finally {
        local.saving = false;
        follow(key);
        if (local.dirty && ours(key)) keep(key);
        touch();
      }
    };
    const next = (queues.get(key) ?? Promise.resolve()).then(run, run);
    queues.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  };
  // Without the stored version nobody knows which files and quotes belong to the text.
  const loaded = async (key: string) => key !== NEW_DRAFT && Boolean(chat.draftOf(key) ?? (await chat.loadDraft(key)));
  /** Stores the field in its turn. The answer is what is stored now: this content with its version. */
  const store = async (key: string, local: ComposerSession) => {
    if (!input.online() || chat.uncertainSubmissions()[key] !== undefined) return null;
    const { message, complete } = input.message(field(key));
    const taken = takeComposerText(local, { ...message, conversationId: key });
    if (!taken) return null;
    const saved = await chat.saveDraft(taken.input);
    if (saved) {
      confirmComposerSave(local, saved.revision, taken.generation);
      emptied.delete(key);
      // A file that is still on its way keeps the field unsaved; its end saves again.
      if (!complete) local.dirty = true;
      if (!local.dirty) forget(key);
      if (chat.error() === input.saveFailed()) chat.setError(null);
      return saved;
    }
    const failure = chat.draftSaveFailure(key);
    if (failure === "conflict") local.conflict = true;
    else if (failure === "files_missing") input.checkFiles(key);
    // Offline has its own line; the text is on this device and saves by itself once the network is back.
    else if (failure === "failed") chat.setError(navigator.onLine ? input.saveFailed() : null);
    return null;
  };
  // A chat that the person lost takes no text. What they wrote stays here until they discard it.
  const save = async (key: string) =>
    !untrack(() => chat.hasEnded(key)) && (await loaded(key)) ? exclusively(key, (local) => store(key, local)) : null;

  /**
   * `keepIt`: this device keeps the text of a field with every change of it, also of a file or a quote. The composer empties
   * the text of a message first and its files after it: what this device kept stays until it keeps the message.
   */
  const edit = (key: string, next: Partial<ChatField>, keepIt = next.text !== undefined) => {
    const changed = { ...untrack(() => field(key)), ...next };
    // Before the field changes: with that change the timer asks whether there is something to save.
    editComposerSession(session(key));
    setField(key, changed);
    if (keepIt || changed.text.trim()) keep(key);
    touch();
  };

  // Restored after mounting, so the server and the first frame show the same field.
  onMount(() => restore(input.key()));
  createEffect(
    on(
      input.key,
      (key, previous) => {
        restore(key);
        if (previous && previous !== NEW_DRAFT && session(previous).dirty) void save(previous);
      },
      { defer: true },
    ),
  );
  createEffect(() => {
    const key = input.key();
    if (chat.draft() && chat.uncertainSubmissions()[key] === undefined) untrack(() => follow(key));
  });
  createEffect(() => {
    const key = input.key();
    input.message(field(key));
    if (key === NEW_DRAFT || !input.online() || chat.hasEnded(key) || chat.uncertainSubmissions()[key] !== undefined) return;
    if (!session(key).dirty || session(key).conflict) return;
    const timer = window.setTimeout(() => session(key).dirty && void save(key), SAVE_AFTER_MS);
    onCleanup(() => window.clearTimeout(timer));
  });

  return {
    field: () => field(input.key()),
    fieldOf: field,
    fields: () => Object.entries(fields()),
    edit,
    save,
    /**
     * Sends what this chat's field held, after its saves. However long that waits, the stored text stays until the
     * message takes it. The caller keeps the message on this device before. False without `send`: another device stored a
     * text meanwhile, which then comes into the field.
     */
    sending: <Message extends object>(
      key: string,
      message: Message,
      send: (message: Message & { expectedDraftRevision: number }) => Promise<boolean>,
    ) => {
      emptied.add(key);
      edit(key, { quotes: [] }, true);
      const take = holdComposerText(session(key), message);
      return exclusively(key, async () => {
        const taken = take();
        return taken ? send(taken.input) : false;
      });
    },
    /**
     * Saves the field and lets the server put `text` behind exactly what that save stored. What the field got meanwhile
     * stays in front of it. False: it is not in the draft, such as after a newer text of another device.
     */
    inserting: async (
      key: string,
      text: string,
      insert: (stored: {
        content: AiConversationDraft["content"];
        revision: number;
      }) => Promise<{ disposition: string; draft: AiConversationDraft | null }>,
    ) =>
      (await loaded(key)) &&
      exclusively(key, async (local) => {
        const stored = await store(key, local);
        const result = stored && (await insert(stored));
        if (result?.draft) {
          if (local.dirty) {
            edit(key, restoreIntoDraft(field(key), { ...EMPTY, text }));
            local.baseRevision = result.draft.revision;
          }
          chat.knowDraft(key, result.draft);
        } else if (result) await chat.loadDraft(key);
        return result?.disposition === "applied";
      }),
    /**
     * Takes a message that this device still keeps out of the stored draft, by saving the field as it is now. A text that
     * another device stored since stays. False: nobody knows what is stored.
     */
    withdraw: async (key: string) => {
      // An earlier save may have arrived without its answer.
      if (!(await exclusively(key, () => chat.loadDraft(key)))) return false;
      const local = session(key);
      const settled = () => !local.dirty || local.conflict;
      return settled() || Boolean(await save(key)) || settled();
    },
    /** The start's words are on their way into a new chat. This device keeps them until `taken`, or until the field has them back. */
    starting: (field: typeof starting = EMPTY) => {
      starting = field;
      if (field.text || field.attachments.length) keep(NEW_DRAFT);
    },
    /** The field's content is somewhere else for good. What the person wrote since then stays. */
    taken: (key: string) => {
      if (key === NEW_DRAFT) starting = EMPTY;
      if (!isEmpty(field(key))) return keep(key);
      session(key).dirty = false;
      forget(key);
    },
    /** The person no longer wants what the field holds. */
    discard: (key: string) => {
      setField(key, EMPTY);
      session(key).dirty = false;
      forget(key);
      touch();
    },
    /** A new chat takes the text along that was written before it existed. */
    move: (from: string, to: string) => {
      restored.add(to);
      edit(to, field(from));
      setField(from, EMPTY);
      forget(from);
    },
    /** The newer stored text, while the field holds another one. */
    conflict: (): { saved: AiConversationDraft | null } | null => (
      version(), session(input.key()).conflict ? { saved: chat.draftOf(input.key()) } : null
    ),
    keepLocal: async () => {
      const key = input.key();
      const saved = chat.draftOf(key);
      const local = session(key);
      if (saved) local.baseRevision = saved.revision;
      local.conflict = false;
      touch();
      await save(key);
    },
    useSaved: () => {
      const saved = chat.draftOf(input.key());
      if (saved) hydrate(input.key(), saved);
    },
  };
};
