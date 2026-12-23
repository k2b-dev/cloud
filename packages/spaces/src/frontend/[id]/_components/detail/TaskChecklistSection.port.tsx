import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { Button, Check, Field, Input, Popover, useToast } from "@k2b/ui/v2";
import { createEffect, createSignal, For, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { SpaceTaskChecklistEntry } from "@/contracts";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";

type Props = {
  spaceId: string;
  itemId: string;
  entries: SpaceTaskChecklistEntry[];
  canWrite: boolean;
  onChanged: () => void;
};

/** Keep a new subtask in place across live updates until the writer saves or cancels it. */
export default function TaskChecklistSection(props: Props) {
  const t = useSpaceMessages();
  const toast = useToast();
  const [entries, setEntries] = createSignal([...props.entries]);
  const [newLabel, setNewLabel] = createSignal("");
  const [adding, setAdding] = createSignal(false);
  let trigger: HTMLElement | undefined;
  const closeAdding = () => {
    setAdding(false);
    setNewLabel("");
    trigger?.focus();
  };
  let currentItemId = props.itemId;

  createEffect(() => {
    const snapshot = { itemId: props.itemId, entries: props.entries };
    setEntries([...snapshot.entries]);
    if (snapshot.itemId !== currentItemId) {
      currentItemId = snapshot.itemId;
      setAdding(false);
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
      setEntries((current) => [...current, entry]);
      closeAdding();
      props.onChanged();
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });

  const updateEntry = mutations.create<SpaceTaskChecklistEntry, { id: string; label?: string; completed?: boolean }>({
    mutation: async ({ id, ...json }) => {
      const response = await apiClient[":id"].items[":itemId"].checklist[":entryId"].$patch({
        param: { id: props.spaceId, itemId: props.itemId, entryId: id },
        json,
      });
      if (!response.ok) throw new Error(await readResponseError(response, t.checklistUpdateFailed));
      return response.json();
    },
    onSuccess: (entry) => {
      setEntries((current) => current.map((candidate) => (candidate.id === entry.id ? entry : candidate)));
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

  const commitLabel = (entry: SpaceTaskChecklistEntry, value: string) => {
    const label = value.trim();
    if (!label || label === entry.label) return;
    updateEntry.mutate({ id: entry.id, label });
  };
  const add = (value: string) => {
    const label = value.trim();
    if (label && !createEntry.loading()) createEntry.mutate(label);
  };
  const busy = () => updateEntry.loading() || deleteEntry.loading();
  const [draft, setDraft] = createSignal<Record<string, string>>({});
  const done = () => entries().filter((entry) => entry.completed).length;

  return (
    <section class="it-sec" data-port="" aria-label={t.checklist}>
      <h3 class="it-sh">
        {t.checklist}
        <Show when={entries().length > 0}>
          <em>{t.checklistProgress({ done: done(), total: entries().length })}</em>
        </Show>
        <Show when={props.canWrite}>
          <span class="it-sh-act">
            <Button
              variant="ghost"
              icon={adding() ? "x" : "plus"}
              label={adding() ? t.cancel : t.addChecklistEntry}
              disabled={createEntry.loading()}
              onClick={(event) => {
                trigger = event.currentTarget;
                if (adding()) closeAdding();
                else setAdding(true);
              }}
            />
          </span>
        </Show>
      </h3>
      <Show when={entries().length > 0 || props.canWrite} fallback={<p class="it-quiet">{t.noChecklistEntries}</p>}>
        <For each={entries()}>
          {(entry) => (
            // The box leads and carries the subtask's own words (mockup v6): one label, its state says done or open.
            <div class="it-drow it-chk" classList={{ "it-on": entry.completed }}>
              <Check
                label={entry.label}
                checked={entry.completed}
                disabled={!props.canWrite || busy()}
                onChange={(completed) => updateEntry.mutate({ id: entry.id, completed })}
              />
              <Show when={props.canWrite}>
                <span class="it-end">
                  <Popover
                    variant="ghost"
                    icon="pencil"
                    label={t.checklistEntryLabel}
                    title={t.checklistEntryLabel}
                    content={
                      <>
                        <Field label={t.checklistEntryLabel} name={`checklist-${entry.id}`}>
                          <Input
                            value={draft()[entry.id] ?? entry.label}
                            disabled={busy()}
                            onInput={(value) => setDraft((current) => ({ ...current, [entry.id]: value }))}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" && !isComposingKey(event)) commitLabel(entry, draft()[entry.id] ?? entry.label);
                            }}
                          />
                        </Field>
                        <Bar
                          end={
                            <>
                              <Button icon="trash" danger disabled={busy()} onClick={() => deleteEntry.mutate(entry.id)}>
                                {t.deleteChecklistEntry({ label: entry.label })}
                              </Button>
                              <Button busy={updateEntry.loading()} onClick={() => commitLabel(entry, draft()[entry.id] ?? entry.label)}>
                                {t.save}
                              </Button>
                            </>
                          }
                        />
                      </Field>
                    }
                    foot={
                      <>
                        <Button
                          icon="trash"
                          danger
                          label={t.deleteChecklistEntry({ label: entry.label })}
                          disabled={busy()}
                          onClick={() => deleteEntry.mutate(entry.id)}
                        />
                        <Button
                          variant="primary"
                          busy={updateEntry.loading()}
                          onClick={() => commitLabel(entry, draft()[entry.id] ?? entry.label)}
                        >
                          {t.save}
                        </Button>
                      </>
                    }
                  />
                </span>
              </Show>
            </div>
          )}
        </For>
        <Show when={props.canWrite && adding()}>
          <div class="it-add">
            <Input
              ref={(input) => queueMicrotask(() => input.focus())}
              label={t.addChecklistEntry}
              name="checklist-new"
              value={newLabel()}
              placeholder={t.addChecklistEntry}
              disabled={createEntry.loading()}
              onInput={setNewLabel}
              onKeyDown={(event) => {
                if (isComposingKey(event)) return;
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  closeAdding();
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  add(newLabel());
                }
              }}
            />
            <Button
              variant="ghost"
              icon="check"
              label={t.save}
              busy={createEntry.loading()}
              disabled={!newLabel().trim()}
              onClick={() => add(newLabel())}
            />
          </div>
        </Show>
      </Show>
    </section>
  );
}
