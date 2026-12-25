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
 * Tells the person about a text that a page left and that the server does not have. Nobody read the answer to a save
 * whose page was gone, so this claims only what is certain:
 *
 * | The item has | It means |
 * | --- | --- |
 * | the text of the person | saved |
 * | the text from before the change | the save did not arrive, once it had time to |
 * | any other text | nobody knows: refused, or saved and changed since. The newer text stays, without a word |
 *
 * Only a text that the server surely does not have, because the page saw it refused or never sent it, is told in the
 * last case too. The item gets a text it lacks back as an unsaved one, with its usual notice; a toast leads to an item
 * that is not open. Until the text is saved or discarded, every Space page says so again. Returns the key of the text
 * that came back last, for a field that is already on the screen.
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
  /** `before`: the text from before the change, if it still stands there. */
  const tell = async (key: string, left: KeptText, before: { text: string | null } | undefined) => {
    const [field, id] = key.split(":");
    if (field === "subtask" && id && left.text !== null)
      // Subtasks have no notice that names a newer text, so nothing offers to replace one.
      return before ? subtasks.tell({ ...left, text: left.text, entryId: id }, t.leftUnconfirmed) : drafts.settled(key, left.text);
    // The notice compares with the text on the page, and a page from the browser's memory shows an older one.
    if (openItem() === left.itemId) await invalidateSpacesData(["detail"], null, left.itemId).catch(() => undefined);
    if (disposed) return;
    // What the person has typed here since is newer; it stays.
    if (!drafts.has(key)) {
      const base = before ? before.text : left.base;
      drafts.set(key, left.text ?? "");
      if (base !== null) drafts.set(`base:${key}`, base);
      setRestored(key);
      if (openItem() === left.itemId) return;
    }
    const reason = before ? t.leftUnconfirmed : field === "title" ? t.titleChanged : t.descriptionChanged;
    toast(t.textNotSaved({ title: left.itemTitle, message: reason }), {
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
      if (left.sentAt !== null) return;
      const message = await readResponseError(response, t.loadItemFailed);
      toast(t.textNotSaved({ title: left.itemTitle, message }), { status: "bad" });
      return;
    }
    if (!response.ok) return;
    const now = savedNow(key, await response.json());
    if (disposed) return;
    if (now === left.text) return drafts.settled(key, left.text);
    const before = now !== undefined && [left.base, ...left.earlier].includes(now) ? { text: now } : undefined;
    if (left.sentAt === null) return tell(key, left, before);
    const rest = left.sentAt + ON_ITS_WAY_MS - asked;
    if (rest <= 0) return before ? tell(key, left, before) : drafts.settled(key, left.text);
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
