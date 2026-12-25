import { useToast } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount } from "solid-js";
import { apiClient } from "@/api/client";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import { invalidateSpacesData } from "../workspace/workspace-events";
import type { SpaceItemDetail } from "../workspace/workspace-types";
import { ItemDrafts, type KeptText } from "./item-drafts";
import { useSubtaskWords } from "./use-subtask-words";

/** How long a save can still be on its way after its page is gone. */
const ON_ITS_WAY_MS = 30_000;

/**
 * Tells the person about a text that a page left without an answer. Nobody knows what the server did with it, so this
 * only compares, and never concludes:
 *
 * | The item has | It does |
 * | --- | --- |
 * | the words of the person | forgets the kept text |
 * | anything else, once the save had its time | tells the person, and still has the text |
 * | nothing the person can open any more | tells the person once; there is no place left for the text |
 *
 * "Was not saved" is said only of a text that its page saw refused or never sent. The item gets the text back over the
 * one that stands there now, with a notice that names that one; a toast leads to an item that is not open. Until the
 * text is saved or discarded, every Space page says so again. The words of a subtask wait in the toast. Returns the key
 * of the text that came back last, for a field that is already on the screen.
 */
export const useLeftTexts = (drafts: ItemDrafts, openItem: () => string | undefined) => {
  const t = useSpaceMessages();
  const toast = useToast();
  const subtasks = useSubtaskWords(drafts);
  const [restored, setRestored] = createSignal<string | undefined>(undefined, { equals: false });
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let disposed = false;

  const savedNow = (key: string, detail: SpaceItemDetail) => {
    const [field, id] = key.split(":");
    if (field === "subtask") return detail.checklist.find((entry) => entry.id === id)?.label;
    return field === "title" ? detail.item.title : detail.item.description;
  };
  /** `now`: what stands there instead; `undefined` for a subtask that is gone. */
  const tell = async (key: string, left: KeptText, now: string | null | undefined) => {
    const [field, id] = key.split(":");
    if (field === "subtask" && id && left.text !== null)
      return subtasks.tellLeft({ ...left, text: left.text, entryId: id }, now ?? undefined);
    // The notice names the text on the page, and a page from the browser's memory shows an older one.
    if (openItem() === left.itemId) await invalidateSpacesData(["detail"], null, left.itemId).catch(() => undefined);
    if (disposed) return;
    const unconfirmed = left.sentAt !== null;
    // What the person has typed here since is newer; it stays.
    if (!drafts.has(key)) {
      // Another text than the one before a refused change is named as someone else's, by the difference to `base`.
      const base = unconfirmed ? now : left.base;
      drafts.set(key, left.text ?? "");
      if (typeof base === "string") drafts.set(`base:${key}`, base);
      if (unconfirmed) drafts.unconfirmed.add(key);
      setRestored(key);
      if (openItem() === left.itemId) return;
    }
    const changed = field === "title" ? t.titleChanged : t.descriptionChanged;
    const message = now === left.base ? t.leftUnsaved : changed;
    toast(unconfirmed ? t.textLeft({ title: left.itemTitle, message: t.leftOther }) : t.textNotSaved({ title: left.itemTitle, message }), {
      status: "bad",
      action: { label: t.openItem, href: `/app/spaces/${left.spaceId}?item=${left.itemId}` },
    });
  };
  const look = async (key: string, left: KeptText) => {
    const param = { id: left.spaceId, itemId: left.itemId };
    // On the way back the browser answers from its memory, with the item as it was before the save.
    const init = { cache: "no-store" } as const;
    const asked = Date.now();
    const response = await apiClient[":id"].items[":itemId"].detail.$get({ param, query: {} }, { init }).catch(() => undefined);
    // Without an answer the text stays kept, and the next Space page looks again.
    if (!response || disposed) return;
    if (response.status === 403 || response.status === 404) {
      drafts.settled(key, left.text);
      const say = left.sentAt === null ? t.textNotSaved : t.textLeft;
      const message = await readResponseError(response, t.loadItemFailed);
      toast(say({ title: left.itemTitle, message }), { status: "bad", keep: true });
      return;
    }
    if (!response.ok) return;
    const now = savedNow(key, await response.json());
    if (disposed) return;
    if (now === left.text) return drafts.settled(key, left.text);
    const rest = left.sentAt === null ? 0 : left.sentAt + ON_ITS_WAY_MS - asked;
    if (rest <= 0) return tell(key, left, now);
    const timer = setTimeout(
      () => {
        timers.delete(timer);
        const still = drafts.left().find(([name, text]) => name === key && text.text === left.text);
        if (still) void look(...still);
      },
      // A clock that was set back must not hold the text for longer.
      Math.min(rest, ON_ITS_WAY_MS),
    );
    timers.add(timer);
  };
  onMount(() => {
    const lookAtAll = () => {
      for (const [key, left] of drafts.left()) void look(key, left);
    };
    const back = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      ItemDrafts.restored();
      lookAtAll();
    };
    lookAtAll();
    window.addEventListener("pageshow", back);
    onCleanup(() => window.removeEventListener("pageshow", back));
  });
  onCleanup(() => {
    disposed = true;
    for (const timer of timers) clearTimeout(timer);
  });
  return restored;
};
