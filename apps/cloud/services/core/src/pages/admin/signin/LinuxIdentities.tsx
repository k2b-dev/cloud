import { coreClient } from "@k2b/cloud/clients/core";
import { type LinuxIdentityConfiguration, LinuxIdentityConfigurationSchema } from "@k2b/cloud/contracts";
import type { linuxIdentities, PosixCandidate } from "@k2b/cloud/services";
import { createNavigation } from "@k2b/ssr/nav";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Bar,
  Button,
  Check,
  Dialog,
  Failed,
  Field,
  FilterBar,
  Illustration,
  Input,
  Notice,
  Section,
  StatusRow,
  Table,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { linuxErrorText, linuxMessages } from "../settings/_components/linux-messages";
import { type LinuxState, linuxHref, linuxQuery, parseLinuxAddress } from "./linux-query";

export type LinuxOverview = Awaited<ReturnType<typeof linuxIdentities.overview>>;

const editableConfig = ({ unreadable: _unreadable, ...value }: LinuxIdentityConfiguration & { unreadable?: boolean }) => value;
const api = coreClient.admin.core["linux-identities"];
const responseError = async (response: { json(): Promise<unknown> }): Promise<Error> => {
  const body: unknown = await response.json().catch(() => null);
  return new Error(body && typeof body === "object" && "code" in body && typeof body.code === "string" ? body.code : "error");
};

/**
 * Local Linux identities on v2: the setup (checked and saved as one, the ID range confirmed as reserved), and the
 * accounts with a filter bar, a selection and a backfill that runs one account after another and can stop after the
 * current one. The first accounts come with the HTML. Scrolling loads more accounts with the same filters.
 */
export function useLinuxIdentities(props: { initial: LinuxOverview; state: LinuxState; after: string | null }) {
  const locale = useLocale();
  const t = () => linuxMessages.resolve([locale()]).t;
  const toast = useToast();
  const querySpec = createMemo(() => linuxQuery(locale()));
  const [state, setState] = createSignal(props.state);
  const [after, setAfter] = createSignal(props.after);
  const [draft, setDraft] = createSignal(editableConfig(props.initial.config));
  const [replace, setReplace] = createSignal(false);
  const [editing, setEditing] = createSignal(props.initial.config.enabled);
  const [reserved, setReserved] = createSignal(false);
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const saving = () => saveMutation.loading();
  const [saveError, setSaveError] = createSignal<Error | null>(null);
  const preparing = () => prepareMutation.loading();
  const [prepareError, setPrepareError] = createSignal<Error | null>(null);
  const [stopped, setStopped] = createSignal(false);
  const [progress, setProgress] = createSignal({ done: 0, total: 0 });
  let stopRequested = false;
  let disposed = false;
  const [readIntent, setReadIntent] = createSignal<"confirm" | "replace">("confirm");
  onCleanup(() => {
    disposed = true;
    stopRequested = true;
  });

  const source = () => linuxHref(querySpec(), state(), after());
  const initialSource = linuxHref(querySpec(), props.state, props.after);
  const navigation = createNavigation({
    source: () => ({ state: state(), after: after() }),
    setSource: (next) => {
      setState(next.state);
      setAfter(next.after);
      setSelected([]);
      setReadIntent("replace");
    },
    href: (next) => linuxHref(querySpec(), next.state, next.after),
    ready: (): boolean => currentSource(),
    error: (): Error | null => snapshot.error(),
  });
  navigation.follow((url) => parseLinuxAddress(querySpec(), url.searchParams));
  const [denied, setDenied] = createSignal(false);
  const snapshot = query.createInfinite<string, { source: string; overview: LinuxOverview }, string>({
    source,
    enabled: () => !navigation.failed(),
    initial: { source: initialSource, pages: [{ source: initialSource, overview: props.initial }] },
    getNextCursor: (last) => last.overview.nextCursor,
    loadPage: async (current, { cursor, abortSignal, cause }) => {
      if (cause.type === "source") setReadIntent("replace");
      const response = await api.$get(
        { query: { after: cursor ?? after() ?? undefined, search: state().search ?? "", scope: state().filters.scope ?? "ready" } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) {
        if (!abortSignal.aborted && [401, 403].includes(response.status)) {
          setSelected([]);
          setDenied(true);
        }
        throw await responseError(response);
      }
      return { source: current, overview: await response.json() };
    },
  });
  const rows = createMemo(() => snapshot.pages().flatMap((page) => page.overview.items));
  const eligible = createMemo(
    () =>
      new Set(
        rows()
          .filter((row) => row.state === "ready")
          .map((row) => row.id),
      ),
  );
  const currentSource = () => snapshot.pages()[0]?.source === source();
  const loading = () => snapshot.loading() || snapshot.refreshing();
  const loadError = snapshot.error;
  const sourceError = () => navigation.failed()?.error ?? (currentSource() ? null : loadError());
  const load = async (quiet = false) => {
    setReadIntent(quiet ? "confirm" : "replace");
    await snapshot.refresh();
    if (!snapshot.error() && currentSource()) {
      setDenied(false);
      setSelected((keys) => keys.filter((key) => eligible().has(key)));
    }
  };
  const config = () => snapshot.pages()[0]?.overview.config ?? props.initial.config;
  const dirty = () => replace() || JSON.stringify(draft()) !== JSON.stringify(editableConfig(config()));
  const valid = createMemo(() => LinuxIdentityConfigurationSchema.safeParse(draft()).success);
  const change = <K extends keyof LinuxIdentityConfiguration>(key: K, value: LinuxIdentityConfiguration[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setStopped(false);
    if (key === "rangeStart" || key === "rangeEnd") setReserved(false);
  };
  const discard = () => {
    setDraft(editableConfig(config()));
    setReplace(false);
    setEditing(config().enabled);
    setReserved(false);
  };
  const saveMutation = mutation.create({
    onBefore: () => ({ intent: { draft: draft(), reserved: reserved(), config: config(), replace: replace() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      setSaveError(null);
      try {
        const response = await api.configuration.$put(
          {
            json: {
              config: intent.draft,
              rangeReserved: intent.reserved,
              replaceUnreadable: intent.config.unreadable === true && intent.replace,
            },
          },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) {
          const error = await responseError(response);
          if (error.message === "setting_unreadable") await load(true);
          throw error;
        }
        const saved = await response.json();
        await load(true);
        setDraft(saved);
        setReplace(false);
        setEditing(saved.enabled);
        setReserved(false);
        setSelected([]);
        toast(t().saved, { status: "ok" });
      } catch (error) {
        if (abortSignal.aborted) throw error;
        setSaveError(error instanceof Error ? error : new Error("error"));
        throw error;
      }
    },
  });
  const save = async () => saveMutation.mutate();
  const prepareMutation = mutation.create({
    mutation: async ([ids]: [ids: readonly string[]], { abortSignal }) => {
      stopRequested = false;
      setStopped(false);
      setPrepareError(null);

      setProgress({ done: 0, total: ids.length });
      try {
        for (const id of ids) {
          if (stopRequested) {
            setStopped(true);
            break;
          }
          const response = await api.users[":id"].$post({ param: { id } }, { init: { signal: abortSignal } });
          if (!response.ok) throw await responseError(response);
          setProgress((current) => ({ ...current, done: current.done + 1 }));
          setSelected((current) => current.filter((value) => value !== id));
        }
        if (progress().total > 0 && progress().done === progress().total) {
          toast(t().preparedSuccess({ count: progress().done }), { status: "ok" });
          setProgress({ done: 0, total: 0 });
        }
      } catch (error) {
        if (abortSignal.aborted) throw error;
        setPrepareError(error instanceof Error ? error : new Error("error"));
        throw error;
      } finally {
        if (!disposed) await load(true);
      }
    },
  });
  const prepare = async (ids: readonly string[]) => prepareMutation.mutate([ids]);
  const busy = () => saving() || preparing() || loading() || snapshot.loadingMore();
  const begin = async () => {
    const ids = [...selected()];
    if (!ids.length || busy() || dirty()) return;
    if (
      (await Dialog.confirm({ title: t().confirmTitle, description: t().confirm, confirm: t().prepare({ count: ids.length }) })) &&
      !disposed
    )
      await prepare(ids);
  };
  const show = (next: LinuxState, cursor: string | null = null) => navigation.navigate({ state: next, after: cursor }, { replace: true });
  const errors = () =>
    [saveError(), prepareError(), currentSource() ? loadError() : null].filter((error): error is Error => error !== null);
  return {
    t,
    query: querySpec,
    state,
    after,
    rows,
    paging: snapshot,
    denied,
    loading,
    replacing: () => loading() && (readIntent() === "replace" || !currentSource()),
    currentSource,
    sourceError,
    draft,
    replace,
    setReplace,
    editing,
    setEditing,
    reserved,
    setReserved,
    selected,
    setSelected,
    saving,
    saveMutation,
    progress,
    preparing,
    stopped,
    stop: () => {
      stopRequested = true;
    },
    config,
    dirty,
    valid,
    change,
    discard,
    save,
    begin,
    show,
    errors,
    busy,
    refresh: () => (navigation.failed() ? navigation.failed()?.retry() : void load()),
  };
}

type Linux = ReturnType<typeof useLinuxIdentities>;

/** What stays under the head: the count and, while selecting, what can be done. */
export function LinuxStatus(props: { linux: Linux }) {
  const linux = props.linux;
  const t = linux.t;
  const rows = linux.rows;
  return (
    <Show when={!linux.denied() && linux.config().enabled}>
      <StatusRow
        lead={linux.currentSource() ? t().visibleAccounts({ count: rows().length }) : "—"}
        loading={linux.loading()}
        selection={
          linux.selected().length > 0
            ? {
                count: t().selectedCount({ count: linux.selected().length }),
                actions: [
                  {
                    label: t().prepare({ count: linux.selected().length }),
                    icon: "user-check",
                    onClick: () => void linux.begin(),
                    disabled: linux.busy() || linux.dirty(),
                  },
                ],
                clear: { label: t().clear, onClick: () => linux.setSelected([]) },
              }
            : undefined
        }
      />
    </Show>
  );
}

/** The filters of the accounts. */
export function LinuxFilters(props: { linux: Linux }) {
  const linux = props.linux;
  return (
    <Show when={!linux.denied() && linux.config().enabled}>
      <FilterBar
        history="manual"
        query={linux.query()}
        state={linux.state()}
        onChange={(next) => linux.show(next)}
        results={linux.sourceError() ? undefined : linux.t().visibleAccounts({ count: linux.rows().length })}
      />
    </Show>
  );
}

/** What stands above the accounts: the setup, what goes on with it, and the heading of the accounts. */
export function LinuxSetup(props: { linux: Linux }) {
  const linux = props.linux;
  const t = linux.t;
  const number = (value: string) => {
    const parsed = Number(value);
    return Number.isInteger(parsed) ? parsed : 0;
  };
  /** Save and Discard, right after the last fields of the setup. */
  const saveBar = () => (
    <Show when={linux.dirty()}>
      <Bar
        end={
          <>
            <Button disabled={linux.busy()} onClick={linux.discard}>
              {t().discard}
            </Button>
            <Button
              variant="primary"
              disabled={
                linux.busy() ||
                (linux.config().unreadable === true && !linux.replace()) ||
                !linux.valid() ||
                (linux.draft().enabled && !linux.reserved())
              }
              mutation={linux.saveMutation}
              failed={false}
              action={() => void linux.save()}
            >
              {linux.draft().enabled ? t().save : t().saveDisabled}
            </Button>
          </>
        }
      />
    </Show>
  );
  return (
    <Show when={!linux.denied()}>
      <Notice tone="note" icon="info-circle" title={t().scope}>
        {t().scopeDescription}
      </Notice>
      <For each={linux.errors()}>{(error) => <Notice tone="bad">{linuxErrorText(error.message, t())}</Notice>}</For>
      <Show when={linux.progress().total > 0 || linux.stopped()}>
        <Notice
          tone="note"
          icon="progress"
          title={linux.stopped() ? t().stopped : t().progress(linux.progress())}
          actions={linux.preparing() ? [{ label: t().stop, icon: "player-stop", onClick: linux.stop }] : undefined}
        >
          {linux.stopped() ? t().progress(linux.progress()) : t().confirm}
        </Notice>
      </Show>
      <Section icon="terminal-2" title={t().setup} summary={t().enableDescription}>
        <Show when={linux.config().unreadable}>
          <Notice tone="warn" icon="eye-off" title={t().unreadableTitle}>
            {t().unreadableDetail}
          </Notice>
          <Check
            label={`${t().replaceStored}: ${t().setup}`}
            checked={linux.replace()}
            disabled={linux.busy()}
            onChange={(value) => {
              linux.setReplace(value);
              if (value) linux.setEditing(true);
            }}
          />
        </Show>
        <Show when={!linux.editing()}>
          <Bar
            end={
              <Button
                icon="settings"
                onClick={() => {
                  linux.setEditing(true);
                  linux.change("enabled", true);
                }}
              >
                {t().begin}
              </Button>
            }
          />
        </Show>
        <Show when={linux.editing()}>
          <Check
            switch
            label={t().enable}
            checked={linux.draft().enabled}
            disabled={linux.busy()}
            onChange={(value) => linux.change("enabled", value)}
          />
          <Show when={!linux.draft().enabled}>{saveBar()}</Show>
        </Show>
      </Section>
      <Show when={linux.editing() && linux.draft().enabled}>
        <Section icon="home" title={t().defaults} summary={t().defaultsDescription}>
          <Field name="homeTemplate" label={t().home} hint={t().homeHint}>
            <Input value={linux.draft().homeTemplate} disabled={linux.busy()} onInput={(value) => linux.change("homeTemplate", value)} />
          </Field>
          <Field name="loginShell" label={t().shell} hint={t().shellHint}>
            <Input value={linux.draft().loginShell} disabled={linux.busy()} onInput={(value) => linux.change("loginShell", value)} />
          </Field>
        </Section>
        <Section icon="numbers" title={t().advanced} summary={t().rangeHint}>
          <Field.Row>
            <Field name="rangeStart" label={t().start}>
              <Input
                type="number"
                min={1000}
                max={2147483647}
                value={linux.draft().rangeStart ? String(linux.draft().rangeStart) : ""}
                disabled={linux.busy()}
                onInput={(value) => linux.change("rangeStart", number(value))}
              />
            </Field>
            <Field name="rangeEnd" label={t().end}>
              <Input
                type="number"
                min={1000}
                max={2147483647}
                value={linux.draft().rangeEnd ? String(linux.draft().rangeEnd) : ""}
                disabled={linux.busy()}
                onInput={(value) => linux.change("rangeEnd", number(value))}
              />
            </Field>
          </Field.Row>
          <Show when={linux.dirty()}>
            <Check label={t().reserved} checked={linux.reserved()} disabled={linux.busy()} onChange={linux.setReserved} />
            <Text type="meta" muted>
              {t().reservedHint}
            </Text>
          </Show>
          <Show when={!linux.valid()}>
            <Notice tone="bad">{t().invalid}</Notice>
          </Show>
          {saveBar()}
        </Section>
      </Show>
      <Show when={linux.config().enabled}>
        <Section icon="users" title={t().inventory} summary={t().inventoryHint} />
      </Show>
    </Show>
  );
}

/** The accounts themselves, or why they cannot be shown. */
export function LinuxAccounts(props: { linux: Linux }) {
  const linux = props.linux;
  const t = linux.t;
  const rows = linux.rows;
  const scope = () => linux.state().filters.scope ?? "ready";
  const statusText = (row: PosixCandidate) =>
    row.state === "ready" && linux.dirty()
      ? t().saveFirst
      : row.provider === "ipa" && row.state === "prepared"
        ? t().ipaManaged
        : t()[row.state];
  const home = (row: PosixCandidate) =>
    row.identity?.homeDirectory ??
    (row.state === "ready" && linux.config().enabled ? linux.config().homeTemplate.replaceAll("{username}", row.uid) : "—");
  return (
    <Show when={!linux.denied()} fallback={<Failed text={t().admin_required} onRetry={linux.refresh} />}>
      <Show when={linux.config().enabled}>
        <Show
          when={!linux.sourceError()}
          fallback={<Failed text={linuxErrorText(linux.sourceError()?.message ?? "error", t())} onRetry={linux.refresh} />}
        >
          <Table
            virtual={{ lines: 2 }}
            label={t().inventory}
            rows={rows()}
            paging={linux.paging}
            rowKey={(row) => row.id}
            select={
              linux.dirty()
                ? undefined
                : {
                    selected: linux.selected(),
                    // only accounts with a missing identity can be backfilled
                    onChange: linux.setSelected,
                    unavailable: (row) => (row.state === "ready" ? undefined : statusText(row)),
                    all: t().selectLoaded,
                    row: (row) => `${t().select}: ${row.uid}`,
                  }
            }
            loading={linux.replacing() && rows().length ? { rows: rows().length, lines: 2 } : false}
            empty={{
              illustration: <Illustration name={linux.state().search ? "search" : scope() === "ready" ? "done" : "welcome"} />,
              text: scope() === "ready" && !linux.state().search ? t().emptyReady : t().empty,
              ...(scope() === "ready"
                ? {
                    inlineAction: {
                      label: t().allAccounts,
                      onClick: () => linux.show(linux.query().set(linux.state(), "scope", "all") ?? linux.state()),
                    },
                  }
                : {}),
            }}
            phone={(row) => ({ lines: [row.displayName || row.uid, statusText(row)] })}
            columns={[
              { title: t().name, width: { min: 180, default: 240 }, cell: (row) => ({ lines: [row.displayName || row.uid, row.uid] }) },
              {
                title: t().source,
                width: { min: 100, default: 120 },
                cell: (row) => ((row.identity?.managedBy ?? row.provider) === "ipa" ? "FreeIPA" : t().local),
              },
              { title: t().status, width: { min: 180, default: 240 }, cell: statusText },
              {
                title: t().identity,
                width: { min: 120, default: 140 },
                drop: true,
                cell: (row) => `${row.identity?.uidNumber ?? "—"} / ${row.identity?.primaryGidNumber ?? "—"}`,
              },
              { title: t().homePreview, rest: true, drop: true, cell: home },
            ]}
          />
          <Show when={linux.after() && !linux.saving() && !linux.preparing() && !linux.dirty()}>
            <Bar
              start={
                <Button disabled={linux.loading()} icon="chevrons-left" href={linuxHref(linux.query(), linux.state())}>
                  {t().first}
                </Button>
              }
            />
          </Show>
        </Show>
      </Show>
    </Show>
  );
}
