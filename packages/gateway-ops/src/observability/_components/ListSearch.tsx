import { Input } from "@k2b/ui/v2";
import { createMemo } from "solid-js";

/** Use the list's own first-page address for Enter before hydration, including its tab and filters. */
export function ListSearch(props: { href: string; label: string; placeholder?: string; onSearch: (text: string) => void }) {
  const target = createMemo(() => new URL(props.href, "http://observability.local"));
  return (
    <Input
      type="search"
      name="q"
      icon="search"
      label={props.label}
      placeholder={props.placeholder ?? props.label}
      value={target().searchParams.get("q") ?? ""}
      send={{ action: target().pathname, params: target().searchParams, onSearch: props.onSearch, clearOnEscape: true }}
    />
  );
}
