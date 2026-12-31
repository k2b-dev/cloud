import { Menu, type MenuItem } from "@k2b/ui/v2";
import { useSpaceMessages } from "../../messages";
import { type CalendarColorBy, type CalendarFilter, defaultCalendarFilter } from "./filter";
import { CALENDAR_FILTER_ICONS, calendarFilterOf, calendarStateOf, type SpaceCalendarQuery } from "./query";

const COLORS = ["tag", "status", "priority", "person"] as const;

/** What the head of a Space's calendar offers before "Today": which entries it shows, and what colors them. */
export default function CalendarChoices(props: {
  filter: CalendarFilter;
  query: SpaceCalendarQuery;
  onFilter: (filter: CalendarFilter) => void;
  /** One of the two menus opens or closes. */
  onOpenChange: (open: boolean) => void;
}) {
  const t = useSpaceMessages();
  const colorLabel = (color: CalendarColorBy) => ({ tag: t.tags, status: t.status, priority: t.priority, person: t.person })[color];
  const state = () => calendarStateOf(props.filter, "calendar");
  /** The values of each filter that is set. */
  const chosen = () =>
    new Map<string, readonly string[]>(
      Object.entries(state().filters).flatMap(([key, value]) => (value ? [[key, typeof value === "string" ? [value] : value]] : [])),
    );
  /** The filter with other values for one field, or nothing when the address cannot hold it. */
  const withValues = (key: string, values: readonly string[]) => {
    const params = props.query.serialize(state());
    if (values.length > 0) params.set(key, values.join(","));
    else params.delete(key);
    const { state: next, issues } = props.query.parse(params);
    return issues.length > 0 ? undefined : calendarFilterOf(next, props.filter.colorBy);
  };
  const fields = (common: boolean): MenuItem[] =>
    Object.entries(props.query.fields)
      .filter(([, field]) => (field.common ?? false) === common)
      .map(([key, field]) => {
        const values = chosen().get(key) ?? [];
        return {
          label: field.label,
          icon: CALENDAR_FILTER_ICONS[key],
          disabled: field.options.length === 0,
          meta:
            field.options
              .filter(({ value }) => values.includes(value))
              .map(({ label }) => label)
              .join(", ") || undefined,
          items: field.options.map(({ value, label }): MenuItem => {
            const checked = values.includes(value);
            const next = withValues(
              key,
              checked ? values.filter((other) => other !== value) : field.multiple ? [...values, value] : [value],
            );
            return {
              label,
              checked,
              disabled: !next,
              description: next ? undefined : t.calendarFilterFull,
              onClick: () => next && props.onFilter(next),
            };
          }),
        };
      });
  return (
    <>
      <Menu
        icon="filter"
        label={t.calendarFilterBy({ count: chosen().size })}
        marked={chosen().size > 0}
        items={[
          { title: t.calendarFilterCommon, items: fields(true) },
          { title: t.calendarFilterMore, items: fields(false) },
        ]}
        onOpenChange={props.onOpenChange}
      />
      <Menu
        icon="palette"
        label={t.calendarColorBy({ value: colorLabel(props.filter.colorBy) })}
        marked={props.filter.colorBy !== defaultCalendarFilter.colorBy}
        items={[
          {
            title: t.colorBy,
            choice: props.filter.colorBy,
            onChoose: (value) => {
              const colorBy = COLORS.find((entry) => entry === value);
              if (colorBy) props.onFilter({ ...props.filter, colorBy });
            },
            items: COLORS.map((color) => ({ label: colorLabel(color), value: color })),
          },
        ]}
        onOpenChange={props.onOpenChange}
      />
    </>
  );
}
