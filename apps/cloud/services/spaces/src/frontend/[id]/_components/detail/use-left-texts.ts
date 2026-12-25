import { useToast } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount } from "solid-js";
import { apiClient } from "@/api/client";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import { invalidateSpacesData } from "../workspace/workspace-events";
import type { SpaceItemDetail } from "../workspace/workspace-types";
import { ItemDrafts, type LeftText } from "./item-drafts";
import { useSubtaskWords } from "./use-subtask-words";

/** A save that the page before this one sent can still be on its way: how long until its text counts as not saved. */
const SECOND_LOOK_MS = 10_000;

/**
 * Tells the person about a text that a page sent when it was left and never saw saved, such as one that the server
 * refused because someone else had changed it. The item gets the text back as an unsaved one, with its usual notice; a
 * toast leads to an item that is not open. Until the text is saved or discarded, every Space page says so again.
 * Returns the key of the text that came back last, for a field that is already on the screen.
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
  const tell = (key: string, left: LeftText, changed: boolean) => {
    const [field, id] = key.split(":");
    if (field === "subtask" && id && left.text !== null)
      return subtasks.tell({ ...left, text: left.text, entryId: id }, changed ? t.subtaskChanged : t.leftUnconfirmed);
    // What the person has typed here since is newer; it stays.
    if (!drafts.has(key)) {
      drafts.set(key, left.text ?? "");
      if (left.base !== null) drafts.set(`base:${key}`, left.base);
      setRestored(key);
      if (openItem() === left.itemId) {
        // The notice names the text that stands there now; a page from the browser's memory shows an older one.
        if (changed) void invalidateSpacesData(["detail"], null, left.itemId).catch(() => undefined);
        return;
      }
    }
    const reason = !changed ? t.leftUnconfirmed : field === "title" ? t.titleChanged : t.descriptionChanged;
    toast(t.textNotSaved({ title: left.itemTitle, message: reason }), {
      status: "bad",
      action: { label: t.openItem, href: `/app/spaces/${left.spaceId}?item=${left.itemId}` },
    });
  };
  const look = async (key: string, left: LeftText, second = false) => {
    const param = { id: left.spaceId, itemId: left.itemId };
    // On the way back the browser answers from its memory, with the item as it was before the save.
    const init = { cache: "no-store" } as const;
    const response = await apiClient[":id"].items[":itemId"].detail.$get({ param, query: {} }, { init }).catch(() => undefined);
    // Without an answer the text stays kept, and the next Space page looks again.
    if (!response || disposed) return;
    if (response.status === 403 || response.status === 404) {
      drafts.settled(key, left.text);
      const message = await readResponseError(response, t.loadItemFailed);
      toast(t.textNotSaved({ title: left.itemTitle, message }), { status: "bad" });
      return;
    }
    if (!response.ok) return;
    const now = savedNow(key, await response.json());
    if (disposed) return;
    if (now === left.text) return drafts.settled(key, left.text);
    if (now !== left.base || second) return tell(key, left, now !== left.base);
    const timer = setTimeout(() => {
      timers.delete(timer);
      const still = drafts.left().find(([name, text]) => name === key && text.text === left.text);
      if (still) void look(key, left, true);
    }, SECOND_LOOK_MS);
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
