import { Button, Empty, Illustration, Inline, Input } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { useAssetMessages } from "../asset-messages";
import { useBrowserMessages } from "../browser-messages";

export function FolderEmpty(props: { filtered: boolean; reset: () => void; upload?: (() => void) | undefined }) {
  const b = useBrowserMessages();
  return (
    <Show
      when={!props.filtered}
      fallback={<Empty icon="filter-off" text={b().noMatches} action={{ label: b().resetFilters, onClick: props.reset }} />}
    >
      <Empty
        illustration={<Illustration name="folder" />}
        text={b().emptyTitle}
        action={props.upload ? { label: b().upload, onClick: props.upload } : undefined}
      />
    </Show>
  );
}

export function TemplateSearch(props: { value: string; onInput: (value: string) => void; submit: () => void }) {
  const t = useAssetMessages();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        props.submit();
      }}
    >
      <Inline>
        <Input type="search" label={t().search} placeholder={t().search} value={props.value} onInput={props.onInput} />
        <Button icon="search" type="submit" label={t().search} />
      </Inline>
    </form>
  );
}
