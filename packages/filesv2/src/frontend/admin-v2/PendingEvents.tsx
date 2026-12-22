import { Loading, VirtualList } from "@k2b/ui/v2";
import { createMemo } from "solid-js";

/** Keep the two-line slots and day boundaries while a different file or filter loads.
 * The virtual window only receives anonymous slots, never the old keys, labels or actions. */
export function PendingEvents(props: { label: string; count?: number; groups?: readonly number[] }) {
  const slots = createMemo(() => {
    const groups = props.groups;
    const counts = groups?.length ? groups : [props.count ?? 1];
    return counts.flatMap((count, group) =>
      Array.from({ length: count }, (_, position) => ({ key: `pending-${group}-${position}`, group: String(group) })),
    );
  });
  return (
    <div aria-hidden="true" inert>
      <VirtualList
        label={props.label}
        lines={2}
        items={slots()}
        rowKey={(slot) => slot.key}
        group={props.groups?.length ? (slot) => ({ key: slot.group, label: "" }) : undefined}
        row={() => (
          <div class="fa-pending-event">
            <Loading rows={1} lines={2} lead="timeline" />
          </div>
        )}
      />
    </div>
  );
}
