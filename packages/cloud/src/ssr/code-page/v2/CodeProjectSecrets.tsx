import { prompts, useLocale } from "@k2b/ui";
import { Menu } from "@k2b/ui/v2";
import { createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { CreateDialog, SECRET_ROWS, SecretNotice, type SecretRowProps, secretActions } from "../CodeSecrets";
import type { CodePageData, CodePageReady } from "../data";
import { codePageMessages } from "../messages";

/**
 * The secrets as v2 Rights draws them (mockup cloud-dev/code-ueberall v4): one flat row per secret with its name, where
 * it goes and since when, and "Replace"; "None." without one; "Add secret" under the list. Replacing, the URL and
 * deleting keep the dialogs of the v1 secrets list (`CodeSecrets`).
 */
export function CodeSecretsList(props: {
  data: CodePageData;
  state: CodePageReady;
  words: { none: string; add: string; replace: string; more: string };
}): JSX.Element {
  const locale = useLocale();
  const t = createMemo(() => codePageMessages.resolve([locale()]).t);
  const date = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { timeZone: props.data.dates.timeZone, day: "2-digit", month: "2-digit" }).format(new Date(iso));
  const [all, setAll] = createSignal(false);
  const create = () =>
    void prompts.dialog<void>((close) => <CreateDialog data={props.data} state={props.state} t={t()} close={() => close()} />, {
      title: t().secretNew,
      icon: "ti ti-key",
      size: "large",
    });
  const secrets = () => props.state.secrets;
  const selected = () => secrets()?.items.find((item) => item.name === secrets()?.selected) ?? null;
  return (
    <Show when={secrets()} fallback={<p class="cp-muted">{t().secretLoadFailedTitle}</p>}>
      {(list) => (
        <>
          <SecretNotice data={props.data} state={props.state} t={t()} secret={selected()} />
          <Show when={list().items.length > 0} fallback={<p class="cp-muted">{props.words.none}</p>}>
            <ul class="cp-grants">
              <For each={all() ? list().items : list().items.slice(0, SECRET_ROWS)}>
                {(secret) => (
                  <FlatSecretRow data={props.data} state={props.state} secret={secret} t={t()} date={date} words={props.words} />
                )}
              </For>
            </ul>
            <Show when={!all() && list().items.length > SECRET_ROWS}>
              <button type="button" class="cp-link cp-after" onClick={() => setAll(true)}>
                {t().showMore({ count: list().items.length - SECRET_ROWS })}
              </button>
            </Show>
            <Show when={list().more}>
              <p class="cp-muted cp-after">{t().secretMore}</p>
            </Show>
          </Show>
          <p class="cp-after">
            <button type="button" class="cp-sbtn" onClick={create}>
              <i class="ti ti-plus" aria-hidden="true" />
              {props.words.add}
            </button>
          </p>
        </>
      )}
    </Show>
  );
}

function FlatSecretRow(props: SecretRowProps & { words: { replace: string; more: string } }) {
  const t = () => props.t;
  const { address, askValue, changeAddress, remove, deleting } = secretActions(props);
  const meta = () =>
    [
      t().secretOnlyTo({ address: address() }),
      props.secret.configured && props.secret.valueSetAt
        ? t().secretChangedBy({ date: props.date(props.secret.valueSetAt), name: props.secret.valueSetBy?.name ?? null })
        : null,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <li class="cp-grant">
      <span class="cp-w cp-mono">{props.secret.name}</span>
      <span class="cp-o">{meta()}</span>
      <span class="cp-s">
        <Show when={!props.secret.configured}>
          <span class="cp-state" data-tone="bad" title={t().secretMissingEffect}>
            {t().secretNoValue}
          </span>
        </Show>
        <button type="button" class="cp-sbtn" onClick={askValue}>
          {props.secret.configured ? props.words.replace : t().secretEnterValue}
        </button>
        <Menu
          label={props.words.more}
          disabled={deleting()}
          items={[
            { label: t().secretChangeAddress, icon: "world", onClick: changeAddress },
            ...(props.secret.configured ? [{ label: t().secretRemove, icon: "trash", danger: true, onClick: () => void remove() }] : []),
          ]}
        />
      </span>
    </li>
  );
}
