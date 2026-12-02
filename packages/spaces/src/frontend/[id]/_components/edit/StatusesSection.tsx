import { mutation as mutations, optimistic } from "@k2b/stdlib/solid";
import { Button, Check, confirm, Empty, Menu, type MenuEntry, Row, useToast } from "@k2b/ui/v2";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { type BoardColumn, boardColumnOrderId, orderBoardColumns } from "@/board-columns";
import type { SpaceColumn, SpaceVirtualColumn, SpaceVirtualColumnKind } from "@/contracts";
import { useSpaceMessages } from "../../messages";
import { statusColor } from "../list/ItemRow";
import { NameColorDialog } from "./NameColorForm";
import { PortSection } from "./settings-port";
import { readErrorMessage } from "./utils";

export function StatusesSection(props: {
  spaceId: string;
  columns: SpaceColumn[];
  virtualColumns: SpaceVirtualColumn[];
  onWorkspaceChange?: () => void;
  onSettingsChange?: () => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const m = useSpaceMessages();
  const toast = useToast();
  const [optimisticBoard, setOptimisticBoard] = createSignal<BoardColumn[] | null>(null);
  const virtual = optimistic.create<{ kind: SpaceVirtualColumnKind; enabled: boolean }>({
    key: (entry) => entry.kind,
    onError: (error, failure) => toast(error.message, { status: "bad", retry: () => void failure.retry() }),
  });
  const virtualState = (kind: SpaceVirtualColumnKind) =>
    virtual.item({
      kind,
      enabled: props.virtualColumns.some((entry) => entry.kind === kind),
    });
  const virtualChanging = () => virtual.pending("blocked") || virtual.pending("overdue");
  // Statuses and enabled automatic columns share one board order. A switch shows its column change at
  // once, where the server puts it, so the list never offers to move a column that is already gone.
  const board = () => {
    const optimistic = optimisticBoard();
    if (optimistic) return optimistic;
    const enabled = { blocked: virtualState("blocked").enabled, overdue: virtualState("overdue").enabled };
    const stored = orderBoardColumns(props.columns, props.virtualColumns).filter((entry) => entry.kind === "column" || enabled[entry.kind]);
    for (const kind of ["blocked", "overdue"] as const) {
      if (!enabled[kind] || stored.some((entry) => entry.kind === kind)) continue;
      const firstDone = stored.findIndex((entry) => entry.kind === "column" && entry.column.isDone);
      stored.splice(firstDone < 0 ? stored.length : firstDone, 0, { kind, rank: "0" });
    }
    return stored;
  };
  const columns = () => board().flatMap((entry) => (entry.kind === "column" ? [entry.column] : []));
  const virtualLabel = (kind: SpaceVirtualColumnKind) => (kind === "blocked" ? m.blockedColumn : m.overdueColumn);
  const [editingId, setEditingId] = createSignal<string | "new" | null>(null);
  const reconcile = () => void props.onSettingsChange?.().catch((error) => toast(error.message, { status: "bad" }));

  createEffect(() => props.onDirtyChange(editingId() !== null));
  onCleanup(() => props.onDirtyChange(false));

  const createMut = mutations.create({
    mutation: async (data: { name: string; color?: string }, { abortSignal }) => {
      const res = await apiClient[":id"].columns.$post(
        {
          param: { id: props.spaceId },
          json: data,
        },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) {
        throw new Error(await readErrorMessage(res, m.createStatusFailed));
      }
      return res.json();
    },
    onSuccess: () => {
      setEditingId(null);
      props.onWorkspaceChange?.();
      reconcile();
    },
  });

  const updateMut = mutations.create({
    mutation: async (data: { id: string; name: string; color: string | null }, { abortSignal }) => {
      const res = await apiClient[":id"].columns[":columnId"].$patch(
        {
          param: { id: props.spaceId, columnId: data.id },
          json: { name: data.name, color: data.color },
        },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) {
        throw new Error(await readErrorMessage(res, m.updateStatusFailed));
      }
      return res.json();
    },
    onSuccess: () => {
      setEditingId(null);
      props.onWorkspaceChange?.();
      reconcile();
    },
  });

  const createDeletion = (column: SpaceColumn) => {
    const remove = mutations.create({
      mutation: async (_: void, { abortSignal }) => {
        const response = await apiClient[":id"].columns[":columnId"].$delete(
          {
            param: { id: props.spaceId, columnId: column.id },
          },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(await readErrorMessage(response, m.deleteStatusFailed));
        props.onWorkspaceChange?.();
        reconcile();
      },
      onError: (error, _context, run) => toast(error.message, { status: "bad", retry: () => void run.retry() }),
    });
    const ask = async () => {
      if (remove.loading()) return;
      const current = props.columns.find((entry) => entry.id === column.id) ?? column;
      if (await confirm({ title: m.deleteStatus, description: m.deleteStatusConfirm({ name: current.name }), confirm: m.delete }))
        await remove.mutate();
    };
    return { remove, ask };
  };
  const deletions = new Map<string, ReturnType<typeof createDeletion>>();
  const deletionFor = (column: SpaceColumn) => {
    let deletion = deletions.get(column.id);
    if (!deletion) {
      deletion = createDeletion(column);
      deletions.set(column.id, deletion);
    }
    return deletion;
  };

  type ReorderIntent = { columnIds: string[] };
  const reorderMut = mutations.create<void, ReorderIntent>({
    mutation: async ({ columnIds }, { abortSignal }) => {
      const res = await apiClient[":id"].columns.order.$put(
        {
          param: { id: props.spaceId },
          json: { columnIds },
        },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) {
        throw new Error(await readErrorMessage(res, m.reorderStatusesFailed));
      }
    },
    onSuccess: () => {
      props.onWorkspaceChange?.();
      const refresh = props.onSettingsChange?.();
      if (!refresh) {
        setOptimisticBoard(null);
        return;
      }
      void refresh.catch((error) => toast(error.message, { status: "bad" })).finally(() => setOptimisticBoard(null));
    },
    onError: (err) => {
      setOptimisticBoard(null);
      toast(err.message, { status: "bad" });
    },
    onAbort: () => setOptimisticBoard(null),
  });

  const virtualEnabled = (kind: SpaceVirtualColumnKind) => virtualState(kind).enabled;
  const toggleVirtual = (kind: SpaceVirtualColumnKind, enabled: boolean) => {
    virtual.change(kind, { enabled }, async (signal) => {
      const route = apiClient[":id"]["virtual-columns"][":kind"];
      const res = enabled
        ? await route.$put({ param: { id: props.spaceId, kind } }, { init: { signal } })
        : await route.$delete({ param: { id: props.spaceId, kind } }, { init: { signal } });
      if (!res.ok) throw new Error(await readErrorMessage(res, m.virtualColumnChangeFailed));
      props.onWorkspaceChange?.();
      reconcile();
    });
  };
  let reorderSubmitting = false;
  const moveColumn = (index: number, direction: -1 | 1) => {
    if (reorderSubmitting || reorderMut.loading() || virtualChanging()) return;
    const newIndex = index + direction;
    if (newIndex < 0 || newIndex >= board().length) return;

    const next = [...board()];
    const [moved] = next.splice(index, 1);
    next.splice(newIndex, 0, moved!);
    setOptimisticBoard(next);

    reorderSubmitting = true;
    void reorderMut.mutate({ columnIds: next.map(boardColumnOrderId) }).finally(() => (reorderSubmitting = false));
  };

  const editingColumn = () => columns().find((item) => item.id === editingId());
  return (
    <>
      {/* Above the list: the rows a switch adds or removes never move the switch itself. */}
      <PortSection id="statuses" title={m.automaticColumns} description={m.automaticColumnsDescription}>
        <For each={["blocked", "overdue"] as const}>
          {(kind) => (
            <Row
              icon={kind === "blocked" ? "lock" : "alert-triangle"}
              lines={[virtualLabel(kind), kind === "blocked" ? m.blockedColumnDescription : m.overdueColumnDescription]}
              end={
                <Check
                  switch
                  label={virtualLabel(kind)}
                  checked={virtualEnabled(kind)}
                  disabled={virtualChanging() || reorderMut.loading()}
                  onChange={(enabled) => toggleVirtual(kind, enabled)}
                />
              }
            />
          )}
        </For>
      </PortSection>
      <PortSection
        title={m.workflowStatuses}
        description={m.workflowStatusesDescription}
        count={columns().length}
        action={
          <Button icon="plus" disabled={editingId() !== null} onClick={() => setEditingId("new")}>
            {m.newStatus}
          </Button>
        }
      >
        <Show when={board().length > 0} fallback={<Empty icon="columns-3" text={m.noStatuses} />}>
          <For each={board()}>
            {(entry, index) => {
              const deletion = entry.kind === "column" ? deletionFor(entry.column) : undefined;
              const position = () => m.positionOf({ position: index() + 1, count: board().length });
              const moving = () => reorderMut.loading() || virtualChanging();
              // k2b-ui gap: no drag handle for a list in v2 yet; a status moves one place up or down from its menu.
              const moves = (): MenuEntry[] => [
                { label: m.moveUp, icon: "arrow-up", disabled: moving() || index() === 0, onClick: () => moveColumn(index(), -1) },
                {
                  label: m.moveDown,
                  icon: "arrow-down",
                  disabled: moving() || index() === board().length - 1,
                  onClick: () => moveColumn(index(), 1),
                },
              ];
              return entry.kind !== "column" ? (
                <Row
                  icon={entry.kind === "blocked" ? "lock" : "alert-triangle"}
                  lines={[virtualLabel(entry.kind), `${m.automaticColumn} · ${position()}`]}
                  end={<Menu label={m.moreActionsFor({ label: virtualLabel(entry.kind) })} items={moves()} />}
                />
              ) : (
                <Row
                  mark={{ icon: entry.column.isDone ? "circle-check" : "circle-dot", color: statusColor(entry.column) }}
                  lines={[entry.column.name, position()]}
                  end={
                    <Menu
                      label={m.moreActionsFor({ label: entry.column.name })}
                      items={[
                        ...moves(),
                        { label: m.editGenericStatus, icon: "pencil", onClick: () => setEditingId(entry.column.id) },
                        {
                          label: m.deleteStatus,
                          icon: "trash",
                          danger: true,
                          disabled: deletion?.remove.loading(),
                          onClick: () => void deletion?.ask(),
                        },
                      ]}
                    />
                  }
                />
              );
            }}
          </For>
        </Show>
      </PortSection>
      <Show when={editingId()}>
        {(id) => (
          <NameColorDialog
            title={id() === "new" ? m.newStatus : editingColumn() ? m.editStatus({ name: editingColumn()!.name }) : m.editGenericStatus}
            initialName={editingColumn()?.name}
            initialColor={editingColumn()?.color}
            namePlaceholder={m.statusNamePlaceholder}
            confirmLabel={id() === "new" ? m.createStatus : m.save}
            busy={createMut.loading() || updateMut.loading()}
            mutation={id() === "new" ? createMut : updateMut}
            onSave={(data) => {
              const current = editingColumn();
              if (id() === "new") void createMut.mutate(data);
              else if (current) void updateMut.mutate({ id: current.id, name: data.name, color: data.color });
            }}
            onClose={() => setEditingId(null)}
          />
        )}
      </Show>
    </>
  );
}
