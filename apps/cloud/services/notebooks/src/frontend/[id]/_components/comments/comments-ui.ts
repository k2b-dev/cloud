import { clipboard } from "@k2b/stdlib/browser";
import { announce, personColor, prompts } from "@k2b/ui";
import type { ShowToast } from "@k2b/ui/v2";
import { type Accessor, batch, createMemo, createSignal, untrack } from "solid-js";
import type { Annotation } from "../../../../lib/annotation-contracts";
import { reportUnsent } from "../../../lib/unsent-words";
import { type CommentDraft, type CommentRequest, CommentRequestError, type CommentsStore } from "./comments-store";
import type { commentMessages } from "./messages";

type Words = ReturnType<typeof commentMessages.resolve>["t"];

/** Context the composer takes around a passage, as the server's contract counts it (UTF-16 units). */
export const CONTEXT_LENGTH = 32;
/** The author may change or delete their comment this long after writing it, like a Chat message. */
export const MUTATION_WINDOW_MS = 10 * 60 * 1000;

export type CommentsUi = ReturnType<typeof createCommentsUi>;

/** The words in the field of a reply or of a changed comment, until they are saved; `key` lets a second try find the first. */
type Written = { item: string; body: string; key: string; sending: boolean; failed: boolean };
type WrittenField = "reply" | "edit";

export const isOpen = (item: Annotation) => item.state === "open";

/** Answers that say a comment was not stored. A server error, a lost answer or a missing sign-in leaves it open. */
const REFUSED = new Set([400, 404, 409, 413, 422]);
const refused = (error: unknown) => error instanceof CommentRequestError && REFUSED.has(error.status);

/**
 * What the margin and the editor share: which comment is open or pointed at, the comment being written, the
 * suggestion previewed in the text, and every action with its feedback. The store holds the data.
 */
export const createCommentsUi = (options: {
  store: CommentsStore;
  canWrite: Accessor<boolean>;
  me: { id: string; name: string };
  t: Accessor<Words>;
  /** The note's current text, to take a passage and its context for a new comment. */
  text: () => string;
  /** A link to this note with one comment open, for "Copy link". */
  linkTo: (id: string) => string;
  /** Puts the caret back into the text, at a position of the passage a comment was written for. */
  focusText: (pos: number) => void;
  /** Marks a passage's replacement green for a moment after its suggestion was accepted, before the reload moves it. */
  flash: (id: string, length: number) => void;
  /** The v2 toast of the page, which stands above the comments' sheet, so its undo can be pressed there. */
  toast: ShowToast;
}) => {
  const { store, toast } = options;
  const [chosen, activate] = createSignal<string | null>(null);
  /** The comment whose reply field has the cursor. */
  const [answering, setAnswering] = createSignal<string | null>(null);
  /** The mouse is held down on a comment. Until its release nothing opens, closes, moves or goes, so it hits what it pressed. */
  const [pressed, setPressed] = createSignal(false);
  /** The open comment. The cursor in a comment's field keeps that one open until the person closes it (`close`). */
  const active = createMemo<string | null>((before) => (pressed() ? before : (answering() ?? chosen())), null);
  const answer = (id: string) =>
    batch(() => {
      setAnswering(id);
      activate(id);
    });
  /** The comment opened from its passage or its face: its card stands exactly at its passage until every card is closed. */
  const [pinned, setPinned] = createSignal<string | null>(null);
  const setActive = (id: string | null) =>
    batch(() => {
      if (!id) setPinned(null);
      activate(id);
    });
  /** A person's own wish to close wins over the cursor, so whoever calls this takes the cursor out of the field, too. */
  const close = () =>
    batch(() => {
      setAnswering(null);
      setActive(null);
    });
  const open = (id: string) =>
    batch(() => {
      setPinned(id);
      activate(id);
    });
  const [pointed, setHover] = createSignal<string | null>(null);
  const [reached, setReached] = createSignal<string | null>(null);
  /**
   * The comment pointed at: its passage, its card and its face mark each other. The one reached with the keyboard wins
   * over the mouse, which the browser reports again where it rests whenever something is redrawn below it.
   */
  const hover = () => reached() ?? pointed();
  const leave = (id: string) => setReached((current) => (current === id ? null : current));
  /** The suggestion previewed in the text: a thread's own, or one a reply carries. */
  const [preview, setPreview] = createSignal<{ id: string; replyId?: string } | null>(null);
  const [pending, setDraft] = createSignal<CommentDraft | null>(null);
  const [hidden, setHidden] = createSignal(false);
  const draft = () => (hidden() ? null : pending());
  /** A comment with words or a suggestion that is not saved yet, also while it is put aside. */
  const unsavedDraft = () => {
    const current = pending();
    return !!current && (!!current.body || current.suggestion !== null || current.saving);
  };
  const resumeDraft = () => {
    if (!unsavedDraft()) return false;
    batch(() => {
      setActive(null);
      setHidden(false);
    });
    return true;
  };
  /** Replies and changes being written: a card that closes keeps its words. */
  const [written, setWritten] = createSignal<ReadonlyMap<string, Written>>(new Map());
  const writtenIn = (field: WrittenField, item: Annotation) => written().get(`${field}:${item.id}`);
  const write = (field: WrittenField, item: Annotation, patch: Partial<Written> | null) =>
    setWritten((before) => {
      const [next, name] = [new Map(before), `${field}:${item.id}`];
      if (patch)
        next.set(name, { item: item.id, body: "", key: crypto.randomUUID(), sending: false, failed: false, ...before.get(name), ...patch });
      else next.delete(name);
      return next;
    });
  /** Words in a field of this comment that are not saved yet. One that can no longer change has no field for that. */
  const unsent = (item: Annotation) => {
    const change = writtenIn("edit", item);
    return !!writtenIn("reply", item)?.body.trim() || (!!change && item.canEdit && change.body !== item.body);
  };
  reportUnsent(() => {
    const words = written().size > 0 && untrack(store.items).some(unsent);
    return unsavedDraft() || words;
  });
  const [showResolved, setShowResolved] = createSignal(false);
  const [editing, setEditing] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal<ReadonlySet<string>>(new Set());
  /** Counts each request to show every comment, from the toolbar. */
  const [listRequest, setListRequest] = createSignal(0);
  const myColor = personColor(options.me.name);

  const counts = createMemo(() => {
    const items = store.items();
    const open = items.filter(isOpen).length;
    return { open, resolved: items.length - open };
  });
  const cursorIn = createMemo<string | null>((before) => answering() ?? (pressed() ? before : null), null);
  /** The comments somebody is answering or changing: each keeps its field, also when another person resolves or answers it. */
  const inHand = createMemo(
    () =>
      store
        .items()
        .filter((item) => cursorIn() === item.id || unsent(item) || (editing() === item.id && active() === item.id))
        .map((item) => item.id),
    [],
    { equals: (a, b) => a.join() === b.join() },
  );
  const answered = (id: string) => inHand().includes(id);
  /** The comments the margin and the text show now, in text order. */
  const visible = createMemo(() =>
    store
      .items()
      .filter((item) => isOpen(item) || showResolved() || answered(item.id))
      .sort((a, b) => a.from - b.from || a.to - b.to),
  );
  const byId = (id: string | null) => (id ? store.items().find((item) => item.id === id) : undefined);
  const nameOf = ({ author }: Annotation) => (author.kind === "user" && author.id === options.me.id ? options.t().you : author.name);

  const working = async (id: string, run: () => Promise<void>) => {
    setBusy((previous) => new Set(previous).add(id));
    try {
      await run();
    } finally {
      setBusy((previous) => {
        const next = new Set(previous);
        next.delete(id);
        return next;
      });
    }
  };
  const failed = (error: unknown) =>
    toast(error instanceof CommentRequestError ? error.message : options.t().actionFailed, { status: "bad" });

  const startDraft = (from: number, to: number) => {
    if (!options.canWrite() || to <= from) return false;
    if (resumeDraft()) return true;
    const text = options.text();
    setHidden(false);
    batch(() => {
      setActive(null);
      setEditing(null);
      setDraft({
        id: crypto.randomUUID(),
        from,
        to,
        quote: text.slice(from, to),
        prefix: text.slice(Math.max(0, from - CONTEXT_LENGTH), from),
        suffix: text.slice(to, to + CONTEXT_LENGTH),
        body: "",
        suggestion: null,
        sent: null,
        saving: false,
        failed: false,
      });
    });
    return true;
  };

  const saveDraft = async () => {
    const current = draft();
    if (!current || current.saving || current.to <= current.from) return;
    const suggestion = current.suggestion !== null && current.suggestion !== current.quote ? current.suggestion : null;
    if (!current.body.trim() && suggestion === null) return;
    const wanted: CommentRequest = {
      quote: current.quote,
      prefix: current.prefix,
      suffix: current.suffix,
      offsetHint: current.from,
      body: current.body.trim(),
      suggestion,
      idempotencyKey: crypto.randomUUID(),
    };
    const patch = (values: Partial<CommentDraft>) => setDraft((latest) => (latest?.id === current.id ? { ...latest, ...values } : latest));
    const send = async (request: CommentRequest) => {
      patch({ sent: request });
      try {
        return (await store.create(request)).id;
      } catch (error) {
        if (refused(error)) patch({ sent: null });
        throw error;
      }
    };
    patch({ saving: true, failed: false });
    let created: string;
    try {
      // One draft makes one comment. A save without an answer may have arrived, so it goes out again unchanged, with
      // its own passage and key, and words written since then change that comment. Only a refusal makes it a new save.
      const { sent } = current;
      const arrived = sent
        ? await send(sent).catch((error) => {
            if (refused(error)) return null;
            throw error;
          })
        : null;
      if (sent && arrived && (sent.body !== wanted.body || sent.suggestion !== wanted.suggestion))
        await store.edit(arrived, wanted.body, wanted.suggestion);
      created = arrived ?? (await send(wanted));
    } catch {
      // The text stays in the composer; the button now says "Try again".
      if (pending()?.id !== current.id) return;
      patch({ saving: false, failed: true });
      if (hidden()) toast(options.t().actionFailed, { status: "bad" });
      return;
    }
    // The comment is saved. A list that cannot load says so itself, with its own retry.
    await store.reload().catch(() => undefined);
    if (pending()?.id !== current.id) return;
    batch(() => {
      setDraft(null);
      if (!hidden()) open(created);
    });
  };

  const resolve = (item: Annotation, resolved: boolean) =>
    working(item.id, async () => {
      if (resolved) {
        store.hide(item.id, !showResolved() && !unsent(item));
        if (active() === item.id) setActive(null);
      }
      try {
        await store.resolve(item.id, resolved);
        await store.reload();
        if (resolved) toast(options.t().resolvedToast, { undo: () => void resolve(item, false) });
        else setActive(item.id);
      } catch (error) {
        failed(error);
      } finally {
        store.hide(item.id, false);
      }
    });

  const remove = (item: Annotation) =>
    working(item.id, async () => {
      store.hide(item.id, true);
      if (active() === item.id) setActive(null);
      try {
        await store.remove(item.id);
        await store.reload();
        toast(options.t().deleted, {
          undo: () =>
            void store
              .restore(item.id)
              .then(() => store.reload())
              .catch(failed),
        });
      } catch (error) {
        failed(error);
      } finally {
        store.hide(item.id, false);
      }
    });

  /**
   * Accept and undo are durable operations: an outcome the server could not confirm keeps its operation ID, so trying
   * again finishes that same operation instead of starting a second one. A new ID starts only after a clear answer.
   */
  const operations = new Map<string, string>();
  const operationId = (key: string) => {
    const known = operations.get(key);
    if (known) return known;
    const id = crypto.randomUUID();
    operations.set(key, id);
    return id;
  };
  const uncertain = (error: unknown) => error instanceof CommentRequestError && error.status >= 500;
  /** The toast's own button says "Try again", so its line only names the outcome. */
  const retryToast = (retry: () => void) => toast(options.t().notDone, { status: "bad", retry });

  const undoAccept = (item: Annotation) =>
    working(item.id, async () => {
      const key = `undo:${item.id}`;
      try {
        await store.undoAccept(item.id, operationId(key));
        operations.delete(key);
        await store.reload();
      } catch (error) {
        if (uncertain(error)) return void retryToast(() => void undoAccept(item));
        operations.delete(key);
        if (error instanceof CommentRequestError && error.status === 409) toast(options.t().undoFailed, { status: "bad" });
        else failed(error);
      }
    });

  /** The suggestion a thread or one of its replies carries. */
  const suggestionOf = (item: Annotation, replyId?: string) =>
    (replyId ? item.replies.find((reply) => reply.id === replyId)?.suggestion : item.suggestion) ?? null;

  const accept = (item: Annotation, expectedText?: string, replyId?: string): Promise<void> =>
    working(item.id, async () => {
      setPreview(null);
      const key = `accept:${item.id}:${replyId ?? ""}:${expectedText ?? ""}`;
      try {
        await store.accept(item.id, operationId(key), expectedText, replyId);
        operations.delete(key);
        options.flash(item.id, (suggestionOf(item, replyId) ?? "").length);
        await store.reload();
        if (active() === item.id) setActive(null);
        announce(options.t().accepted);
        toast(options.t().accepted, { undo: () => void undoAccept(item) });
      } catch (error) {
        if (uncertain(error)) return void retryToast(() => void accept(item, expectedText, replyId));
        operations.delete(key);
        const current = error instanceof CommentRequestError ? error.details?.currentText : undefined;
        if (error instanceof CommentRequestError && error.status === 409 && typeof current === "string" && expectedText === undefined) {
          const again = await prompts.confirm(`${options.t().acceptChanged}\n\n„${current}“`, {
            title: options.t().accept,
            confirmText: options.t().acceptCurrent,
          });
          if (again === true) await accept(item, current, replyId);
          return;
        }
        failed(error);
      }
    });

  /** Rejects a suggestion without touching the text; the toast takes it back. */
  const reject = (item: Annotation, replyId?: string, rejected = true): Promise<void> =>
    working(item.id, async () => {
      setPreview(null);
      try {
        await store.reject(item.id, rejected, replyId);
        await store.reload();
        if (rejected) toast(options.t().rejected, { undo: () => void reject(item, replyId, false) });
      } catch (error) {
        failed(error);
      }
    });

  /** Saves the words of a field, which keeps them if that fails. */
  const saveWritten = async (field: WrittenField, item: Annotation, shown: () => boolean) => {
    const words = writtenIn(field, item);
    if (!words?.body.trim() || words.sending) return;
    write(field, item, { sending: true, failed: false });
    try {
      if (field === "reply") await store.reply(item.id, words.body.trim(), words.key);
      else await store.edit(item.id, words.body.trim());
      await store.reload();
      // Words typed while these were on their way are new ones; a reply keeps only them.
      const now = writtenIn(field, item)?.body ?? "";
      const rest =
        now === words.body ? "" : field === "reply" && now.startsWith(words.body) ? now.slice(words.body.length).trimStart() : now;
      write(field, item, rest ? { body: rest, key: crypto.randomUUID(), sending: false } : null);
    } catch (error) {
      write(field, item, { sending: false, failed: true });
      if (!shown()) failed(error);
    }
  };
  const reply = (item: Annotation) => saveWritten("reply", item, () => active() === item.id);
  const edit = async (item: Annotation) => {
    await saveWritten("edit", item, () => editing() === item.id);
    if (!writtenIn("edit", item) && editing() === item.id) setEditing(null);
  };

  const copyLink = async (item: Annotation) => {
    await clipboard.copy(options.linkTo(item.id));
    toast(options.t().linkCopied);
  };

  /** A click on overlapping passages opens the next of them each time. */
  const activateFrom = (ids: string[]) => {
    const current = active();
    const index = current ? ids.indexOf(current) : -1;
    batch(() => {
      setHidden(true);
      const next = ids[(index + 1) % ids.length];
      if (next) open(next);
    });
  };

  return {
    store,
    me: options.me,
    myColor,
    canWrite: options.canWrite,
    t: options.t,
    active,
    setActive,
    close,
    pinned,
    open,
    answered,
    answer,
    /** The cursor has left the field of this comment. */
    leaveField: (id: string) => setAnswering((current) => (current === id ? null : current)),
    pressed,
    setPressed,
    hover,
    setHover,
    /** For a card or a face that gets the focus; `leave` when it loses it or goes. */
    reach: (id: string, element: HTMLElement) => {
      if (element.matches(":focus-visible")) setReached(id);
    },
    leave,
    preview,
    setPreview,
    draft,
    setDraft,
    hideDraft: () => setHidden(true),
    showResolved,
    setShowResolved,
    written: writtenIn,
    write,
    editing,
    setEditing,
    cancelEdit: (item: Annotation) => {
      write("edit", item, null);
      setEditing(null);
    },
    busy,
    counts,
    visible,
    byId,
    nameOf,
    startDraft,
    saveDraft,
    /** Drops the comment being written and returns to its passage. */
    cancelDraft: () => {
      const current = draft();
      setDraft(null);
      if (current) options.focusText(current.to);
    },
    resolve,
    remove,
    accept,
    reject,
    suggestionOf,
    reply,
    edit,
    copyLink,
    activateFrom,
    listRequest,
    requestList: () => {
      if (!resumeDraft()) setListRequest((value) => value + 1);
    },
  };
};
