import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation as mutations, optimistic } from "@k2b/stdlib/solid";
import { Button, Input, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { SpaceTaskChecklistEntry } from "@/contracts";
import { createRetryToasts } from "../../../lib/feedback";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import Tick from "./Tick.port";
import { createTypedChange } from "./typed-change";
import { type SubtaskWords, useSubtaskWords } from "./use-subtask-words";

type Props = {
  spaceId: string;
  itemId: string;
  /** The item's name, for new words that fail after the item was closed. */
  itemTitle: string;
  entries: SpaceTaskChecklistEntry[];
  canWrite: boolean;
  /** The row for a new subtask is open; the button that opens it stands with the other ways to add something. */
  adding: boolean;
  onAdding: (adding: boolean) => void;
  /** The last subtask was deleted, and its row left with the focus. */
  onEmptied: () => void;
  onChanged: () => void;
};

/**
 * The subtasks, each edited where it is read, and a row for a new one that stays open for the next until the writer
 * leaves it. Without subtasks nothing shows until someone adds the first. What is typed stays across live updates.
 */
export default function TaskChecklistSection(props: Props) {
  const t = useSpaceMessages();
  const toast = useToast();
  const retryToast = createRetryToasts(toast);
  const [entries, setEntries] = createSignal([...props.entries]);
  const [newLabel, setNewLabel] = createSignal("");
  /** The words of a subtask while someone edits them; the saved ones otherwise. */
  const [draft, setDraft] = createSignal<Record<string, string>>({});
  // A tick or new words show at once and fall back with a reason and a retry when the server refuses them.
  const updates = optimistic.create<SpaceTaskChecklistEntry>({
    key: (shown) => shown.id,
    onError: (error, failure) => retryToast(error.message, () => void failure.retry()),
  });
  const onChanged = props.onChanged;
  const tick = (id: string, completed: boolean) => {
    const target = { id: props.spaceId, itemId: props.itemId, entryId: id };
    updates.change(id, { completed }, async () => {
      const response = await apiClient[":id"].items[":itemId"].checklist[":entryId"].$patch({ param: target, json: { completed } });
      if (!response.ok) throw new Error(await readResponseError(response, t.checklistUpdateFailed));
      const saved = await response.json();
      onChanged();
      return { completed: saved.completed };
    });
  };
  const subtasks = useSubtaskWords();
  let closed = false;
  onCleanup(() => {
    closed = true;
  });
  const typed = createTypedChange<SubtaskWords>((words, leaving) => {
    const current = entry(words.entryId)?.label ?? words.saved;
    forget(words.entryId);
    const next = { ...words, text: words.text.trim() };
    // Empty words are no subtask, so the saved ones come back. Words that say what they said before the change change
    // nothing, also when someone else gave the subtask other words meanwhile.
    if (!next.text || next.text === next.saved || next.text === current) return;
    // The page may be gone before a tick on its way is answered, so these words do not queue behind it.
    if (leaving === "gone") return void subtasks.sendOrTell(next);
    const turn = subtasks.wait(next);
    updates.change(next.entryId, { label: next.text }, async () => {
      if (!turn()) return;
      try {
        const saved = await subtasks.send(next);
        onChanged();
        return { label: saved.label };
      } catch (error) {
        if (!closed || !(error instanceof Error)) throw error;
        subtasks.tell(next, error.message);
      }
    });
  });

  // Rows follow the subtask, not its data: a live update keeps the field, its focus and what is typed.
  const ids = createMemo(() => entries().map((entry) => entry.id), undefined, {
    equals: (left, right) => left.length === right.length && left.every((id, index) => id === right[index]),
  });
  const shown = createMemo(() => updates.apply(entries()));
  const entry = (id: string) => shown().find((candidate) => candidate.id === id);
  let input: HTMLElement | undefined;
  const closeAdding = () => {
    setNewLabel("");
    props.onAdding(false);
    requestAnimationFrame(() => list?.querySelector<HTMLElement>(".it-sh-act button")?.focus({ preventScroll: true }));
  };
  let currentItemId = props.itemId;

  createEffect(() => {
    const snapshot = { itemId: props.itemId, entries: props.entries };
    setEntries([...snapshot.entries]);
    if (snapshot.itemId !== currentItemId) {
      typed.settle();
      currentItemId = snapshot.itemId;
      setDraft({});
      setNewLabel("");
    }
  });

  const createEntry = mutations.create<SpaceTaskChecklistEntry, string>({
    mutation: async (label) => {
      const response = await apiClient[":id"].items[":itemId"].checklist.$post({
        param: { id: props.spaceId, itemId: props.itemId },
        json: { label },
      });
      if (!response.ok) throw new Error(await readResponseError(response, t.checklistCreateFailed));
      return response.json();
    },
    onSuccess: (entry) => {
      setEntries((current) => (current.some((known) => known.id === entry.id) ? current : [...current, entry]));
      // Ready for the next one: what was typed since stays.
      if (newLabel().trim() === entry.label) setNewLabel("");
      input?.focus({ preventScroll: true });
      props.onChanged();
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });

  const deleteEntry = mutations.create<string, string>({
    mutation: async (id) => {
      const response = await apiClient[":id"].items[":itemId"].checklist[":entryId"].$delete({
        param: { id: props.spaceId, itemId: props.itemId, entryId: id },
      });
      if (!response.ok) throw new Error(await readResponseError(response, t.checklistDeleteFailed));
      return id;
    },
    onSuccess: (id) => {
      setEntries((current) => current.filter((entry) => entry.id !== id));
      props.onChanged();
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });

  const forget = (id: string) => setDraft(({ [id]: _, ...rest }) => rest);
  /** What the subtask said when the change in its field began. */
  let startedFrom = "";
  const change = (id: string, text: string) => {
    if (draft()[id] === undefined) startedFrom = entry(id)?.label ?? "";
    setDraft((current) => ({ ...current, [id]: text }));
    // Taken back by hand: the browser reports no change when the focus leaves, so nothing else would end this one.
    if (text === startedFrom) return typed.drop();
    typed.hold({ spaceId: props.spaceId, itemId: props.itemId, itemTitle: props.itemTitle, entryId: id, text, saved: startedFrom });
  };
  const add = () => {
    const label = newLabel().trim();
    if (label && !createEntry.loading()) createEntry.mutate(label);
  };
  const done = () => shown().filter((entry) => entry.completed).length;
  let list: HTMLElement | undefined;
  const remove = (id: string) => {
    const boxes = () => [...(list?.querySelectorAll<HTMLElement>(".it-crow input") ?? [])];
    const place = entries().findIndex((entry) => entry.id === id);
    void deleteEntry.mutate(id).then((outcome) => {
      if (outcome !== "success") return;
      // The row leaves with its button: the focus goes on at the subtask now in its place.
      const left = boxes();
      if (left.length) (left[place] ?? left.at(-1))?.focus({ preventScroll: true });
      else if (!props.adding) props.onEmptied();
    });
  };

  return (
    <Show when={entries().length > 0 || props.adding}>
      <section ref={list} class="it-sec" data-port="" aria-label={t.checklist}>
        <h3 class="it-sh">
          {t.checklist}
          <Show when={entries().length > 0}>
            <em>{t.checklistProgress({ done: done(), total: entries().length })}</em>
          </Show>
          <Show when={props.canWrite && entries().length > 0}>
            <span class="it-sh-act">
              <Button variant="ghost" icon="plus" label={t.addChecklistEntry} onClick={() => props.onAdding(true)} />
            </span>
          </Show>
        </h3>
        <For each={ids()}>
          {(id) => (
            // The box leads and carries the subtask's own words; its state says done or open.
            <div class="it-crow" classList={{ "it-on": !!entry(id)?.completed }}>
              <Tick
                size="row"
                label={entry(id)?.label ?? ""}
                checked={!!entry(id)?.completed}
                disabled={!props.canWrite}
                onChange={(completed) => tick(id, completed)}
              />
              <Show when={props.canWrite} fallback={<span class="it-cwords">{entry(id)?.label}</span>}>
                <span
                  class="it-cfield"
                  // Words that were taken back give way to the ones that stand there by now.
                  onFocusOut={() => {
                    if (draft()[id] === startedFrom) forget(id);
                  }}
                >
                  <Input
                    variant="subtle"
                    multiline
                    rows={1}
                    label={t.checklistEntryLabel}
                    value={draft()[id] ?? entry(id)?.label ?? ""}
                    onInput={(value) => change(id, value)}
                    // Enter or leaving the field saves.
                    onCommit={typed.left}
                    onKeyDown={(event) => {
                      if (isComposingKey(event)) return;
                      if (event.key === "Enter") {
                        event.preventDefault();
                        if (event.currentTarget instanceof HTMLElement) event.currentTarget.blur();
                      } else if (event.key === "Escape" && draft()[id] !== undefined) {
                        event.preventDefault();
                        event.stopPropagation();
                        typed.drop();
                        forget(id);
                      }
                    }}
                  />
                </span>
                <span class="it-rowx">
                  <Button
                    danger
                    variant="ghost"
                    icon="x"
                    label={t.deleteChecklistEntry({ label: entry(id)?.label ?? "" })}
                    disabled={deleteEntry.loading()}
                    onClick={() => remove(id)}
                  />
                </span>
              </Show>
            </div>
          )}
        </For>
        <Show when={props.canWrite && props.adding}>
          <div class="it-crow it-cnew">
            <span class="it-tick" aria-hidden="true">
              <span class="it-tick-blank" />
            </span>
            <span class="it-cfield">
              <Input
                ref={(element) => {
                  input = element;
                  queueMicrotask(() => element.focus());
                }}
                label={t.addChecklistEntry}
                name="checklist-new"
                value={newLabel()}
                placeholder={t.addChecklistEntry}
                onInput={setNewLabel}
                onKeyDown={(event) => {
                  if (isComposingKey(event)) return;
                  if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    closeAdding();
                  } else if (event.key === "Enter") {
                    event.preventDefault();
                    if (newLabel().trim()) add();
                    else closeAdding();
                  }
                }}
              />
            </span>
            <Button variant="ghost" icon="check" label={t.save} busy={createEntry.loading()} disabled={!newLabel().trim()} onClick={add} />
            <Button variant="ghost" icon="x" label={t.cancel} onClick={closeAdding} />
          </div>
        </Show>
      </section>
    </Show>
  );
}
