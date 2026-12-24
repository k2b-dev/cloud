import { Tabs } from "@k2b/ui/v2";
import { ACTIVITY_KINDS, type ActivityKind, kindHref } from "./kind";
import { useActivityMessages } from "./messages";

const KIND_ICONS: Record<ActivityKind, string> = {
  audit: "clipboard-list",
  notifications: "mail-share",
  reminders: "bell",
  deleted: "user-off",
};

/**
 * The kinds of the activity page as the tabs of its head: each opens its own list with its own filters, none of the
 * open kind's. The open kind counts its entries; the other kinds are not counted, so no list is read twice.
 */
export default function ActivityTabs(props: { kind: ActivityKind; count?: number | string }) {
  const words = useActivityMessages();
  return (
    <Tabs
      label={words().activity}
      items={ACTIVITY_KINDS.map((kind) => ({
        label: words()[kind],
        icon: KIND_ICONS[kind],
        href: kindHref(kind),
        current: kind === props.kind,
        count: kind === props.kind ? props.count : undefined,
      }))}
    />
  );
}
