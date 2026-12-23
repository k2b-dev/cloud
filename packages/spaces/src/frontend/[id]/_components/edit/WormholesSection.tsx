import { mutation as mutations, query } from "@k2b/stdlib/solid";
import {
  Button,
  ColorInput,
  Combobox,
  confirm,
  Dialog,
  Empty,
  Failed,
  Field,
  Illustration,
  Loading,
  type LookupLoad,
  Menu,
  Notice,
  Row,
  Select,
  useToast,
} from "@k2b/ui/v2";
import type { LookupItem } from "@k2b/ui/v2/list-query";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { SpaceWormhole, SpaceWormholeDestination } from "@/contracts";
import { SPACE_SWATCHES } from "../../../_components/space-colors";
import { SPACE_MARK_ICON } from "../../../_components/space-mark";
import { useSpaceMessages } from "../../messages";
import { subscribeToSpacesDataInvalidation } from "../workspace/workspace-events";
import { PortSection } from "./settings-port";
import { readErrorMessage } from "./utils";

type FormValue = { targetColumnId: string; color: string };

const destinationItem = (destination: { spaceId: string; spaceName: string; spaceColor: string }): LookupItem => ({
  value: destination.spaceId,
  label: destination.spaceName,
  face: { mark: { icon: SPACE_MARK_ICON, color: destination.spaceColor } },
});

function WormholeForm(props: {
  /** The Space the wormhole leaves from. */
  spaceId: string;
  /** The first destinations by name; the Space field finds the others on the server. */
  destinations: SpaceWormholeDestination[];
  initial?: SpaceWormhole;
  isNew: boolean;
  onCancel: () => void;
  /** Saves and closes the form. The mutation belongs to this form: Retry sends its fields as they are then. */
  onSave: (value: FormValue, signal: AbortSignal, unchanged: () => boolean) => Promise<void>;
}) {
  const m = useSpaceMessages();
  const initialTarget = props.initial?.target;
  const [targetSpaceId, setTargetSpaceId] = createSignal(initialTarget?.spaceId ?? props.destinations[0]?.spaceId ?? "");
  const [targetColumnId, setTargetColumnId] = createSignal(initialTarget?.columnId ?? "");
  const [color, setColor] = createSignal(props.initial?.color ?? "#6366f1");
  // Every destination a read brought, with its columns: the first page, the searches, an edited wormhole's own.
  const [found, setFound] = createSignal<ReadonlyMap<string, SpaceWormholeDestination>>(
    new Map(props.destinations.map((destination) => [destination.spaceId, destination])),
  );
  const read = async (query: { q?: string; space?: string; limit?: string }, signal: AbortSignal) => {
    const response = await apiClient[":id"]["wormhole-destinations"].$get({ param: { id: props.spaceId }, query }, { init: { signal } });
    if (!response.ok) throw new Error(await readErrorMessage(response, m.loadDestinationsFailed));
    const list = await response.json();
    setFound((before) => new Map([...before, ...list.map((destination) => [destination.spaceId, destination] as const)]));
    return list;
  };
  const load: LookupLoad = async (words, { signal, limit }) => ({
    items: (await read({ ...(words ? { q: words } : {}), limit: String(limit) }, signal)).map(destinationItem),
  });
  // An edited wormhole may lead beyond the first destinations, which the page brought: its Space and columns are read
  // once, when its edit opens.
  const target = query.create<string, SpaceWormholeDestination[]>({
    source: () => initialTarget?.spaceId ?? "",
    enabled: () => Boolean(initialTarget) && !props.destinations.some((entry) => entry.spaceId === initialTarget?.spaceId),
    load: (spaceId, { abortSignal }) => read({ space: spaceId }, abortSignal),
  });
  const selectedDestination = createMemo(() => found().get(targetSpaceId()));
  const columns = createMemo(() => selectedDestination()?.columns ?? []);
  // The Space field's text: the chosen Space's name, or what a person types to find another one. Only a suggestion
  // changes the destination; a field a person emptied or typed in saves nothing until they choose one.
  const [spaceText, setSpaceText] = createSignal(initialTarget?.spaceName ?? props.destinations[0]?.spaceName ?? "");
  const selectedColumnId = () => (spaceText() === selectedDestination()?.spaceName ? targetColumnId() || columns()[0]?.id || "" : "");

  const changeTargetSpace = (spaceId: string) => {
    setTargetSpaceId(spaceId);
    setTargetColumnId(found().get(spaceId)?.columns[0]?.id ?? "");
  };

  const saving = mutations.create({
    mutation: async (_: void, { abortSignal }) => {
      const value = { targetColumnId: selectedColumnId(), color: color() };
      await props.onSave(value, abortSignal, () => selectedColumnId() === value.targetColumnId && color() === value.color);
    },
  });
  const submit = () => {
    if (!saving.loading() && selectedColumnId()) void saving.mutate();
  };

  return (
    <Dialog
      title={props.isNew ? m.newWormhole : m.editWormhole}
      open
      onOpenChange={(open) => !open && !saving.loading() && props.onCancel()}
      foot={
        <>
          <Button onClick={props.onCancel} disabled={saving.loading()}>
            {m.cancel}
          </Button>
          <Button variant="primary" mutation={saving} failed={(error) => error.message} disabled={!selectedColumnId()} action={submit}>
            {props.isNew ? m.createWormhole : m.save}
          </Button>
        </>
      }
    >
      <Field label={m.destinationSpace} name="wormhole-space" hint={m.destinationSpaceDescription} required>
        <Combobox
          value={spaceText()}
          onChange={(text, item) => {
            setSpaceText(text);
            if (item) changeTargetSpace(item.value);
          }}
          load={load}
          allowCustom={false}
          minChars={0}
          disabled={saving.loading()}
        />
      </Field>
      <Field label={m.destinationStatus} name="wormhole-status" hint={m.destinationStatusDescription} required>
        <Show
          when={!target.error()}
          fallback={<Failed quiet text={`${m.loadDestinationsFailed}.`} onRetry={() => void target.refresh()} />}
        >
          <Select
            value={selectedColumnId()}
            options={columns().map((column) => ({ value: column.id, label: column.name }))}
            onChange={setTargetColumnId}
          />
        </Show>
      </Field>
      <Field label={m.color} name="wormhole-color" hint={m.wormholeColorDescription}>
        <ColorInput value={color()} onChange={setColor} swatches={SPACE_SWATCHES} />
      </Field>
    </Dialog>
  );
}

export function WormholesSection(props: {
  spaceId: string;
  initialWormholes: SpaceWormhole[];
  initialDestinations?: SpaceWormholeDestination[] | null;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const m = useSpaceMessages();
  const toast = useToast();
  const [optimisticOrder, setOptimisticOrder] = createSignal<SpaceWormhole[] | null>(null);
  const [editingId, setEditingId] = createSignal<string | "new" | null>(null);

  createEffect(() => props.onDirtyChange(editingId() !== null));
  onCleanup(() => props.onDirtyChange(false));

  const wormholesQuery = query.create<string, SpaceWormhole[], { cursor: string | null }>({
    source: () => props.spaceId,
    initial: { source: props.spaceId, data: props.initialWormholes },
    load: async (spaceId, ctx) => {
      const response = await apiClient[":id"].wormholes.configured.$get({ param: { id: spaceId } }, { init: { signal: ctx.abortSignal } });
      if (!response.ok) throw new Error(await readErrorMessage(response, m.loadWormholesFailed));
      return response.json();
    },
    subscribe: ({ invalidate }) => subscribeToSpacesDataInvalidation(["wormholes"], invalidate),
  });
  const wormholes = () => optimisticOrder() ?? wormholesQuery.data() ?? props.initialWormholes;
  const readFailed = createMemo<boolean>((failed) => Boolean(wormholesQuery.error()) || (wormholesQuery.refreshing() && failed), false);
  const refreshWormholes = () =>
    void wormholesQuery.invalidate({ cursor: null }).catch(() => toast(m.refreshWormholesFailed, { status: "bad" }));

  const [destinationsRetry, setDestinationsRetry] = createSignal(0);
  const initialDestinations = props.initialDestinations;
  const destinationsQuery = query.create<string, SpaceWormholeDestination[], { cursor: string | null }>({
    source: () => props.spaceId,
    initial: initialDestinations != null ? { source: props.spaceId, data: initialDestinations } : undefined,
    enabled: () => initialDestinations !== null || destinationsRetry() > 0,
    load: async (spaceId, ctx) => {
      const response = await apiClient[":id"]["wormhole-destinations"].$get(
        { param: { id: spaceId }, query: {} },
        { init: { signal: ctx.abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, m.loadDestinationsFailed));
      return response.json();
    },
    subscribe: ({ invalidate }) => subscribeToSpacesDataInvalidation(["wormholes"], invalidate),
  });
  const destinationsReadFailed = createMemo<boolean>(
    (failed) => Boolean(destinationsQuery.error()) || (destinationsQuery.refreshing() && failed),
    false,
  );

  const saveWormhole = async (id: string, json: FormValue, signal: AbortSignal, unchanged: () => boolean) => {
    const route = apiClient[":id"].wormholes;
    const response =
      id === "new"
        ? await route.$post({ param: { id: props.spaceId }, json }, { init: { signal } })
        : await route[":wormholeId"].$patch({ param: { id: props.spaceId, wormholeId: id }, json }, { init: { signal } });
    if (!response.ok) throw new Error(await readErrorMessage(response, id === "new" ? m.createWormholeFailed : m.updateWormholeFailed));
    // an edit made while the save ran stays open, as an edit of the wormhole that was saved
    setEditingId(unchanged() ? null : (await response.json()).id);
    refreshWormholes();
  };

  // Rows come and go with every refresh; a row's deletion belongs to the list, so a row drawn again keeps it.
  const removals = mutations.keyed((wormholeId: string) => ({
    mutation: async (_: void, { abortSignal }) => {
      const response = await apiClient[":id"].wormholes[":wormholeId"].$delete(
        {
          param: { id: props.spaceId, wormholeId },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, m.deleteWormholeFailed));
      if (editingId() === wormholeId) setEditingId(null);
      refreshWormholes();
    },
    onError: (error, _context, run) => toast(error.message, { status: "bad", retry: () => void run.retry() }),
  }));
  const askDelete = async (wormhole: SpaceWormhole) => {
    const removal = removals(wormhole.id);
    if (removal.loading()) return;
    const current = wormholes().find((entry) => entry.id === wormhole.id) ?? wormhole;
    const label = current.target ? `${current.target.spaceName} / ${current.target.columnName}` : m.unavailableDestinationArticle;
    if (
      await confirm({
        title: m.deleteWormhole,
        description: m.deleteWormholeConfirm({ destination: label }),
        confirm: m.delete,
        danger: true,
      })
    )
      await removal.mutate();
  };

  const reorderMutation = mutations.create<void, { ids: string[] }>({
    mutation: async ({ ids }, { abortSignal }) => {
      const response = await apiClient[":id"].wormholes.order.$put(
        {
          param: { id: props.spaceId },
          json: { wormholeIds: ids },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, m.reorderWormholesFailed));
    },
    onSuccess: () => {
      void wormholesQuery
        .invalidate({ cursor: null })
        .catch(() => toast(m.refreshWormholeOrderFailed, { status: "bad" }))
        .finally(() => setOptimisticOrder(null));
    },
    onError: (error) => {
      setOptimisticOrder(null);
      toast(error.message, { status: "bad" });
    },
    onAbort: () => setOptimisticOrder(null),
  });
  let reorderSubmitting = false;

  const move = (index: number, direction: -1 | 1) => {
    if (reorderSubmitting || reorderMutation.loading()) return;
    const nextIndex = index + direction;
    const previous = wormholes();
    if (nextIndex < 0 || nextIndex >= previous.length) return;
    const next = [...previous];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(nextIndex, 0, moved);
    setOptimisticOrder(next);
    reorderSubmitting = true;
    void reorderMutation.mutate({ ids: next.map((wormhole) => wormhole.id) }).finally(() => (reorderSubmitting = false));
  };

  const destinations = () => destinationsQuery.data() ?? [];
  const destinationsFailed = () => destinationsQuery.error() || (initialDestinations === null && destinationsRetry() === 0);
  const retryDestinations = () => {
    setDestinationsRetry((value) => value + 1);
    void destinationsQuery.refresh();
  };

  const editingWormhole = () => {
    const id = editingId();
    return id && id !== "new" ? wormholes().find((wormhole) => wormhole.id === id) : undefined;
  };

  const label = (wormhole: SpaceWormhole) =>
    wormhole.target ? `${wormhole.target.spaceName} / ${wormhole.target.columnName}` : m.unavailableDestination;
  const editable = () => editingId() === null && !destinationsQuery.loading() && destinations().length > 0;
  const destinationsUnread = () => destinationsQuery.data() === undefined && !destinationsQuery.loading() && Boolean(destinationsFailed());
  /** Another try after a failure shows itself where the failure stood; the first read changes nothing in sight. */
  const destinationsRetrying = () => destinationsRetry() > 0 && destinationsQuery.loading();
  const noDestination = () => !destinationsQuery.loading() && destinationsQuery.data() !== undefined && destinations().length === 0;
  return (
    <PortSection
      id="wormholes"
      title={m.destinations}
      description={m.destinationsDescription}
      count={wormholes().length}
      action={{ icon: "plus", disabled: !editable(), onClick: () => setEditingId("new"), label: m.newWormholeAction }}
    >
      <Show when={readFailed()}>
        {/* a read that failed is a band across the section's column */}
        <Notice tone="bad" actions={[{ label: m.retry, icon: "refresh", onClick: () => void wormholesQuery.refresh() }]}>
          {m.wormholesUnavailable}
        </Notice>
      </Show>
      <Show when={destinationsQuery.data() !== undefined && destinationsReadFailed()}>
        <Notice tone="bad" actions={[{ label: m.retry, icon: "refresh", onClick: retryDestinations }]}>
          {m.destinationsUnavailable}
        </Notice>
      </Show>
      {/* Beside wormholes that stay, what is wrong with the destinations is one line. Without any, the section has one
          state in one place: the read failed, there is nowhere to lead to, or nothing is there yet. */}
      <Show when={wormholes().length > 0 && destinationsUnread()}>
        <Failed quiet text={`${m.destinationsUnavailable}.`} onRetry={retryDestinations} />
      </Show>
      <Show when={wormholes().length > 0 && destinationsRetrying()}>
        <Loading rows={1} />
      </Show>
      <Show when={wormholes().length > 0 && noDestination()}>
        <Notice tone="note">{m.noWormholeDestination}</Notice>
      </Show>
      <Show
        when={wormholes().length > 0}
        fallback={
          <Show when={!destinationsUnread()} fallback={<Failed text={`${m.destinationsUnavailable}.`} onRetry={retryDestinations} />}>
            <Show when={!destinationsRetrying()} fallback={<Loading rows={3} lines={2} />}>
              <Empty illustration={<Illustration name="welcome" />} text={noDestination() ? m.noWormholeDestination : m.noWormholes} />
            </Show>
          </Show>
        }
      >
        <For each={wormholes()}>
          {(wormhole, index) => {
            const removal = removals(wormhole.id);
            return (
              <Row
                mark={{ icon: "arrow-bounce", color: wormhole.color }}
                lines={[
                  label(wormhole),
                  wormhole.target
                    ? m.wormholePositionDescription({ position: index() + 1, count: wormholes().length })
                    : m.restoreDestinationAccess,
                ]}
                end={
                  <Menu
                    label={m.moreActionsFor({ label: label(wormhole) })}
                    items={[
                      {
                        label: m.moveUp,
                        icon: "arrow-up",
                        disabled: reorderMutation.loading() || index() === 0,
                        onClick: () => move(index(), -1),
                      },
                      {
                        label: m.moveDown,
                        icon: "arrow-down",
                        disabled: reorderMutation.loading() || index() === wormholes().length - 1,
                        onClick: () => move(index(), 1),
                      },
                      ...(wormhole.target
                        ? [{ label: m.editWormhole, icon: "pencil", disabled: !editable(), onClick: () => setEditingId(wormhole.id) }]
                        : []),
                      {
                        label: m.deleteWormhole,
                        icon: "trash",
                        danger: true,
                        disabled: removal.loading(),
                        onClick: () => void askDelete(wormhole),
                      },
                    ]}
                  />
                }
              />
            );
          }}
        </For>
      </Show>
      <Show when={editingId()}>
        {(id) => (
          <WormholeForm
            spaceId={props.spaceId}
            destinations={destinations()}
            initial={editingWormhole()}
            isNew={id() === "new"}
            onCancel={() => setEditingId(null)}
            onSave={(value, signal, unchanged) => saveWormhole(id(), value, signal, unchanged)}
          />
        )}
      </Show>
    </PortSection>
  );
}
