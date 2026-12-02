import { mutation as mutations, query } from "@k2b/stdlib/solid";
import { Button, ColorInput, confirm, Dialog, Empty, Failed, Field, Loading, Menu, Notice, Row, Select, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { SpaceWormhole, SpaceWormholeDestination } from "@/contracts";
import { SPACE_SWATCHES } from "../../../_components/space-colors";
import { useSpaceMessages } from "../../messages";
import { subscribeToSpacesDataInvalidation } from "../workspace/workspace-events";
import { PortSection } from "./settings-port";
import { readErrorMessage } from "./utils";

type FormValue = { targetColumnId: string; color: string };

function WormholeForm(props: {
  destinations: SpaceWormholeDestination[];
  initial?: SpaceWormhole;
  loading: boolean;
  mutation: import("@k2b/ui/v2").ButtonMutation;
  onCancel: () => void;
  onSave: (value: FormValue) => void;
}) {
  const m = useSpaceMessages();
  const initialTarget = props.initial?.target;
  const [targetSpaceId, setTargetSpaceId] = createSignal(initialTarget?.spaceId ?? props.destinations[0]?.spaceId ?? "");
  const [targetColumnId, setTargetColumnId] = createSignal(initialTarget?.columnId ?? "");
  const [color, setColor] = createSignal(props.initial?.color ?? "#6366f1");
  const selectedDestination = createMemo(() => props.destinations.find((destination) => destination.spaceId === targetSpaceId()));
  const columns = createMemo(() => selectedDestination()?.columns ?? []);
  const selectedColumnId = () => targetColumnId() || columns()[0]?.id || "";

  const changeTargetSpace = (spaceId: string) => {
    setTargetSpaceId(spaceId);
    const destination = props.destinations.find((item) => item.spaceId === spaceId);
    setTargetColumnId(destination?.columns[0]?.id ?? "");
  };

  const submit = () => {
    if (props.loading) return;
    const columnId = selectedColumnId();
    if (!columnId) return;
    props.onSave({ targetColumnId: columnId, color: color() });
  };

  return (
    <Dialog
      title={props.initial ? m.editWormhole : m.newWormhole}
      open
      onOpenChange={(open) => !open && !props.loading && props.onCancel()}
      foot={
        <>
          <Button onClick={props.onCancel} disabled={props.loading}>
            {m.cancel}
          </Button>
          <Button
            variant="primary"
            mutation={props.mutation}
            failed={(error) => error.message}
            disabled={!selectedColumnId()}
            action={submit}
          >
            {props.initial ? m.save : m.createWormhole}
          </Button>
        </>
      }
    >
      <Field label={m.destinationSpace} name="wormhole-space" hint={m.destinationSpaceDescription} required>
        <Select
          value={targetSpaceId()}
          options={props.destinations.map((destination) => ({ value: destination.spaceId, label: destination.spaceName }))}
          onChange={changeTargetSpace}
        />
      </Field>
      <Field label={m.destinationStatus} name="wormhole-status" hint={m.destinationStatusDescription} required>
        <Select
          value={selectedColumnId()}
          options={columns().map((column) => ({ value: column.id, label: column.name }))}
          onChange={setTargetColumnId}
        />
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
        { param: { id: spaceId } },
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

  const createMutation = mutations.create<SpaceWormhole, FormValue>({
    mutation: async (value, { abortSignal }) => {
      const response = await apiClient[":id"].wormholes.$post(
        { param: { id: props.spaceId }, json: value },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, m.createWormholeFailed));
      return response.json();
    },
    onSuccess: () => {
      setEditingId(null);
      refreshWormholes();
    },
  });

  const updateMutation = mutations.create<SpaceWormhole, FormValue & { id: string }>({
    mutation: async ({ id, ...value }, { abortSignal }) => {
      const response = await apiClient[":id"].wormholes[":wormholeId"].$patch(
        {
          param: { id: props.spaceId, wormholeId: id },
          json: value,
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, m.updateWormholeFailed));
      return response.json();
    },
    onSuccess: () => {
      setEditingId(null);
      refreshWormholes();
    },
  });

  const createDeletion = (wormhole: SpaceWormhole) => {
    const remove = mutations.create({
      mutation: async (_: void, { abortSignal }) => {
        const response = await apiClient[":id"].wormholes[":wormholeId"].$delete(
          {
            param: { id: props.spaceId, wormholeId: wormhole.id },
          },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(await readErrorMessage(response, m.deleteWormholeFailed));
        if (editingId() === wormhole.id) setEditingId(null);
        refreshWormholes();
      },
      onError: (error, _context, run) => toast(error.message, { status: "bad", retry: () => void run.retry() }),
    });
    const ask = async () => {
      if (remove.loading()) return;
      const current = wormholes().find((entry) => entry.id === wormhole.id) ?? wormhole;
      const label = current.target ? `${current.target.spaceName} / ${current.target.columnName}` : m.unavailableDestinationArticle;
      if (await confirm({ title: m.deleteWormhole, description: m.deleteWormholeConfirm({ destination: label }), confirm: m.delete }))
        await remove.mutate();
    };
    return { remove, ask };
  };
  const deletions = new Map<string, ReturnType<typeof createDeletion>>();
  const deletionFor = (wormhole: SpaceWormhole) => {
    let deletion = deletions.get(wormhole.id);
    if (!deletion) {
      deletion = createDeletion(wormhole);
      deletions.set(wormhole.id, deletion);
    }
    return deletion;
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
  const formLoading = () => createMutation.loading() || updateMutation.loading();

  const editingWormhole = () => {
    const id = editingId();
    return id && id !== "new" ? wormholes().find((wormhole) => wormhole.id === id) : undefined;
  };

  const label = (wormhole: SpaceWormhole) =>
    wormhole.target ? `${wormhole.target.spaceName} / ${wormhole.target.columnName}` : m.unavailableDestination;
  const editable = () => editingId() === null && !destinationsQuery.loading() && destinations().length > 0;
  return (
    <PortSection
      id="wormholes"
      title={m.destinations}
      description={m.destinationsDescription}
      count={wormholes().length}
      action={
        <Button icon="plus" disabled={!editable()} onClick={() => setEditingId("new")}>
          {m.newWormholeAction}
        </Button>
      }
    >
      <Show when={readFailed()}>
        <div style={{ "margin-inline": "calc(-1 * var(--k2-edge))" }}>
          <Notice inset tone="bad" actions={[{ label: m.retry, icon: "refresh", onClick: () => void wormholesQuery.refresh() }]}>
            {m.wormholesUnavailable}
          </Notice>
        </div>
      </Show>
      <Show when={destinationsQuery.loading()}>
        <Loading rows={1} lines={2} />
      </Show>
      <Show when={destinationsQuery.data() !== undefined && destinationsReadFailed()}>
        <div style={{ "margin-inline": "calc(-1 * var(--k2-edge))" }}>
          <Notice inset tone="bad" actions={[{ label: m.retry, icon: "refresh", onClick: retryDestinations }]}>
            {m.destinationsUnavailable}
          </Notice>
        </div>
      </Show>
      <Show when={destinationsQuery.data() === undefined && !destinationsQuery.loading() && destinationsFailed()}>
        <Failed text={`${m.destinationsUnavailable}. ${m.destinationsUnavailableDescription}`} onRetry={retryDestinations} />
      </Show>
      <Show when={!destinationsQuery.loading() && destinationsQuery.data() !== undefined && destinations().length === 0}>
        <div style={{ "margin-inline": "calc(-1 * var(--k2-edge))" }}>
          <Notice inset tone="note">
            {m.noWormholeDestination}
          </Notice>
        </div>
      </Show>
      <Show when={wormholes().length > 0} fallback={<Empty icon="arrow-bounce" text={m.noWormholes} />}>
        <For each={wormholes()}>
          {(wormhole, index) => {
            const deletion = deletionFor(wormhole);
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
                        disabled: deletion.remove.loading(),
                        onClick: () => void deletion.ask(),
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
            destinations={destinations()}
            initial={editingWormhole()}
            loading={formLoading()}
            mutation={id() === "new" ? createMutation : updateMutation}
            onCancel={() => setEditingId(null)}
            onSave={(value) => {
              const wormhole = editingWormhole();
              if (id() === "new") createMutation.mutate(value);
              else if (wormhole) updateMutation.mutate({ id: wormhole.id, ...value });
            }}
          />
        )}
      </Show>
    </PortSection>
  );
}
