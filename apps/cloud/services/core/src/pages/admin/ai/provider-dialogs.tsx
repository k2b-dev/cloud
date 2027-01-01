import type { AiProvider, AiProviderType } from "@k2b/cloud/shared";
import { query as dataQuery, mutation } from "@k2b/stdlib/solid";
import {
  announce,
  Bar,
  Button,
  Check,
  Choice,
  Dialog,
  Disclosure,
  Empty,
  Failed,
  Field,
  Inline,
  Input,
  Loading,
  Notice,
  Picture,
  Text,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, Index, on, Show } from "solid-js";
import { CappedNote, capped } from "../_area/capped";
import { FailedLine } from "../_area/FailedLine";
import { connectionLost, cut, withReason } from "../_area/failure";
import { revealError, revealField } from "../_area/reveal-error";
import { aiAreaHref } from "./area";
import { AiAdminError, aiAdminApi, aiSlug, asAiConflict, readAiAdmin, reloadAiArea } from "./client";
import { aiAreaMessages } from "./messages";
import { proposeAiModelIds } from "./model-ids";
import {
  AI_PROVIDER_TYPES,
  type AiAreaMessages,
  aiProviderFailureText,
  aiProviderTypeDescription,
  aiProviderTypeInfo,
  aiProviderTypeLabel,
} from "./presentation";
import { AiProviderDetailSchema } from "./read-shapes";
import { aiProviderRuns, failureReason, type ModelRefused, newModelRefused } from "./refusals";
import { type HeaderRow, headerChange, type RefusedHeader } from "./request-headers";

type TestResult = { status: "ok" | "unreachable" | "key_rejected" | "error"; httpStatus?: number; message: string; latencyMs?: number };
type AvailableModel = {
  providerModel: string;
  label?: string;
  kind?: "chat" | "transcription" | "live-transcription" | "decision";
  contextWindow?: number;
  outputTokenLimit?: number;
};
type Boundary = AiProvider["dataBoundary"];

const useT = () => {
  const locale = useLocale();
  return () => aiAreaMessages.resolve([locale()]).t;
};

const testLine = (t: AiAreaMessages, result: TestResult | null, busy: boolean): { tone?: "ok" | "bad"; text: string } | undefined => {
  if (busy) return { text: t.testBusy };
  if (!result) return undefined;
  if (result.status === "ok") return { tone: "ok", text: `${t.stOk}${result.latencyMs ? ` · ${Math.round(result.latencyMs)} ms` : ""}` };
  if (aboutAddress(result.message)) return { tone: "bad", text: t.addressInvalidHelp };
  return { tone: "bad", text: aiProviderFailureText(t, result.status, result.httpStatus ? String(result.httpStatus) : null) };
};

/** The server's check names the field it refuses first ("baseUrl: Invalid URL"). */
export const aboutAddress = (message: string) => message.startsWith("baseUrl:");
/**
 * Whether a newer revision is no longer the provider the person saw. Then no change follows to it until the person has
 * seen the one that is stored now and saves again.
 * The address and the type can change, the type only through the API and `cld admin ai providers update`. Another
 * creation time means that someone deleted the provider and created it again under the same ID.
 */
export const providerMoved = (before: AiProvider, now: AiProvider): boolean =>
  now.baseUrl !== before.baseUrl || now.type !== before.type || now.createdAt !== before.createdAt;
const boundaryName = (t: AiAreaMessages, boundary: Boundary) =>
  boundary === "private" ? t.private : boundary === "restricted" ? t.boundaryRestricted : t.hosted;
/** What a person checks before a change goes to another provider. The address ends the sentence, so nothing looks like a part of it. */
export const storedProvider = (t: AiAreaMessages, now: AiProvider) =>
  t.storedProvider({
    p: [now.label, aiProviderTypeLabel(t, now.type), boundaryName(t, now.dataBoundary), now.baseUrl || t.providerDefaultUrl].join(" · "),
  });

/** The picture and the effect of each data boundary; what a boundary does today is decided in `packages/cloud/src/ai/settings.ts`. */
const boundaryCard = (t: AiAreaMessages, boundary: Boundary) => {
  if (boundary === "private")
    return {
      value: boundary,
      label: t.private,
      meta: t.boundaryEffectPrivate,
      picture: (
        <Picture.House>
          <Picture.Sign icon="server-2" />
        </Picture.House>
      ),
    };
  const hosted = boundary === "hosted";
  return {
    value: boundary,
    label: hosted ? t.hosted : t.boundaryRestricted,
    meta: hosted ? t.boundaryEffectHosted : t.boundaryEffectRestricted,
    picture: (
      <>
        <Picture.House>
          <Picture.Sheet />
        </Picture.House>
        <Picture.Arrow from="left" />
        <Picture.Sign
          icon="server-2"
          corner={hosted ? <Picture.Seal icon="shield-check" tone="ok" /> : <Picture.Seal icon="shield-off" tone="warn" />}
        />
      </>
    ),
  };
};

/**
 * Where the requests of a provider go, as cards with a picture. The one choice that stays for good says so beside the
 * question while it is chosen, and to assistive technology when it is chosen.
 */
export function BoundaryField(props: {
  t: AiAreaMessages;
  value: Boundary;
  options: readonly Boundary[];
  disabled?: boolean;
  onChange: (value: Boundary) => void;
}) {
  return (
    <Field
      label={
        <>
          {props.t.boundaryQuestion}{" "}
          <span aria-live="polite">
            <Show when={props.value === "restricted"}>
              <Text type="meta" tone="warn">
                {props.t.boundaryChosenOnce}
              </Text>
            </Show>
          </span>
        </>
      }
      labelText={props.t.boundaryQuestion}
      hint={props.t.boundaryDeclared}
    >
      <Choice
        cards
        name="data-boundary"
        value={props.value}
        disabled={props.disabled}
        options={props.options.map((boundary) => boundaryCard(props.t, boundary))}
        onChange={(value) => props.onChange(props.options.find((option) => option === value) ?? props.value)}
      />
    </Field>
  );
}

/**
 * Extra headers: names are visible, values are write-only. A stored header keeps its name and shows no value. What the
 * server refuses stands at the name or the value it is about, in the room of its hint.
 */
export function HeaderRows(props: {
  t: AiAreaMessages;
  headers: HeaderRow[];
  refused: readonly RefusedHeader[];
  onChange: (headers: HeaderRow[]) => void;
  disabled?: boolean;
}) {
  const update = (index: number, patch: Partial<{ name: string; value: string }>) =>
    props.onChange(props.headers.map((header, position) => (position === index ? { ...header, ...patch } : header)));
  const words = (): Record<RefusedHeader["problem"], string> => ({
    name: props.t.headerNameInvalid,
    duplicate: props.t.headerNameTwice,
    reserved: props.t.headerNameReserved,
    count: props.t.headersTooMany,
    value: props.t.headerValueInvalid,
  });
  const nameError = (row: number) => {
    const problem = props.refused.find((issue) => issue.row === row && issue.problem !== "value")?.problem;
    return problem && words()[problem];
  };
  const valueError = (row: number) =>
    props.refused.some((issue) => issue.row === row && issue.problem === "value") ? words().value : undefined;
  const fields: { name?: HTMLElement; value?: HTMLElement }[] = [];
  createEffect(
    on(
      () => props.refused,
      (refused) => {
        const first = refused[0];
        if (first) revealError(() => (first.problem === "value" ? fields[first.row]?.value : fields[first.row]?.name));
      },
      { defer: true },
    ),
  );
  return (
    <>
      {/* by place, not by content: a row stays the same element while its name or value is typed */}
      <Index each={props.headers}>
        {(header, index) => (
          <Field.Row>
            <Field label={props.t.headerName} hint={props.t.headerNameHint} error={nameError(index)}>
              <Input
                ref={(element) => {
                  fields[index] = { ...fields[index], name: element };
                }}
                value={header().name}
                placeholder={props.t.headerName}
                disabled={props.disabled || header().stored}
                spellcheck={false}
                autocapitalize="off"
                onInput={(value) => update(index, { name: value })}
              />
            </Field>
            <Field
              label={props.t.headerValue}
              hint={props.t.headerValueHint}
              error={valueError(index)}
              action={{
                label: props.t.delete,
                icon: "x",
                danger: true,
                disabled: props.disabled,
                onClick: () => props.onChange(props.headers.filter((_, position) => position !== index)),
              }}
            >
              <Input
                type="password"
                autocomplete="off"
                ref={(element) => {
                  fields[index] = { ...fields[index], value: element };
                }}
                value={header().value}
                placeholder={header().stored ? props.t.keyKeep : props.t.headerValue}
                disabled={props.disabled}
                onInput={(value) => update(index, { value })}
              />
            </Field>
          </Field.Row>
        )}
      </Index>
      <Bar
        start={<Text type="meta">{props.t.headersHelp}</Text>}
        end={
          <Button icon="plus" disabled={props.disabled} onClick={() => props.onChange([...props.headers, { name: "", value: "" }])}>
            {props.t.addHeader}
          </Button>
        }
      />
    </>
  );
}

/** B1: one dialog for a new provider: type, connection, a test, then the model list on the provider's page. */
export function AddProviderDialog(props: {
  open: boolean;
  onClose: () => void;
  /** The IDs of the providers there are: the server takes each one once. */
  existing: readonly string[];
}) {
  const t = useT();
  let nameField: HTMLInputElement | HTMLTextAreaElement | undefined;
  const [created, setCreated] = createSignal<AiProvider | null>(null);
  const [type, setType] = createSignal<AiProviderType | null>(null);
  const [name, setName] = createSignal("");
  const [url, setUrl] = createSignal("");
  const [key, setKey] = createSignal("");
  const [boundary, setBoundary] = createSignal<Boundary>("hosted");
  const [headers, setHeaders] = createSignal<HeaderRow[]>([]);
  const [id, setId] = createSignal("");
  const [test, setTest] = createSignal<TestResult | null>(null);
  const testing = () => runTestMutation.loading();
  const saving = () => saveMutation.loading();
  const [failure, setFailure] = createSignal<{
    words: string;
    /** `stored`: the address is the one someone else has saved meanwhile. */
    field?: "name" | "address" | "stored";
    headers?: readonly RefusedHeader[];
  }>();
  /** Something at a field: the foot says what to do, and the field comes into view. */
  const refuse = (said: NonNullable<ReturnType<typeof failure>>) => {
    setFailure(said);
    revealError();
  };
  const info = () => (type() ? aiProviderTypeInfo(type()!) : null);
  /** The type whose fields the form shows; before a choice the one with the most, so the form's room is there already. */
  const shape = () => info() ?? aiProviderTypeInfo("openai-compatible");
  const providerId = () => id() || aiSlug(name() || (type() ? aiProviderTypeLabel(t(), type()!) : ""));
  const headerRecord = () => headerChange(headers()).patches[0] ?? {};
  /** The extra headers the server would refuse: said at their rows, and nothing is sent. */
  const headersRefused = (rows: HeaderRow[]) => {
    const refused = info()?.headers ? headerChange(rows).refused : [];
    // the rows bring the first of them into view
    if (refused.length) setFailure({ words: t().headersRefusedHelp, headers: refused });
    return refused.length > 0;
  };
  const canSave = (): boolean =>
    Boolean(type() && name().trim() && providerId() && (info()?.url !== "required" || url().trim()) && !saving());
  // While a write runs nothing closes the dialog: Escape, the close button and a press outside wait for it.
  const close = (open: boolean) => {
    if (!open && !saving()) props.onClose();
  };

  const choose = (next: AiProviderType) => {
    setType(next);
    setBoundary(aiProviderTypeInfo(next).boundary);
    setTest(null);
    setFailure(undefined);
    queueMicrotask(() => nameField?.focus());
  };

  const runTestMutation = mutation.create({
    onBefore: () => ({ intent: { type: type(), url: url(), key: key(), info: info(), headers: headers(), headerRecord: headerRecord() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      const current = intent.type;
      if (!current) return;

      setTest(null);
      setFailure(undefined);
      if (headersRefused(intent.headers)) return;
      try {
        const response = await aiAdminApi.providers.test.$post(
          {
            json: {
              type: current,
              baseUrl: intent.url.trim() || null,
              ...(intent.key.trim() ? { apiKey: intent.key.trim() } : {}),
              ...(intent.info?.headers && intent.headers.length ? { headers: intent.headerRecord } : {}),
            },
          },
          { init: { signal: abortSignal } },
        );
        setTest(await readAiAdmin<TestResult>(response, t().testFailNet));
        if (test()?.status !== "ok") revealError();
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        const said = failure instanceof AiAdminError ? failure.message : "";
        if (aboutAddress(said)) {
          setTest({ status: "error", message: said });
          revealError();
        } else setFailure({ words: connectionLost(failure) ?? withReason(t().testFailed, failureReason(t(), failure)) });
        throw failure;
      }
    },
  });
  const runTest = async () => runTestMutation.mutate();

  const saveMutation = mutation.create({
    onBefore: () => ({
      intent: {
        type: type(),
        canSave: canSave(),
        providerId: providerId(),
        name: name(),
        url: url(),
        boundary: boundary(),
        key: key(),
        info: info(),
        headers: headers(),
        headerRecord: headerRecord(),
      },
    }),
    mutation: async (_: void, { abortSignal, intent }) => {
      const current = intent.type;
      if (!current || !intent.canSave) return;

      setFailure(undefined);
      if (!created() && props.existing.includes(intent.providerId)) {
        refuse({ words: t().nameTakenHelp, field: "name" });
        return;
      }
      if (headersRefused(intent.headers)) return;
      try {
        let provider =
          created() ??
          (await readAiAdmin<AiProvider>(
            await aiAdminApi.providers.$post(
              {
                json: {
                  id: intent.providerId,
                  type: current,
                  label: intent.name.trim(),
                  baseUrl: intent.url.trim() || null,
                  dataBoundary: intent.boundary,
                  enabled: true,
                  logo: null,
                },
              },
              { init: { signal: abortSignal } },
            ),
            t().saveFailed,
          ));
        setCreated(provider);
        if (intent.key.trim() && intent.info?.key !== "none") {
          provider = await readAiAdmin<AiProvider>(
            await aiAdminApi.providers[":id"].credential.$put(
              {
                param: { id: provider.id },
                json: { revision: provider.revision, apiKey: intent.key.trim() },
              },
              { init: { signal: abortSignal } },
            ),
            t().saveFailed,
          );
          setCreated(provider);
          setKey("");
        }
        if (intent.info?.headers && Object.keys(intent.headerRecord).length) {
          provider = await readAiAdmin<AiProvider>(
            await aiAdminApi.providers[":id"].headers.$put(
              {
                param: { id: provider.id },
                json: { revision: provider.revision, headers: intent.headerRecord },
              },
              { init: { signal: abortSignal } },
            ),
            t().saveFailed,
          );
          setCreated(provider);
          setHeaders([]);
        }
        return reloadAiArea(aiAreaHref({ sec: "providers", p: provider.id }, { o: "models" }));
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        const said = failure instanceof AiAdminError ? failure.message : "";
        const reason = failureReason(t(), failure);
        // the server says the new provider has another revision: the next try goes on with it. Once the address, the type
        // or the creation time is another one, the form shows what is stored now, and the key and the headers stay typed
        // until the person saves again.
        const before = created();
        const current = asAiConflict(failure, AiProviderDetailSchema)?.current;
        if (before && current) {
          setCreated(current);
          if (providerMoved(before, current)) {
            setId(current.id);
            setType(current.type);
            setName(current.label);
            setUrl(current.baseUrl ?? "");
            setBoundary(current.dataBoundary);
            setTest(null);
            refuse({ words: t().providerMoved, field: "stored" });
            throw failure;
          }
        }
        // and one that is gone is created anew
        if (failure instanceof AiAdminError && failure.code === "model_not_found") setCreated(null);
        if (created())
          setFailure({
            words: current || !reason || connectionLost(failure) ? t().providerCreatedRetry : withReason(t().providerNotFinished, reason),
          });
        else if (aboutAddress(said)) refuse({ words: t().addressInvalidHelp, field: "address" });
        else if (failure instanceof AiAdminError && failure.code === "id_taken") refuse({ words: t().nameTakenHelp, field: "name" });
        else setFailure({ words: connectionLost(failure) ?? (reason ? withReason(t().saveFailedShort, reason) : t().saveFailed) });
        throw failure;
      }
    },
  });
  const save = async () => saveMutation.mutate();

  const line = () => {
    const failed = failure();
    return failed ? { tone: "bad" as const, text: failed.words } : testLine(t(), test(), testing());
  };
  const addressError = () => {
    const result = test();
    // in full, because the field is too narrow for most addresses on a phone
    if (failure()?.field === "stored") return t().addressCheck({ url: url() });
    if (failure()?.field === "address" || (result?.status === "error" && aboutAddress(result.message))) return t().addressInvalid;
    return result?.status === "unreachable" ? t().addressSilent : undefined;
  };
  return (
    <Dialog
      wide
      title={t().provDlgNew}
      open={props.open}
      onOpenChange={close}
      dismissible={!saving()}
      // what the test found and why saving failed: its room stands in the foot from the start, so the words move nothing
      status={
        <Show when={line()} keyed>
          {(said) => (
            <Text
              tone={said.tone}
              icon={said.tone === "bad" ? "alert-circle" : said.tone === "ok" ? "check" : undefined}
              title={cut(said.text) === said.text ? undefined : said.text}
            >
              {cut(said.text)}
            </Text>
          )}
        </Show>
      }
      foot={
        <>
          <Button disabled={saving()} onClick={() => close(false)}>
            {t().cancel}
          </Button>
          <Button
            variant="primary"
            icon="arrow-right"
            disabled={!canSave()}
            mutation={saveMutation}
            failed={false}
            action={() => void save()}
          >
            {t().saveAndPick}
          </Button>
        </>
      }
    >
      {/* the list of types stands in the room of the form that follows it, so choosing one moves no button */}
      <Field.Swap
        shown={type() ? "form" : "type"}
        versions={{
          type: (
            <Show when={!type()}>
              {/* k2b-ui gap: a choice of options with a sign and a sentence each (choice tiles); the type's sentence stands in its label */}
              <Choice
                name="provider-type"
                label={t().type}
                options={AI_PROVIDER_TYPES.map((entry) => ({
                  value: entry.id,
                  label: `${aiProviderTypeLabel(t(), entry.id)} – ${aiProviderTypeDescription(t(), entry.id)}`,
                }))}
                onChange={(value) => {
                  const next = AI_PROVIDER_TYPES.find((entry) => entry.id === value);
                  if (next) choose(next.id);
                }}
              />
            </Show>
          ),
          form: (
            <>
              <Field
                label={t().type}
                action={{ label: t().change, disabled: saving() || Boolean(created()), onClick: () => setType(null) }}
              >
                <Text>
                  <Text weight="strong">{aiProviderTypeLabel(t(), shape().id)}</Text> · {aiProviderTypeDescription(t(), shape().id)}
                </Text>
              </Field>
              <Field.Row>
                <Field label={t().name} hint={t().nameHint} error={failure()?.field === "name" ? t().nameTaken : undefined} required>
                  <Input
                    ref={(element) => {
                      nameField = element;
                    }}
                    value={name()}
                    disabled={saving() || Boolean(created())}
                    placeholder={shape().id === "openai-compatible" ? t().namePh : aiProviderTypeLabel(t(), shape().id)}
                    onInput={(value) => {
                      setName(value);
                      setFailure(undefined);
                    }}
                  />
                </Field>
                <Field
                  label={t().baseUrl}
                  required={shape().url === "required"}
                  hint={shape().url === "required" ? t().urlRequired : t().urlOptional}
                  error={addressError()}
                >
                  <Input
                    type="url"
                    value={url()}
                    spellcheck={false}
                    autocapitalize="off"
                    disabled={saving() || Boolean(created())}
                    placeholder={
                      shape().urlPlaceholder ?? (shape().url === "required" ? "https://api.example.org/v1" : t().providerDefaultUrl)
                    }
                    onInput={(value) => {
                      setUrl(value);
                      setTest(null);
                      setFailure(undefined);
                    }}
                  />
                </Field>
              </Field.Row>
              <Field.Row>
                <Field
                  label={t().apiKey}
                  optional={shape().key === "optional" ? t().optional : undefined}
                  hint={shape().key === "none" ? undefined : t().keyHint}
                  error={test()?.status === "key_rejected" ? t().keyRefused : undefined}
                >
                  <Show when={shape().key !== "none"} fallback={<Text muted>{t().keyNotNeeded}</Text>}>
                    <Input
                      type="password"
                      autocomplete="off"
                      value={key()}
                      disabled={saving()}
                      placeholder={shape().id === "openrouter" ? "sk-or-…" : "sk-…"}
                      onInput={(value) => {
                        setKey(value);
                        setTest(null);
                      }}
                    />
                  </Show>
                </Field>
                <Field hint={t().testIdle}>
                  <Inline>
                    <Button
                      icon="plug-connected"
                      disabled={saving()}
                      mutation={runTestMutation}
                      failed={false}
                      action={() => void runTest()}
                    >
                      {t().testConn}
                    </Button>
                  </Inline>
                </Field>
              </Field.Row>
              <BoundaryField
                t={t()}
                value={boundary()}
                options={["private", "hosted", "restricted"]}
                disabled={saving() || Boolean(created())}
                onChange={setBoundary}
              />
              <Disclosure title={t().advanced}>
                <Show when={shape().headers}>
                  <HeaderRows
                    t={t()}
                    headers={headers()}
                    refused={failure()?.headers ?? []}
                    onChange={(next) => {
                      setHeaders(next);
                      setFailure(undefined);
                    }}
                    disabled={saving()}
                  />
                </Show>
                <Field label={t().providerId} hint={t().modelIdHelp}>
                  <Input
                    value={providerId()}
                    spellcheck={false}
                    autocapitalize="off"
                    disabled={saving() || Boolean(created())}
                    onInput={(value) => {
                      setId(aiSlug(value));
                      setFailure(undefined);
                    }}
                  />
                </Field>
              </Disclosure>
            </>
          ),
        }}
      />
    </Dialog>
  );
}

/** B2: models from the provider's list, or a provider model ID by hand; the IDs Cloud gives them stay editable. */
export function AddModelsDialog(props: {
  open: boolean;
  onClose: () => void;
  providerId: string;
  providerType?: AiProviderType;
  chatOnly?: boolean;
  providerLabel: string;
  existing: string[];
}) {
  const t = useT();
  const toast = useToast();
  const available = dataQuery.create({
    source: () => props.providerId,
    enabled: () => props.open,
    load: async (id, { abortSignal }) => {
      const response = await aiAdminApi.providers[":id"]["available-models"].$get({ param: { id } }, { init: { signal: abortSignal } });
      return { id, models: (await readAiAdmin<{ models: AvailableModel[] }>(response, t().amFail)).models };
    },
  });
  const list = () => (available.data()?.id === props.providerId ? available.data()?.models : undefined);
  const availableFailed = createMemo<boolean>((failed) => Boolean(available.error()) || (available.refreshing() && failed), false);
  const availableLoading = () => (available.loading() || available.refreshing()) && !(list() !== undefined && availableFailed());
  const refetch = available.refresh;
  const knownIds = dataQuery.create({
    source: () => props.open,
    enabled: () => props.open,
    load: async (_, { abortSignal }) =>
      (
        await readAiAdmin<{ models: { id: string }[] }>(
          await aiAdminApi.models.$get(undefined, { init: { signal: abortSignal } }),
          t().loadFailed,
        )
      ).models.map((model) => model.id),
  });
  const modelIds = knownIds.data;
  const refetchIds = knownIds.refresh;
  const [ids, setIds] = createSignal<Record<string, string>>({});
  const [query, setQuery] = createSignal("");
  const [selected, setSelected] = createSignal<string[]>([]);
  const [manual, setManual] = createSignal(false);
  const [manualId, setManualId] = createSignal("");
  const [manualKind, setManualKind] = createSignal<"chat" | "decision">("chat");
  const [decisionContext, setDecisionContext] = createSignal<number | null>(null);
  const saving = () => addMutation.loading();
  const [error, setError] = createSignal("");
  let failedLine: HTMLDivElement | undefined;
  const fail = (words: string) => {
    setError(words);
    announce(words, { assertive: true });
    revealError(() => failedLine);
  };
  const [advanced, setAdvanced] = createSignal(false);
  /** What stands at the fields of the models the last try was refused for, by the provider's model ID. */
  const [refused, setRefused] = createSignal<Record<string, ModelRefused>>({});
  const close = (open: boolean) => {
    if (!open && !saving()) props.onClose();
  };
  const visible = () => {
    const q = query().trim().toLowerCase();
    return (list() ?? []).filter(
      (model) =>
        (!props.chatOnly || (model.kind ?? "chat") === "chat") &&
        (!q || `${model.providerModel} ${model.label ?? ""}`.toLowerCase().includes(q)),
    );
  };
  const showManual = () => manual() || (list() !== undefined && (list() ?? []).length === 0);
  const facts = (model: AvailableModel) =>
    model.kind === "live-transcription"
      ? t().kindLiveAudio
      : model.kind === "transcription"
        ? t().kindAudio
        : model.contextWindow
          ? `${Math.round(model.contextWindow / 1000)}k ${t().ctxShort}`
          : "";

  const picks = () => {
    const available = list() ?? [];
    return [
      ...new Map(
        [
          ...selected().map((providerModel) => available.find((model) => model.providerModel === providerModel) ?? { providerModel }),
          ...(showManual() && manualId().trim()
            ? [
                {
                  providerModel: manualId().trim(),
                  kind: manualKind(),
                  contextWindow: manualKind() === "decision" ? (decisionContext() ?? undefined) : undefined,
                },
              ]
            : []),
        ].map((model) => [model.providerModel, model]),
      ).values(),
    ];
  };
  const count = () => picks().length;
  const proposed = () =>
    proposeAiModelIds(
      props.providerId,
      picks().map((model) => model.providerModel),
      modelIds() ?? [],
      ids(),
    );
  const idValid = (providerModel: string) => {
    const id = proposed()[providerModel];
    return Boolean(id) && !(modelIds() ?? []).includes(id!) && Object.values(proposed()).filter((other) => other === id).length === 1;
  };
  const idsValid = () => picks().every((model) => idValid(model.providerModel));
  const addMutation = mutation.create({
    onBefore: () => ({ intent: { count: count(), proposed: proposed(), picks: picks() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      if (!intent.count || knownIds.loading() || !!knownIds.error() || modelIds() === undefined || !idsValid()) return;

      setError("");
      setRefused({});
      const body = intent.picks.map((model) => ({
        id: intent.proposed[model.providerModel]!,
        providerModel: model.providerModel,
        label: model.label ?? (model.providerModel.split("/").at(-1) || model.providerModel),
        kind: props.providerType === "vllm-realtime" ? ("live-transcription" as const) : (model.kind ?? ("chat" as const)),
        capabilities:
          props.providerType === "vllm-realtime" || model.kind === "live-transcription"
            ? ["live-transcription" as const]
            : model.kind === "transcription"
              ? ["transcription" as const]
              : [],
        contextWindow: model.contextWindow ?? null,
        ...(model.outputTokenLimit ? { outputTokenLimit: model.outputTokenLimit } : {}),
      }));
      const type = props.providerType;
      const foreign = type && body.find((model) => !aiProviderRuns({ type }, model.kind));
      if (foreign) return fail(t().modelNotHere({ p: foreign.label }));
      const fields = Object.fromEntries(
        body.flatMap((model) => {
          const said = {
            ...(model.kind === "decision" && !model.contextWindow ? { contextWindow: t().contextMissing } : {}),
            ...newModelRefused(t(), model),
          };
          return Object.keys(said).length ? [[model.providerModel, said]] : [];
        }),
      );
      const [first] = Object.entries(fields);
      if (first) {
        const [providerModel, said] = first;
        setRefused(fields);
        if (said.id) setAdvanced(true);
        // the context window has a field for a model entered by hand; the provider's list says it for the others
        const shown = said.id ?? (providerModel === manualId().trim() ? said.contextWindow : undefined);
        if (!shown) return fail(`${providerModel}: ${Object.values(said)[0]}`);
        setError(t().checkMarked);
        return revealField([shown], () => fail(`${providerModel}: ${shown}`));
      }
      try {
        const created = await readAiAdmin<{ models: { id: string }[] }>(
          await aiAdminApi.providers[":id"].models.$post(
            { param: { id: props.providerId }, json: body },
            { init: { signal: abortSignal } },
          ),
          t().saveFailed,
        );
        toast(t().addedToast({ p: created.models.length }), { status: "ok" });
        return reloadAiArea(aiAreaHref({ sec: "providers", p: props.providerId, m: created.models[0]?.id ?? "" }));
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        const taken = failure instanceof AiAdminError && failure.code === "id_taken";
        // the IDs in use are read again, so the next try proposes free ones
        if (taken) void refetchIds();
        const reason = failureReason(t(), failure);
        fail(taken ? t().modelIdUnique : (connectionLost(failure) ?? (reason ? withReason(t().saveFailedShort, reason) : t().saveFailed)));
        throw failure;
      }
    },
  });
  const add = async () => addMutation.mutate();
  const decision = () => props.providerType === "openai-compatible" && manualKind() === "decision";

  return (
    <Dialog
      title={t().amTitle({ p: props.providerLabel })}
      open={props.open}
      onOpenChange={close}
      dismissible={!saving()}
      foot={
        <>
          <Show when={!showManual()}>
            <Button variant="text" icon="pencil" disabled={saving()} onClick={() => setManual(true)}>
              {t().amManual}
            </Button>
          </Show>
          <Button disabled={saving()} onClick={() => close(false)}>
            {t().cancel}
          </Button>
          <Button
            variant="primary"
            icon="plus"
            disabled={count() === 0 || knownIds.loading() || !!knownIds.error() || modelIds() === undefined || !idsValid()}
            mutation={addMutation}
            failed={false}
            action={() => void add()}
          >
            {t().amAddN({ p: count() })}
          </Button>
        </>
      }
    >
      <Show when={showManual()}>
        <Field label={t().amManual}>
          <Input
            value={manualId()}
            placeholder={t().amManualPh}
            spellcheck={false}
            autocapitalize="off"
            disabled={saving()}
            onInput={(value) => {
              setManualId(value);
              setRefused({});
            }}
          />
        </Field>
        <Show when={props.providerType === "openai-compatible"}>
          <Choice
            name="manual-kind"
            label={t().kind}
            value={manualKind()}
            disabled={saving()}
            options={[
              { value: "chat", label: t().kindChat },
              { value: "decision", label: t().kindDecision },
            ]}
            onChange={(value) => setManualKind(value === "decision" ? "decision" : "chat")}
          />
          <Show when={decision()}>
            <Field label={t().ctx} hint={t().decisionHelp} error={refused()[manualId().trim()]?.contextWindow} required>
              <Input
                type="number"
                min={1}
                value={decisionContext() === null ? "" : String(decisionContext())}
                disabled={saving()}
                onInput={(value) => {
                  setDecisionContext(value === "" ? null : Number(value));
                  setRefused({});
                }}
              />
            </Field>
          </Show>
        </Show>
      </Show>
      <Show when={availableLoading() && list()?.length !== 0}>
        <Loading rows={list()?.length ?? 1} lines={2} />
      </Show>
      <Show when={availableFailed()}>
        <Notice
          tone="bad"
          title={t().amFail}
          actions={[
            { label: t().amManual, icon: "pencil", onClick: () => setManual(true) },
            { label: t().retry, icon: "refresh", onClick: () => void refetch() },
          ]}
        >
          {t().listFailBanner}
        </Notice>
      </Show>
      <Show when={list() !== undefined && (list() ?? []).length === 0}>
        <Empty quiet text={t().amEmpty} />
      </Show>
      <Show when={!availableLoading() && list() !== undefined && (list() ?? []).length > 0}>
        <Input type="search" icon="search" label={t().amSearch} placeholder={t().amSearch} value={query()} onInput={setQuery} />
        {/* k2b-ui gap: a list of choices with a quiet second line (Check has one label); the facts follow the name */}
        {/* k2b-ui gap: virtual Table (MW, #4211); a provider offers hundreds of models, so the first matches show and the search reaches the rest */}
        <For each={capped(visible())}>
          {(model) => {
            const added = () => props.existing.includes(model.providerModel);
            return (
              <Check
                label={[
                  model.label ?? model.providerModel,
                  model.label ? model.providerModel : "",
                  facts(model),
                  added() ? t().amAdded : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
                checked={added() || selected().includes(model.providerModel)}
                disabled={added() || saving()}
                onChange={(checked) =>
                  setSelected((current) =>
                    checked ? [...current, model.providerModel] : current.filter((entry) => entry !== model.providerModel),
                  )
                }
              />
            );
          }}
        </For>
        <CappedNote total={visible().length} />
      </Show>
      <Show when={count() > 0}>
        <Disclosure title={t().advanced} open={advanced()} onOpenChange={setAdvanced}>
          <For each={picks()}>
            {(model) => (
              <Field
                label={`${t().modelId} · ${model.providerModel}`}
                hint={t().modelIdHelp}
                error={idValid(model.providerModel) ? refused()[model.providerModel]?.id : t().modelIdUnique}
              >
                <Input
                  value={proposed()[model.providerModel] ?? ""}
                  spellcheck={false}
                  autocapitalize="off"
                  disabled={saving()}
                  onInput={(value) => {
                    setIds((current) => ({ ...current, [model.providerModel]: aiSlug(value) }));
                    setRefused({});
                  }}
                />
              </Field>
            )}
          </For>
        </Disclosure>
      </Show>
      <Show when={knownIds.error()}>
        <Failed text={t().loadFailed} onRetry={() => void refetchIds()} />
      </Show>
      <FailedLine
        ref={(element) => {
          failedLine = element;
        }}
        words={error()}
        known={[t().saveFailed, t().modelIdUnique, t().checkMarked]}
      />
    </Dialog>
  );
}
