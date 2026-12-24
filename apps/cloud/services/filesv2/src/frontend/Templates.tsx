import { formatBytes } from "@k2b/cloud/shared";
import { query } from "@k2b/stdlib/solid";
import { Button, Dialog, Empty, Failed, Illustration, Input, List, Loading, Row, Text, useLocale } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "../api/client";
import type { FileTemplate } from "../template-contracts";
import { useAssetMessages } from "./asset-messages";
import { apiFailure } from "./file-preview";
import { focusSearch } from "./search-focus";
import { useStateMessages } from "./state-messages";
import { entrySign } from "./v2/entry-sign";

/** The folder owns this dialog. Leaving the folder also disposes the pending search. */
export function TemplatePicker(props: { close: (value: FileTemplate | null) => void }) {
  const t = useAssetMessages();
  const s = useStateMessages();
  const locale = useLocale();
  let form: HTMLFormElement | undefined;
  const [search, setSearch] = createSignal("");
  const [request, setRequest] = createSignal<{ q: string; after?: string }>({ q: "" });
  // The folder mounts the picker only when someone chooses to create a file from a template.
  const list = query.create({
    enabled: () => !isServer,
    source: request,
    load: async (query, { abortSignal }) => {
      const response = await apiClient.templates.$get({ query }, { init: { signal: abortSignal } });
      if (!response.ok) return apiFailure(response, t().failed);
      return response.json();
    },
  });
  const page = (q: string, after?: string) => {
    setSearch(q);
    setRequest({ q, after });
  };
  // The query retains its last response while refreshing. Neither its rows nor its cursor belong to the new search.
  const loading = () => list.loading() || list.refreshing();
  const more = () => !loading() && !list.error() && list.data()?.next;
  const choose = (template: FileTemplate) => {
    const file = <Text title={template.filename}>{template.filename}</Text>;
    const size = formatBytes(template.size, { locale: locale() });
    const info = (
      <>
        {file} · {size}
      </>
    );
    return (
      <Row
        value={template.id}
        mark={entrySign({ name: template.filename, directory: false })}
        lines={template.description ? [template.name, template.description, info] : [template.name, info]}
        wrapMiddle
        onOpen={() => props.close(template)}
      />
    );
  };
  return (
    <Dialog
      wide
      title={t().template}
      open
      onOpenChange={(open) => !open && props.close(null)}
      foot={
        <>
          <Show when={request().after}>
            <Button icon="arrow-left" onClick={() => page(request().q)}>
              {t().first}
            </Button>
          </Show>
          <Show when={more()}>{(after) => <Button onClick={() => page(request().q, after())}>{t().more}</Button>}</Show>
          <Button onClick={() => props.close(null)}>{t().close}</Button>
        </>
      }
    >
      <Text muted>{t().templateHint}</Text>
      <form
        ref={form}
        role="search"
        aria-label={t().search}
        onSubmit={(event) => {
          event.preventDefault();
          page(search().trim());
        }}
      >
        <Input
          type="search"
          label={t().search}
          placeholder={t().search}
          maxLength={160}
          value={search()}
          onInput={setSearch}
          end={<Button type="submit" variant="ghost" label={t().search} icon="search" />}
        />
      </form>
      <Show when={!loading()} fallback={<Loading lead="mark" lines={2} />}>
        <Show
          when={!list.error()}
          fallback={<Failed title={t().notLoaded} text={s().againText} retryLabel={s().again} onRetry={() => void list.refresh()} />}
        >
          <Show
            when={list.data()?.items.length}
            fallback={
              request().q ? (
                <Empty
                  illustration={<Illustration name="search" />}
                  title={t().noMatches}
                  text={s().can}
                  inlineAction={{
                    label: s().clearSearch,
                    onClick: () => {
                      page("");
                      focusSearch(form);
                    },
                  }}
                />
              ) : (
                <Empty illustration={<Illustration name="folder" />} title={t().empty} text={t().emptyDetail} />
              )
            }
          >
            <List label={t().templates} keys={{}}>
              <For each={list.data()?.items}>{choose}</For>
            </List>
          </Show>
        </Show>
      </Show>
    </Dialog>
  );
}
