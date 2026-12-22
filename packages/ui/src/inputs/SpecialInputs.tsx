import { createMemo, type JSX } from "solid-js";
import { useLocale } from "../intl/locale";
import { useUiMessages } from "../intl/messages";
import type { ValueFieldProps } from "./field-contract";
import { resolveMaybeAccessor } from "./field-contract";
import { type IconGroupMessage, useIconLocale, useIconMessages } from "./icon-messages";
import { DEFAULT_ICON_GROUPS } from "./icon-options";
import { searchIconOptions } from "./icon-search";
import { localizedIconOptions } from "./icon-texts";
import { Select, type SelectGridSize, type SelectGroup, type SelectOption, type SelectView } from "./Select";

export { searchIconOptions };

export type IconOption = SelectOption & { keywords?: readonly string[] };
export type IconInputProps = ValueFieldProps<string | null> & {
  options?: readonly IconOption[];
  placeholder?: string;
  clearable?: boolean;
  searchLimit?: number;
  groups?: readonly SelectGroup[];
  defaultGroup?: string;
  groupsAriaLabel?: string;
  allGroupLabel?: string;
  viewToggle?: boolean;
  defaultView?: SelectView;
  gridSize?: SelectGridSize;
  name?: string;
};

export function IconInput(props: IconInputProps): JSX.Element {
  const messages = useUiMessages();
  const iconMessages = useIconMessages();
  const locale = useLocale();
  // The bundled catalogue speaks the render locale and stays searchable by
  // its English names, so a mixed team finds the same icon either way.
  const iconLocale = useIconLocale();
  const defaultOptions = createMemo(() => localizedIconOptions(iconLocale()));
  const options = () => props.options ?? defaultOptions();
  const groups = () =>
    props.groups ??
    (props.options === undefined
      ? DEFAULT_ICON_GROUPS.map((group) => ({ value: group.value, label: iconMessages()[group.value satisfies IconGroupMessage] }))
      : undefined);
  const filterOptions = (source: readonly SelectOption[], query: string): readonly SelectOption[] =>
    query.trim()
      ? searchIconOptions(source, query, props.searchLimit ?? 50)
      : [...source].sort((left, right) => String(left.label).localeCompare(String(right.label), locale(), { sensitivity: "base" }));
  const selectedOption = createMemo(() => options().find((option) => option.value === resolveMaybeAccessor(props.value)));

  return (
    <Select
      id={props.id}
      name={props.name}
      class={props.class}
      label={props.label}
      description={props.description}
      error={props.error}
      aria-label={props["aria-label"]}
      aria-describedby={props["aria-describedby"]}
      placeholder={props.placeholder ?? iconMessages().pickIcon}
      disabled={props.disabled}
      required={props.required}
      clearable={props.clearable ?? true}
      value={resolveMaybeAccessor(props.value)}
      selectedOption={selectedOption()}
      onValueChange={props.onValueChange}
      onValueCommit={props.onValueCommit}
      options={[...options()]}
      groups={groups()}
      defaultGroup={props.defaultGroup ?? (props.options === undefined ? "recommended" : undefined)}
      groupsAriaLabel={props.groupsAriaLabel ?? iconMessages().filterIcons}
      allGroupLabel={props.allGroupLabel}
      viewToggle={props.viewToggle ?? true}
      defaultView={props.defaultView ?? "grid"}
      gridSize={props.gridSize ?? "sm"}
      searchable
      filterOptions={filterOptions}
      searchPlaceholder={messages().search}
      icon={selectedOption()?.icon ?? "ti ti-icons"}
    />
  );
}
