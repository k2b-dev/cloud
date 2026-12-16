import { Input } from "@k2b/ui/v2";
import { createMemo } from "solid-js";
import { useSpaceMessages } from "../../messages";
import { QueryParams } from "../filter/types";

/** Search in the current view. Keep the filters and let the view commit its URL only once its rows arrive. */
export function WorkspaceSearch(props: { source: string; open: (href: string, history: "push") => void }) {
  const t = useSpaceMessages();
  const target = createMemo(() => {
    const url = new URL(props.source, "http://spaces.local");
    url.searchParams.delete(QueryParams.PAGE);
    return url;
  });
  const submit = (text: string) => {
    const url = new URL(target());
    if (text.trim()) url.searchParams.set(QueryParams.SEARCH, text.trim());
    else url.searchParams.delete(QueryParams.SEARCH);
    props.open(url.pathname + url.search, "push");
  };
  return (
    <Input
      type="search"
      icon="search"
      name={QueryParams.SEARCH}
      label={t.searchItems}
      placeholder={t.searchItems}
      value={target().searchParams.get(QueryParams.SEARCH) ?? ""}
      send={{ action: target().pathname, params: target().searchParams, onSearch: submit }}
      onKeyDown={(event) => {
        if (event.isComposing || event.key !== "Escape" || !(event.currentTarget instanceof HTMLInputElement) || !event.currentTarget.value)
          return;
        event.preventDefault();
        event.currentTarget.value = "";
        submit("");
      }}
    />
  );
}
