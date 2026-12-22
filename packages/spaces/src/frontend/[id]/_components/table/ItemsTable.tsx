import { type DateContext, dates } from "@k2b/stdlib";
import { Avatar, Chip, type Column, type RowsHandle, Table, type VirtualPaging } from "@k2b/ui/v2";
import { createMemo } from "solid-js";
import type { SpaceColumn, SpaceItem } from "@/contracts";
import { deadlineDayKey, formatDeadline } from "@/presentation/deadline";
import { useSpaceMessages } from "../../messages";
import type { ListSort } from "../filter/types";
import { itemPeople } from "../list/ItemRow";
import { isInactiveTask, itemLastActivityAt } from "../shared/item-activity";
import { requestSpacesDetailNavigation } from "../workspace/workspace-events";

type Props = {
  spaceId: string;
  items: SpaceItem[];
  columns: SpaceColumn[];
  selectedItemId?: string;
  baseUrl: string;
  sortBy: (field: ListSort) => Column<SpaceItem>["sort"];
  pageOf?: (id: string) => number | undefined;
  paging?: VirtualPaging;
  rowsHandle?: (handle: RowsHandle) => void;
  dateConfig?: DateContext;
  /** The Space's colour: each row's sign belongs to the Space (identity B, rule 6). */
  color?: string | null;
};

const priorityStatus = { urgent: "bad", high: "warn" } as const;

/** The items of a Space as a table: one row per item that opens it beside the table, two lines per row on the phone. */
export default function ItemsTable(props: Props) {
  const t = useSpaceMessages();
  const columnsById = createMemo(() => new Map(props.columns.map((column) => [column.id, column])));
  const href = (item: SpaceItem) => {
    const url = new URL(props.baseUrl, "http://spaces.local");
    const page = props.pageOf?.(item.id);
    // A link opened in another tab needs its own page. Here the pane keeps its already loaded rows.
    if (page !== undefined && page > 1) url.searchParams.set("page", String(page));
    url.searchParams.set("item", item.id);
    return url.pathname + url.search;
  };
  const isEvent = (item: SpaceItem) => Boolean(item.startsAt && item.endsAt);
  // An event names its day once, as a deadline does ("Thu, Oct 15", the year only when it is not this one): one day
  // with its times as a range, several days with both ends. An all-day event ends at midnight, exclusive.
  const day = (at: Date) => formatDeadline(deadlineDayKey(at.toISOString(), props.dateConfig), props.dateConfig);
  const eventSchedule = (startsAt: string, endsAt: string, allDay: boolean) => {
    const start = new Date(startsAt);
    const end = new Date(allDay ? Date.parse(endsAt) - 1 : endsAt);
    const sameDay = day(start) === day(end);
    if (allDay) return sameDay ? day(start) : `${day(start)} – ${day(end)}`;
    const [from, to] = [dates.formatTime(start, props.dateConfig), dates.formatTime(end, props.dateConfig)];
    return sameDay ? `${day(start)}, ${from}–${to}` : `${day(start)}, ${from} – ${day(end)}, ${to}`;
  };
  const schedule = (item: SpaceItem) =>
    item.startsAt && item.endsAt
      ? eventSchedule(item.startsAt, item.endsAt, item.allDay)
      : item.deadline
        ? formatDeadline(item.deadline, props.dateConfig)
        : "—";
  const priority = (item: SpaceItem) => {
    if (!item.priority) return "—";
    const label = { urgent: t.urgent, high: t.high, medium: t.medium, low: t.low }[item.priority];
    return item.priority === "urgent" || item.priority === "high" ? <Chip status={priorityStatus[item.priority]}>{label}</Chip> : label;
  };
  // A state is a quiet word; colour stands only for a problem (priority, overdue).
  // k2b-ui gap (DP, #4326): a quiet state, a neutral dot and its word without the tinted round, is not on this branch.
  const status = (item: SpaceItem) => columnsById().get(item.columnId)?.name ?? "—";
  const people = (item: SpaceItem) => {
    // The faces carry the plain names; the stack's one name says who is on it.
    const names = itemPeople(item);
    return names.length ? (
      <Avatar.Stack people={names.map((name) => ({ name }))} max={3} label={itemPeople(item, t.onIt).join(", ")} />
    ) : (
      "—"
    );
  };
  const sign = (item: SpaceItem) => ({ icon: isEvent(item) ? "calendar-event" : "checkbox", color: props.color ?? undefined });
  return (
    <Table
      label={t.table}
      ref={props.rowsHandle}
      virtual={{ restoreKey: props.baseUrl, initialKey: props.selectedItemId || undefined }}
      paging={props.paging}
      scrollKey={`spaces-table-rows-${props.spaceId}`}
      rows={props.items}
      rowKey={(item) => item.id}
      current={props.selectedItemId || undefined}
      sticky
      open={(item) => ({ href: href(item), onNavigate: () => requestSpacesDetailNavigation(href(item), { scroll: "preserve" }) })}
      phone={(item) => ({
        mark: sign(item),
        lines: [item.title, [columnsById().get(item.columnId)?.name, schedule(item)].filter(Boolean).join(" · ")],
        marks: item.priority === "urgent" || item.priority === "high" ? priority(item) : undefined,
      })}
      columns={[
        // The kind is the title's sign, not a column of its own.
        { title: t.title, sort: props.sortBy("title"), width: { min: 200, default: 300 }, mark: sign, cell: (item) => item.title },
        { title: t.status, sort: props.sortBy("column"), width: { min: 100, default: 130 }, cell: status },
        { title: t.priority, sort: props.sortBy("priority"), width: { min: 90, default: 110 }, cell: priority, drop: true },
        { title: t.schedule, sort: props.sortBy("deadline"), width: { min: 140, default: 200 }, cell: schedule },
        // The row's one picture: who holds it, as faces and "+n"; the names stand in the detail.
        { title: t.assignees, width: { min: 100, default: 120 }, cell: people, drop: true },
        {
          title: t.tags,
          width: { min: 100, default: 140 },
          cell: (item) => (item.tags ?? []).map((tag) => tag.name).join(", ") || "—",
          drop: true,
        },
        {
          title: t.activityState,
          width: { min: 120, default: 150 },
          cell: (item) => (isInactiveTask(item) ? t.inactive : dates.formatDateTime(itemLastActivityAt(item), props.dateConfig)),
          drop: true,
        },
        // When it was last changed and when it was made, as main's table showed; they give way first where room is short.
        {
          title: t.updated,
          sort: props.sortBy("updated"),
          width: { min: 120, default: 150 },
          cell: (item) => dates.formatDateTime(item.updatedAt, props.dateConfig),
          drop: true,
        },
        {
          title: t.created,
          sort: props.sortBy("created"),
          width: { min: 120, default: 150 },
          cell: (item) => dates.formatDateTime(item.createdAt, props.dateConfig),
          drop: true,
        },
      ]}
    />
  );
}
