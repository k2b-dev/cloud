import { Button, Choice, Dialog, Field, Input, Notice, Picture, Select, Text } from "@k2b/ui/v2";
import { createEffect, createSignal, on, Show } from "solid-js";
import type { PulseSource } from "../../contracts";
import { MetricFiltersSchema, parseMetricFilterInput } from "../../metric-filters";
import { usePulseMessages } from "../use-messages";
import { SourceCreateError, SourceEditError } from "../workspace/source-actions";
import { createSourceExpectationForm } from "../workspace/source-expectation-fields";
import { normalizeEndpointInput } from "../workspace/source-helpers";
import type { CreateSourceInput, SourceCreateKind } from "../workspace/types";
import { useScreenMessages } from "./messages";

type ExpectationForm = ReturnType<typeof createSourceExpectationForm>;
type Words = ReturnType<ReturnType<typeof useScreenMessages>>;

const expectationPresets = (words: Words) => [
  { value: "none", label: words.irregularly },
  { value: "3600", label: words.everyHour },
  { value: "86400", label: words.everyDay },
];
const fetchPresets = (words: Words) => [
  { value: "60", label: words.everyMinute },
  { value: "300", label: words.everyFiveMinutes },
  { value: "3600", label: words.everyHour },
];

/** When a pushing source is expected to deliver: never checked, at least every n seconds, or daily by a time. */
function ExpectationFields(props: { form: ExpectationForm; timezone: string }) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  return (
    <>
      <Field name="expectation" label={t().sourceExpectation} hint={t().sourceExpectationTimezone({ timezone: props.timezone })}>
        <Select
          options={[
            ...expectationPresets(words()),
            { value: "every", label: words().otherInterval },
            { value: "daily", label: t().sourceExpectationDaily },
          ]}
          value={props.form.mode()}
          onChange={props.form.setMode}
        />
      </Field>
      <Show when={props.form.mode() === "every"}>
        <Field
          name="expectEvery"
          label={t().sourceExpectationSeconds}
          error={props.form.valid() ? undefined : t().sourceExpectationInvalid}
        >
          <Input
            type="number"
            min={1}
            max={2_147_483_647}
            value={String(props.form.seconds() ?? "")}
            onInput={(value) => props.form.setSeconds(value.trim() ? Number(value) : null)}
          />
        </Field>
      </Show>
      <Show when={props.form.mode() === "daily"}>
        <Field name="expectDaily" label={t().sourceExpectationTime} error={props.form.valid() ? undefined : t().sourceExpectationInvalid}>
          <Input value={props.form.time()} placeholder="04:00" onInput={props.form.setTime} />
        </Field>
      </Show>
    </>
  );
}

/** What a metrics endpoint needs: its address, how often Pulse reads it, which metrics stay and an optional token. */
function MetricsFields(props: {
  endpoint: string;
  setEndpoint: (value: string) => void;
  interval: string;
  setInterval: (value: string) => void;
  filters: string;
  setFilters: (value: string) => void;
  filtersValid: boolean;
  intervalValid: boolean;
  token: string;
  setToken: (value: string) => void;
  tokenHint: string;
  tried: boolean;
}) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  // a source with an interval of its own keeps it and shows it
  const [otherInterval, setOtherInterval] = createSignal(!fetchPresets(words()).some((preset) => preset.value === props.interval));
  return (
    <>
      <Field
        name="endpointUrl"
        label={t().endpointUrl}
        hint={t().endpointUrlDescription}
        required
        error={props.tried && !props.endpoint.trim() ? words().required : undefined}
      >
        <Input type="url" value={props.endpoint} placeholder="https://example.local/metrics" onInput={props.setEndpoint} />
      </Field>
      <Field name="scrapeInterval" label={t().scrapeInterval} hint={t().scrapeIntervalDescription}>
        <Select
          options={[...fetchPresets(words()), { value: "other", label: words().otherInterval }]}
          value={otherInterval() ? "other" : props.interval}
          onChange={(value) => {
            setOtherInterval(value === "other");
            if (value !== "other") props.setInterval(value);
          }}
        />
      </Field>
      <Show when={otherInterval()}>
        <Field
          name="scrapeSeconds"
          label={words().otherInterval}
          optional={words().seconds}
          hint={words().intervalRange}
          error={props.intervalValid ? undefined : words().intervalRange}
        >
          <Input type="number" min={60} max={86_400} value={props.interval} onInput={props.setInterval} />
        </Field>
      </Show>
      <Field
        name="metricFilters"
        label={t().metricFilters}
        optional={words().optional}
        hint={t().metricFiltersDescription}
        error={props.filtersValid ? undefined : t().invalidMetricFilters}
      >
        <Input multiline value={props.filters} placeholder="node_cpu_seconds_total, node_filesystem_*" onInput={props.setFilters} />
      </Field>
      <Field name="bearerToken" label={t().bearerToken} optional={words().optional} hint={props.tokenHint}>
        <Input type="password" value={props.token} onInput={props.setToken} />
      </Field>
    </>
  );
}

const intervalOk = (value: string) => {
  const seconds = Number(value);
  return Number.isInteger(seconds) && seconds >= 60 && seconds <= 86_400 && seconds % 60 === 0;
};

/** The address as the server reads it: with or without its protocol. */
const isAddress = (value: string) => URL.canParse(normalizeEndpointInput(value));

/** What went wrong: at the address, or for the whole dialog beside its buttons. */
type Failure = { address?: string; words?: string; uncertain?: boolean; signedOut?: boolean };

/** Signs in again beside the dialog, which keeps what was typed and works on as soon as the session is back. */
function SignInAgain() {
  const words = useScreenMessages();
  const { pathname, search } = window.location;
  return (
    <Text href={`/auth/login?${new URLSearchParams({ redirectTo: pathname + search })}`} newTab>
      {words().signInAgain}
    </Text>
  );
}

const failureOf = (error: unknown, words: Words): Failure => {
  if (!(error instanceof SourceCreateError) || error.kind === "uncertain") return { words: words.createUncertain, uncertain: true };
  if (error.code === "PULSE_SCRAPE_TARGET_BLOCKED") return { address: words.addressBlocked, words: words.addressBlockedHelp };
  // the validator and the service both name the endpoint they refuse, without a code of their own
  if (error.status === 400 && /endpoint/i.test(error.message)) return { address: words.addressInvalid };
  if (error.status === 401) return { words: words.signedOut, signedOut: true };
  if (error.status === 403) return { words: words.createForbidden };
  if (error.status === 404) return { words: words.createBaseGone };
  if (error.status === 409) return { words: words.createBaseBusy };
  if (error.status === 413) return { words: words.createTooLong };
  if (error.status === 429) return { words: words.createTooMany };
  if (error.status === 503) return { words: words.createUnavailable };
  // the same entries would be refused again
  return { words: words.createRefused };
};

const newSourceForm = "pulse-new-source";

/**
 * A new source in one dialog: first who takes the first step, as pictures, then the few fields that way needs. Both
 * ways share one place, so the dialog and its buttons never move. An error keeps every entry; a lost answer leaves the
 * dialog blocked with a way to look at the list, so nothing is created twice. The filter of a metrics source is set
 * in its settings (`EditSourceDialog`).
 */
export function NewSourceDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  baseName: string;
  create: (input: CreateSourceInput) => Promise<boolean>;
  inspect: () => void;
  /** The kind the form opens on, such as the way an empty base offers; else a push source. */
  kind?: SourceCreateKind;
}) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const [kind, setKind] = createSignal<SourceCreateKind>("http_ingest");
  const [name, setName] = createSignal("");
  const [expected, setExpected] = createSignal("none");
  const [interval, setInterval] = createSignal("60");
  const [endpoint, setEndpoint] = createSignal("");
  const [token, setToken] = createSignal("");
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [failure, setFailure] = createSignal<Failure>({});
  let address: HTMLInputElement | HTMLTextAreaElement | undefined;
  const addressError = () => {
    if (failure().address) return failure().address;
    if (!tried()) return undefined;
    if (!endpoint().trim()) return words().addressMissing;
    return isAddress(endpoint()) ? undefined : words().addressInvalid;
  };
  createEffect(
    on(
      () => props.open,
      (open) => {
        if (open && props.kind) setKind(props.kind);
      },
    ),
  );
  const reset = () => {
    setKind("http_ingest");
    setName("");
    setExpected("none");
    setInterval("60");
    setEndpoint("");
    setToken("");
    setTried(false);
    setFailure({});
  };
  const close = (open: boolean) => {
    if (busy()) return;
    props.onOpenChange(open);
    if (!open) reset();
  };
  // Safari scrolls a field that already has the focus once more
  const toAddress = () => {
    if (address !== document.activeElement) address?.focus();
  };
  const submit = async () => {
    if (busy() || failure().uncertain) return;
    setFailure({});
    const metrics = kind() === "metrics";
    setTried(metrics);
    if (metrics && addressError()) {
      toAddress();
      return;
    }
    setBusy(true);
    try {
      const created = await props.create(
        metrics
          ? {
              kind: "metrics",
              name: name(),
              endpointUrl: endpoint(),
              bearerToken: token(),
              scrapeIntervalSeconds: Number(interval()),
            }
          : { kind: "http_ingest", name: name(), expectEverySeconds: expected() === "none" ? null : Number(expected()) },
      );
      setBusy(false);
      if (created) close(false);
      else setFailure({ words: words().createFailed });
    } catch (error) {
      setBusy(false);
      setFailure(failureOf(error, words()));
      if (failure().address) toAddress();
    }
  };
  return (
    <Dialog
      wide
      title={t().sourcePickTitle({ base: props.baseName })}
      open={props.open}
      onOpenChange={close}
      status={
        <Show when={failure().words}>
          {(message) => (
            <>
              <Text tone="bad" icon="alert-circle">
                {message()}
              </Text>
              <Show when={failure().signedOut}>
                {" "}
                <SignInAgain />
              </Show>
              <Show when={failure().uncertain}>
                {" "}
                <Button
                  variant="text"
                  onClick={() => {
                    close(false);
                    props.inspect();
                  }}
                >
                  {t().sourceInspectAfterCreate}
                </Button>
              </Show>
            </>
          )}
        </Show>
      }
      foot={
        <>
          <Button onClick={() => close(false)} disabled={busy()}>
            {words().cancel}
          </Button>
          <Button variant="primary" icon="plus" type="submit" form={newSourceForm} busy={busy()} disabled={failure().uncertain}>
            {t().add}
          </Button>
        </>
      }
    >
      <form
        id={newSourceForm}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field>
          <Choice
            cards
            name="kind"
            label={words().sourceQuestion}
            value={kind()}
            onChange={(value) => {
              setKind(value === "metrics" ? "metrics" : "http_ingest");
              if (!failure().uncertain) setFailure({});
            }}
            options={[
              {
                value: "http_ingest",
                label: words().systemSends,
                meta: words().systemSendsEffect,
                picture: (
                  <>
                    <Picture.Sign icon="server-2" />
                    <Picture.Arrow from="left">
                      <Picture.Value />
                    </Picture.Arrow>
                    <Picture.Sign icon="activity-heartbeat" color="var(--k2-app)" />
                  </>
                ),
              },
              {
                value: "metrics",
                label: words().pulseFetches,
                meta: words().pulseFetchesEffect,
                picture: (
                  <>
                    <Picture.Sign icon="server-2" corner={<Picture.Value />} />
                    <Picture.Arrow from="right" />
                    <Picture.Sign icon="activity-heartbeat" color="var(--k2-app)" corner={<Picture.Seal icon="clock" />} />
                  </>
                ),
              },
            ]}
          />
        </Field>
        <Field.Row pair>
          <Field name="name" label={t().name} optional={words().optional}>
            <Input
              value={name()}
              maxLength={120}
              autocomplete="off"
              placeholder={kind() === "http_ingest" ? words().ordersExample : words().webServerExample}
              onInput={setName}
            />
          </Field>
          <Field.Swap
            shown={kind()}
            versions={{
              http_ingest: (
                <Field name="expectation" label={words().whenExpected}>
                  <Select options={expectationPresets(words())} value={expected()} onChange={setExpected} />
                </Field>
              ),
              metrics: (
                <Field name="scrapeInterval" label={words().howOften}>
                  <Select options={fetchPresets(words())} value={interval()} onChange={setInterval} />
                </Field>
              ),
            }}
          />
        </Field.Row>
        <Field.Swap
          shown={kind()}
          versions={{
            http_ingest: (
              <Text muted>
                <Text type="meta" weight="medium">
                  {words().nextSteps}
                </Text>
                <br />
                {words().nextStepsSend}
              </Text>
            ),
            metrics: (
              <Field.Row pair>
                <Field name="endpointUrl" label={words().address} hint={words().addressFormat} error={addressError()} required>
                  <Input
                    ref={(input) => {
                      address = input;
                    }}
                    type="url"
                    maxLength={2000}
                    autocomplete="off"
                    value={endpoint()}
                    placeholder="https://"
                    onInput={(value) => {
                      setEndpoint(value);
                      if (!failure().uncertain) setFailure({});
                    }}
                  />
                </Field>
                <Field name="bearerToken" label={words().accessKey} optional={words().optional}>
                  <Input type="password" autocomplete="off" value={token()} onInput={setToken} />
                </Field>
              </Field.Row>
            ),
          }}
        />
      </form>
    </Dialog>
  );
}

/** Changes to one source. A conflict or a lost answer blocks a second save until the list was read again. */
export function EditSourceDialog(props: {
  source: PulseSource | null;
  onClose: () => void;
  timezone: string;
  save: (source: PulseSource, patch: Record<string, unknown>) => Promise<void>;
}) {
  return (
    <Show when={props.source} keyed>
      {(source) => <EditSourceForm source={source} onClose={props.onClose} timezone={props.timezone} save={props.save} />}
    </Show>
  );
}

function EditSourceForm(props: {
  source: PulseSource;
  onClose: () => void;
  timezone: string;
  save: (source: PulseSource, patch: Record<string, unknown>) => Promise<void>;
}) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const source = props.source;
  const [name, setName] = createSignal(source.name);
  const [endpoint, setEndpoint] = createSignal(source.endpointUrl ?? "");
  const [interval, setInterval] = createSignal(String(source.scrapeIntervalSeconds ?? 60));
  const [filters, setFilters] = createSignal(source.metricFilters.join(", "));
  const [token, setToken] = createSignal("");
  const [tried, setTried] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [blocked, setBlocked] = createSignal(false);
  const [signedOut, setSignedOut] = createSignal(false);
  const expectation = createSourceExpectationForm(source);
  const filtersValid = () => MetricFiltersSchema.safeParse(parseMetricFilterInput(filters())).success;
  const valid = () =>
    Boolean(name().trim()) &&
    (source.kind === "metrics" ? Boolean(endpoint().trim()) && intervalOk(interval()) && filtersValid() : expectation.valid());
  const close = (open: boolean) => {
    if (!open && !busy()) props.onClose();
  };
  const submit = async () => {
    setTried(true);
    if (busy() || blocked() || !valid()) return;
    setBusy(true);
    setError(null);
    const patch =
      source.kind === "metrics"
        ? {
            endpointUrl: normalizeEndpointInput(endpoint().trim()),
            scrapeIntervalSeconds: Number(interval()),
            metricFilters: parseMetricFilterInput(filters()),
            ...(token().trim() ? { bearerToken: token().trim() } : {}),
          }
        : expectation.value();
    try {
      await props.save(source, { name: name().trim(), expectedRevision: source.revision, ...patch });
      setBusy(false);
      props.onClose();
    } catch (failure) {
      setBusy(false);
      const kind = failure instanceof SourceEditError ? failure.kind : "uncertain";
      setBlocked(kind !== "rejected");
      setSignedOut(failure instanceof SourceEditError && failure.status === 401);
      setError(
        signedOut()
          ? words().signedOut
          : kind === "conflict"
            ? t().sourceEditConflict
            : kind === "uncertain"
              ? t().sourceEditUncertain
              : failure instanceof Error
                ? failure.message
                : t().sourceUpdateFailed,
      );
    }
  };
  return (
    <Dialog
      title={source.kind === "metrics" ? t().editMetricsSource : t().editSource}
      open
      onOpenChange={close}
      foot={
        <>
          <Button onClick={() => close(false)} disabled={busy()}>
            {words().cancel}
          </Button>
          <Button variant="primary" busy={busy()} disabled={blocked()} onClick={() => void submit()}>
            {words().save}
          </Button>
        </>
      }
    >
      <Show when={error()}>
        {(message) => (
          <Notice tone={blocked() ? "warn" : "bad"} icon="alert-circle">
            {message()}
            <Show when={signedOut()}>
              {" "}
              <SignInAgain />
            </Show>
          </Notice>
        )}
      </Show>
      <Field name="name" label={t().name} required error={tried() && !name().trim() ? words().required : undefined}>
        <Input value={name()} onInput={setName} />
      </Field>
      <Show when={source.kind === "metrics"} fallback={<ExpectationFields form={expectation} timezone={props.timezone} />}>
        <MetricsFields
          endpoint={endpoint()}
          setEndpoint={setEndpoint}
          interval={interval()}
          setInterval={setInterval}
          intervalValid={intervalOk(interval())}
          filters={filters()}
          setFilters={setFilters}
          filtersValid={filtersValid()}
          token={token()}
          setToken={setToken}
          tokenHint={source.bearerTokenConfigured ? words().bearerTokenHint : t().bearerTokenDescription}
          tried={tried()}
        />
      </Show>
    </Dialog>
  );
}
