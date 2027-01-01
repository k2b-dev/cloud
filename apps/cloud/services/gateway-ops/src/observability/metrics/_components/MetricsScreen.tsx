import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Button,
  Chip,
  Choice,
  confirm,
  createTypedFields,
  DateInput,
  Dialog,
  Empty,
  Facts,
  Field,
  FilterBar,
  Illustration,
  Input,
  List,
  type NavProps,
  Notice,
  Pane,
  Row,
  Section,
  StatusRow,
  Table,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { gatewayOpsMessages } from "../../../messages";
import { type KeyCell, KeyCells } from "../../_components/KeyCells";
import { ListSearch } from "../../_components/ListSearch";
import { type MetricsState, metricsHref, metricsQuery } from "../query";

export type MetricRow = {
  name: string;
  source: string;
  type: string;
  series: string;
  status: "ok" | "degraded" | "error";
  error: string | null;
  description: string;
};
export type MetricsTokenRow = {
  id: string;
  name: string;
  line: string;
  /** What stops the token; null while it works. */
  stopped: { label: string; status: "ok" | "warn" | "bad" } | null;
};

export type MetricsScreenProps = {
  /** The person's zone: a picked expiry day ends at midnight there. */
  timeZone: string;
  nav: NavProps;
  sources: { id: string; label: string }[];
  state: MetricsState;
  ignored: string | null;
  cells: KeyCell[];
  generatedAt: string;
  unhealthy: { name: string; error: string }[];
  tokens: MetricsTokenRow[];
  metrics: MetricRow[];
  metricsTotal: string;
};

/** Days a new token lives; "never" keeps it until it is revoked. */
/** Days a new token lives, "never" until it is revoked, or "date": a day the person picks. */
const EXPIRY = ["30", "90", "365", "never", "date"] as const;

/** Metrics on v2: the scrape endpoint, its bearer tokens and the catalogue of metrics with its filters. */
export default function MetricsScreen(props: MetricsScreenProps) {
  const locale = useLocale();
  const t = () => gatewayOpsMessages.resolve([locale()]).t;
  const query = createMemo(() => metricsQuery(locale(), props.sources, props.state.filters.source));
  const go = (next: MetricsState) => void swapPage(metricsHref(query(), next), { replace: true });
  const search = (text: string) => go({ ...props.state, search: text.trim() || undefined });
  const filtered = () => query().serialize(props.state).size > 0;
  const [tokenDialogOpen, setTokenDialogOpen] = createSignal(false);
  const [revoked, setRevoked] = createSignal<ReadonlySet<string>>(new Set());
  const tokens = () => props.tokens.filter((token) => !revoked().has(token.id));
  const create = { label: t().newToken, icon: "plus", onClick: () => setTokenDialogOpen(true) };

  return (
    <AdminWorkspace nav={props.nav}>
      <Pane
        label={t().metrics}
        scrollKey="gateway-ops-metrics"
        status={
          <>
            <FilterBar
              history="manual"
              statements="below"
              search={
                <ListSearch
                  label={t().searchMetricsLabel}
                  placeholder={t().searchMetrics}
                  href={metricsHref(query(), props.state)}
                  onSearch={search}
                />
              }
              query={query()}
              state={props.state}
              onChange={(next) => go({ ...props.state, filters: next.filters, search: next.search })}
              icons={{ source: "database", type: "chart-dots" }}
            />
            <StatusRow
              lead={t().metricsCount({ count: String(props.metrics.length), total: props.metricsTotal })}
              facts={[{ value: props.generatedAt }]}
              filters={
                <Button variant="text" icon="plus" onClick={() => setTokenDialogOpen(true)}>
                  {t().newToken}
                </Button>
              }
            />
          </>
        }
        above={
          <>
            <Show when={props.ignored}>
              {(text) => (
                <Notice tone="warn" title={t().ignoredParts}>
                  {text()}
                </Notice>
              )}
            </Show>
            <KeyCells cells={props.cells} />
            <For each={props.unhealthy}>
              {(collector) => (
                <Notice tone="warn" title={collector.name}>
                  {collector.error}
                </Notice>
              )}
            </For>
            <Section icon="key" title={t().bearerTokens} count={tokens().length} summary={t().bearerTokensDescription}>
              <Show
                when={tokens().length > 0}
                fallback={
                  <Empty
                    illustration={<Illustration name="welcome" />}
                    text={t().noMetricsTokens}
                    inlineAction={{ label: create.label, onClick: create.onClick }}
                  />
                }
              >
                <List label={t().bearerTokens}>
                  <For each={tokens()}>
                    {(token) => <TokenRow token={token} onRevoked={(id) => setRevoked(new Set([...revoked(), id]))} />}
                  </For>
                </List>
              </Show>
            </Section>
          </>
        }
      >
        <Table
          virtual={{ lines: 1 }}
          label={t().metrics}
          rows={props.metrics}
          rowKey={(row) => row.name}
          empty={
            filtered()
              ? {
                  illustration: <Illustration name="filter" />,
                  text: t().noMatchingMetrics,
                  inlineAction: {
                    label: t().clear,
                    href: "/admin/observability/metrics",
                    onNavigate: ({ href }) => swapPage(href, { replace: true }),
                  },
                }
              : { illustration: <Illustration name="welcome" />, text: t().noMetrics }
          }
          phone={(row) => ({ lines: [row.name, `${row.source} · ${row.type} · ${row.series}`] })}
          columns={[
            { title: t().metric, width: { min: 200, default: 240 }, cell: (row) => row.name },
            { title: t().source, width: { min: 90, default: 110 }, cell: (row) => row.source, drop: true },
            { title: t().type, width: { min: 70, default: 80 }, cell: (row) => row.type, drop: true },
            { title: t().series, width: { min: 70, default: 90 }, align: "end", cell: (row) => row.series, drop: true },
            {
              title: t().status,
              width: { min: 110, default: 130 },
              // Degraded: the collector ran, but its source is unreachable, so the series exist with zeroed values.
              cell: (row) =>
                row.status === "ok" ? (
                  <Chip status="ok">OK</Chip>
                ) : (
                  <Chip status={row.status === "degraded" ? "warn" : "bad"}>{row.status === "degraded" ? t().degraded : t().error}</Chip>
                ),
              drop: true,
            },
            { title: t().description, wrap: true, cell: (row) => row.description, drop: true },
          ]}
        />
      </Pane>
      <CreateTokenDialog open={tokenDialogOpen()} onOpenChange={setTokenDialogOpen} timeZone={props.timeZone} />
    </AdminWorkspace>
  );
}

function TokenRow(props: { token: MetricsTokenRow; onRevoked: (id: string) => void }) {
  const locale = useLocale();
  const t = () => gatewayOpsMessages.resolve([locale()]).t;
  const toast = useToast();
  const revocation = mutation.create({
    mutation: async (token: MetricsTokenRow, { abortSignal }) => {
      const response = await fetch(`/api/gateway/metrics/tokens/${encodeURIComponent(token.id)}`, {
        method: "DELETE",
        signal: abortSignal,
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? t().revokeMetricsTokenFailed);
      }
      props.onRevoked(token.id);
      toast(t().metricsTokenRevoked, { status: "ok" });
    },
  });
  const revoke = async (token: MetricsTokenRow) => {
    if (
      await confirm({
        title: t().revokeMetricsToken,
        description: t().revokeTokenConfirm({ name: token.name }),
        confirm: t().revoke,
        danger: true,
      })
    )
      return revocation.mutate(token);
  };

  return (
    <Row
      icon="key"
      lines={[props.token.name, props.token.line]}
      states={<Show when={props.token.stopped}>{(mark) => <Chip status={mark().status}>{mark().label}</Chip>}</Show>}
      end={
        <Button
          danger
          variant="ghost"
          icon="key-off"
          label={t().revokeNamedToken({ name: props.token.name })}
          tip={t().revokeMetricsToken}
          mutation={revocation}
          failed={(error) => error.message}
          action={() => void revoke(props.token)}
        />
      }
    />
  );
}

/** "Neuer Token": a name and how long it lives, then the token once, to copy; closing reloads the list. */
function CreateTokenDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; timeZone: string }) {
  const locale = useLocale();
  const t = () => gatewayOpsMessages.resolve([locale()]).t;
  const [name, setName] = createSignal(t().defaultMetricsTokenName);
  const [expiry, setExpiry] = createSignal<(typeof EXPIRY)[number]>("90");
  const [failure, setFailure] = createSignal<string | null>(null);
  const [token, setToken] = createSignal<string | null>(null);
  // the picked day as a date key ("2026-12-15"); the token expires at the end of that day in the person's zone
  const [day, setDay] = createSignal("");
  const [dayError, setDayError] = createSignal<string | null>(null);
  const typed = createTypedFields();
  const expiryLabel = (value: (typeof EXPIRY)[number]) =>
    value === "never" ? t().expiryNever : value === "date" ? t().expiryOwnDate : t().expiryDays({ days: Number(value) });
  /** The end of a picked day in the person's zone, as an instant. */
  const endOfDay = (key: string) => new Date(dates.zonedDateTimeToInstant(`${key}T23:59`, props.timeZone));
  const expiresAt = (): string | null => {
    const choice = expiry();
    if (choice === "never") return null;
    if (choice === "date") return endOfDay(day()).toISOString();
    return new Date(Date.now() + Number(choice) * 86_400_000).toISOString();
  };
  const creation = mutation.create({
    mutation: async (values: { name: string; expiresAt: string | null }, { abortSignal }) => {
      const response = await fetch("/api/gateway/metrics/tokens", {
        method: "POST",
        signal: abortSignal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      const data = (await response.json().catch(() => null)) as { token?: string; message?: string } | null;
      if (!response.ok || !data?.token) throw new Error(data?.message ?? t().createMetricsTokenFailed);
      return data.token;
    },
    onError: (error) => setFailure(error.message),
  });
  const submit = async () => {
    if (!typed.check()) return;
    if (!name().trim()) return setFailure(t().required);
    if (expiry() === "date" && (!day() || endOfDay(day()).getTime() <= Date.now())) return setDayError(t().expiryDateFuture);
    setFailure(null);
    setDayError(null);
    if ((await creation.mutate({ name: name().trim(), expiresAt: expiresAt() })) === "success") setToken(creation.data());
  };
  const close = (open: boolean) => {
    props.onOpenChange(open);
    if (!open && token()) void refreshCurrentPath();
  };
  return (
    <Show
      when={!token()}
      fallback={
        <Dialog
          title={t().metricsTokenCreated}
          open={props.open}
          onOpenChange={close}
          dismissible={false}
          foot={<Button onClick={() => close(false)}>{t().close}</Button>}
        >
          <Text>{t().storeTokenNow}</Text>
          <Facts items={[{ label: t().tokens, value: token() ?? "", mono: true, copy: token() ?? "" }]} />
        </Dialog>
      }
    >
      <Dialog
        title={t().createMetricsToken}
        open={props.open}
        onOpenChange={close}
        foot={
          <>
            <Button onClick={() => close(false)}>{t().cancel}</Button>
            <Button icon="key" mutation={creation} failed={false} action={() => void submit()}>
              {t().create}
            </Button>
          </>
        }
      >
        <Field label={t().tokenName} hint={t().tokenNameDescription} error={failure() ?? undefined}>
          <Input value={name()} onInput={setName} />
        </Field>
        <Field label={t().expiry}>
          <Choice
            name="expiry"
            options={EXPIRY.map((value) => ({ value, label: expiryLabel(value) }))}
            value={expiry()}
            onChange={(value) => {
              const next = EXPIRY.find((option) => option === value);
              if (next) setExpiry(next);
            }}
          />
        </Field>
        <Show when={expiry() === "date"}>
          <typed.Fields>
            <Field label={t().expiryOwnDate} error={dayError() ?? undefined}>
              <DateInput
                value={day()}
                timeZone={props.timeZone}
                onInput={(value) => {
                  setDay(value);
                  setDayError(null);
                }}
              />
            </Field>
          </typed.Fields>
        </Show>
      </Dialog>
    </Show>
  );
}
