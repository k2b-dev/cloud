import { dates } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { useLocale } from "@k2b/ui";
import {
  Button,
  Chip,
  createTypedFields,
  DateInput,
  Empty,
  Facts,
  Field,
  Inline,
  Input,
  Menu,
  Notice,
  Row,
  Section,
  Select,
  type Settings,
  Text,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { accessMessages } from "./messages";
import type { ResourceApiKey, ResourceApiKeyPermissionOption, ResourceApiKeysProps } from "./ResourceApiKeys";

type Grantable = ResourceApiKeyPermissionOption["value"];
type Expiry = "30" | "90" | "365" | "never" | "date";

const inDays = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
/** A picked day (a date key such as "2027-12-31") as the end of that day here, or `null` when it is none or past. */
const endOfDay = (key: string): string | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59);
  return Number.isNaN(date.getTime()) || date.getTime() < Date.now() ? null : date.toISOString();
};

/**
 * The API keys of one resource on v2: one row per key with its level, prefix, dates and "Revoke"; a new key in a v2
 * section (name, level, expiry), its token shown once to copy. The same props, calls and results as `ResourceApiKeys`.
 * A `Section`, so it stands in a v2 pane or as `extraSections` of the v2 access dialog.
 */
export type ResourceApiKeysV2Props = ResourceApiKeysProps & {
  /** An anchor on the section, such as `api-keys` for `#api-keys`; unique on the page. */
  id?: string;
  settings?: Settings;
  disabled?: boolean;
};

export function ResourceApiKeysV2(props: ResourceApiKeysV2Props) {
  const locale = useLocale();
  const t = () => accessMessages.resolve([locale()]).t;

  const options = (): ResourceApiKeyPermissionOption[] =>
    props.permissionOptions?.length
      ? props.permissionOptions
      : [
          { value: "read", label: t().read, description: t().readDescription },
          { value: "write", label: t().write, description: t().writeDescription },
          { value: "admin", label: t().admin, description: t().adminDescription },
        ];
  const levelLabel = (key: ResourceApiKey) =>
    key.permission === "none" ? t().noAccess : (options().find((option) => option.value === key.permission)?.label ?? key.permission);
  const [keys, setKeys] = createSignal<ResourceApiKey[]>(props.initialKeys);
  createEffect(() => setKeys(props.initialKeys));

  // ── Create ────────────────────────────────────────────────────────────
  const [creating, setCreating] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [name, setName] = createSignal("");
  const [level, setLevel] = createSignal<Grantable>("read");
  const [expiry, setExpiry] = createSignal<Expiry>("90");
  const [date, setDate] = createSignal("");
  const typed = createTypedFields();
  const [nameError, setNameError] = createSignal<string>();
  const [dateError, setDateError] = createSignal<string>();
  const [createFailed, setCreateFailed] = createSignal<string>();
  const [token, setToken] = createSignal<string>();
  const openCreate = () => {
    setName("");
    setLevel(options()[0]?.value ?? "read");
    setExpiry("90");
    setDate("");
    setNameError(undefined);
    setDateError(undefined);
    setCreateFailed(undefined);
    setCreating(true);
  };
  const expiresAt = (): string | null | undefined =>
    expiry() === "never" ? null : expiry() === "date" ? (endOfDay(date()) ?? undefined) : inDays(Number(expiry()));
  const create = async () => {
    if (busy() || blocked()) return;
    const trimmed = name().trim();
    if (!typed.check()) return;
    if (!trimmed) return void setNameError(t().nameRequired);
    const until = expiresAt();
    if (until === undefined) return void setDateError(t().dateInvalid);
    setBusy(true);
    setCreateFailed(undefined);
    try {
      const result = await props.createKey({ name: trimmed, permission: level(), expiresAt: until });
      setKeys((current) =>
        current.some((key) => key.id === result.credential.id)
          ? current.map((key) => (key.id === result.credential.id ? result.credential : key))
          : [result.credential, ...current],
      );
      setCreating(false);
      setToken(result.token);
    } catch (error) {
      setCreateFailed(error instanceof Error ? error.message : t().createFailed);
    } finally {
      setBusy(false);
    }
  };

  // ── Revoke ────────────────────────────────────────────────────────────
  const [revoking, setRevoking] = createSignal<ResourceApiKey>();
  const [revokeFailed, setRevokeFailed] = createSignal(false);
  const blocked = () => props.disabled || props.settings?.dirty() || props.settings?.busy();
  const editing = () => creating() || !!token() || !!revoking();
  createEffect(() => props.settings?.setLocked(editing()));
  onCleanup(() => props.settings?.setLocked(false));
  const revoke = async (key: ResourceApiKey) => {
    if (busy() || blocked()) return;
    setBusy(true);
    setRevokeFailed(false);
    try {
      await props.revokeKey(key.id);
      setKeys((current) => current.filter((entry) => entry.id !== key.id));
      setRevoking(undefined);
    } catch {
      setRevokeFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const [detail, setDetail] = createSignal<string>();
  const dateLine = (key: ResourceApiKey) =>
    [
      key.expiresAt ? t().expiresOn({ date: dates.formatDate(key.expiresAt, { locale: locale() }) }) : t().neverExpires,
      key.lastUsedAt ? t().used({ date: dates.formatDateTimeRelative(key.lastUsedAt, { locale: locale() }) }) : t().neverUsed,
    ].join(" · ");

  return (
    <Section
      id={props.id}
      title={creating() ? t().createApiKey : token() ? t().keyCreated : revoking() ? t().revokeApiKey : (props.title ?? t().apiKeys)}
      count={!editing() && keys().length > 0 ? keys().length : undefined}
      summary={editing() ? undefined : (props.description ?? t().apiKeysDescription)}
      actions={editing() ? undefined : [{ label: t().add, icon: "plus", disabled: blocked(), onClick: openCreate }]}
    >
      <Show when={props.settings?.dirty()}>
        <Notice tone="warn">{t().resolveChanges}</Notice>
      </Show>
      <Show when={!editing()}>
        <Show when={keys().length > 0} fallback={<Empty quiet text={t().noApiKeys} />}>
          {/* one row per id: a page that reads its keys again hands new objects, and a row keeps its menu and focus */}
          <For each={keys().map((key) => key.id)}>
            {(id) => {
              const key = createMemo(
                (before: ResourceApiKey) => keys().find((each) => each.id === id) ?? before,
                untrack(() => keys().find((each) => each.id === id)!),
              );
              return (
                <>
                  <Row
                    icon="key"
                    lines={[key().name, dateLine(key())]}
                    expanded={detail() === key().id}
                    onOpen={() => setDetail(detail() === key().id ? undefined : key().id)}
                    end={
                      <>
                        <Show when={key().permission === "none"} fallback={<Chip>{levelLabel(key())}</Chip>}>
                          <Chip status="bad">{levelLabel(key())}</Chip>
                        </Show>
                        <Menu
                          label={t().keyActions({ name: key().name })}
                          items={[
                            {
                              label: t().revoke,
                              icon: "trash",
                              danger: true,
                              disabled: blocked(),
                              onClick: () => {
                                setRevokeFailed(false);
                                setRevoking(key());
                              },
                            },
                          ]}
                        />
                      </>
                    }
                  />
                  <Show when={detail() === key().id}>
                    <Text muted>
                      {key().tokenPrefix} · {t().created({ date: dates.formatDate(key().createdAt, { locale: locale() }) })}
                    </Text>
                  </Show>
                </>
              );
            }}
          </For>
        </Show>
      </Show>
      <Show when={revoking()}>
        {(key) => (
          <>
            <Text>{t().revokeConfirm({ name: key().name })}</Text>
            <Show when={revokeFailed()}>
              <Notice tone="bad">{t().revokeFailedTitle}</Notice>
            </Show>
            <Inline wrap>
              <Button disabled={busy()} onClick={() => setRevoking(undefined)}>
                {t().cancel}
              </Button>
              <Button variant="primary" danger busy={busy()} disabled={blocked()} onClick={() => void revoke(key())}>
                {t().revoke}
              </Button>
            </Inline>
          </>
        )}
      </Show>
      <Show when={creating()}>
        <Field label={t().name} name="key-name" hint={t().keyNameDescription} error={nameError()} required>
          <Input
            autofocus
            value={name()}
            placeholder={t().namePlaceholder}
            onInput={(value) => {
              setName(value);
              setNameError(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !isComposingKey(event)) void create();
            }}
          />
        </Field>
        <Field
          label={t().access}
          name="key-access"
          hint={options().find((option) => option.value === level())?.description ?? t().keyAccessDescription}
        >
          <Select
            value={level()}
            options={options().map((option) => ({ value: option.value, label: option.label }))}
            onChange={(value) => {
              const option = options().find((candidate) => candidate.value === value);
              if (option) setLevel(option.value);
            }}
          />
        </Field>
        <Field label={t().expires} name="key-expiry" hint={t().expiryDescription}>
          <Select
            name="key-expiry"
            value={expiry()}
            options={[
              { value: "30", label: t().days30 },
              { value: "90", label: t().days90 },
              { value: "365", label: t().year1 },
              { value: "never", label: t().never },
              { value: "date", label: t().onDate },
            ]}
            onChange={(value) => {
              if (value === "30" || value === "90" || value === "365" || value === "never" || value === "date") setExpiry(value);
              setDateError(undefined);
            }}
          />
        </Field>
        <Show when={expiry() === "date"}>
          <typed.Fields>
            <Field label={t().expiryDate} name="key-expiry-date" error={dateError()}>
              <DateInput
                value={date()}
                onInput={(value) => {
                  setDate(value);
                  setDateError(undefined);
                }}
              />
            </Field>
          </typed.Fields>
        </Show>
        <Show when={createFailed()}>{(message) => <Notice tone="bad">{message()}</Notice>}</Show>
        <Inline wrap>
          <Button disabled={busy()} onClick={() => setCreating(false)}>
            {t().cancel}
          </Button>
          <Button variant="primary" icon="plus" busy={busy()} disabled={blocked()} onClick={() => void create()}>
            {t().createKey}
          </Button>
        </Inline>
      </Show>
      <Show when={token()}>
        {(secret) => (
          <>
            <Notice tone="warn">{t().copyOnce}</Notice>
            <Facts items={[{ label: t().apiKey, value: secret(), mono: true, copy: secret() }]} />
            <Button variant="primary" onClick={() => setToken(undefined)}>
              {t().done}
            </Button>
          </>
        )}
      </Show>
    </Section>
  );
}
