import { type AiModel, type AiModelSlot, type AiModelVariant, type AiProvider, AiVariantSchema } from "@k2b/cloud/shared";
import { mutation, query } from "@k2b/stdlib/solid";
import { announce, Button, Check, Dialog, Disclosure, Facts, Field, Input, Notice, Select, Text, useLocale, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import { FailedLine } from "../_area/FailedLine";
import { connectionLost, withReason } from "../_area/failure";
import { revealError, revealField } from "../_area/reveal-error";
import { aiAdminApi, aiSlug, asAiModelConflict, readAiAdmin, reloadAiArea } from "./client";
import { ConflictNotice } from "./conflict";
import { aiAreaMessages } from "./messages";
import { PriceFields, tokenDraft, tokenPricing } from "./PriceFields";
import { type AiAreaMessages, aiProviderTypeInfo, aiSlotLabel } from "./presentation";
import { providerMoved, storedProvider } from "./provider-dialogs";
import { failureReason, refusedWithName, type VariantRefused, variantRefused, variantRefusedByServer } from "./refusals";

const EFFORTS = ["", "none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const CUSTOM = "__custom";

export const effortLabel = (t: AiAreaMessages, effort: string | null): string =>
  (
    ({
      "": t.eff_default,
      none: t.eff_none,
      minimal: t.eff_minimal,
      low: t.eff_low,
      medium: t.eff_medium,
      high: t.eff_high,
      xhigh: t.eff_xhigh,
      max: t.eff_max,
    }) as Record<string, string>
  )[effort ?? ""] ?? (effort as string);

type Draft = ReturnType<typeof tokenDraft> & {
  label: string;
  reasoningEffort: string;
  hint: string;
  ownPrice: boolean;
  ownOut: boolean;
  maxOutputTokens: number | null;
  showInPicker: boolean;
  extraBody: string;
};

const toDraft = (variant?: AiModelVariant): Draft => ({
  label: variant?.label ?? "",
  reasoningEffort: variant?.reasoningEffort ?? "",
  hint: variant?.hint ?? "",
  ownPrice: Boolean(variant?.pricing),
  ...tokenDraft(variant?.pricing),
  ownOut: Boolean(variant?.maxOutputTokens),
  maxOutputTokens: variant?.maxOutputTokens ?? null,
  showInPicker: variant?.showInPicker ?? true,
  extraBody: variant?.extraBody ? JSON.stringify(variant.extraBody, null, 2) : "",
});

const numberText = (value: number | null) => (value === null ? "" : String(value));
const numberOf = (value: string) => (value.trim() === "" ? null : Number(value));

/**
 * B3: a variant inherits everything from its model except the thinking level and what it overrides. The dialog is
 * the screen's; `onDelete` hands a stored variant over to the delete dialog.
 */
export function VariantDialog(props: {
  unit: string | null;
  open: boolean;
  onClose: () => void;
  model: AiModel & { variants: AiModelVariant[] };
  provider: AiProvider;
  variant?: AiModelVariant;
  onDelete: (variant: AiModelVariant) => void;
}) {
  const locale = useLocale();
  const t = () => aiAreaMessages.resolve([locale()]).t;
  const toast = useToast();
  const [base, setBase] = createSignal(props.variant);
  const [provider, setProvider] = createSignal(props.provider);
  // the provider the person checks before the variant goes to it
  const [unchecked, setUnchecked] = createSignal<AiProvider | null>(null);
  let uncheckedNotice: HTMLDivElement | undefined;
  const [draft, setDraft] = createSignal(toDraft(props.variant));
  const [custom, setCustom] = createSignal(
    Boolean(props.variant?.reasoningEffort && !EFFORTS.some((effort) => effort === props.variant?.reasoningEffort)),
  );
  const saving = () => saveMutation.loading();
  const [error, setError] = createSignal("");
  let failedLine: HTMLDivElement | undefined;
  const [refused, setRefused] = createSignal<VariantRefused>({});
  const [advanced, setAdvanced] = createSignal(false);
  const fail = (words: string) => {
    setError(words);
    announce(words, { assertive: true });
    revealError(() => failedLine);
  };
  /** Says at its field what the server would refuse, and brings the first of them into view. */
  const refuse = (fields: VariantRefused) => {
    setRefused(fields);
    if (fields.extraBody) setAdvanced(true);
    if (fields.model) return fail(fields.model);
    // the output limit and the prices stand here only while the variant has its own
    revealField(Object.values(fields), () => fail(withReason(t().saveFailedShort, refusedWithName(t(), fields))));
  };
  const [conflict, setConflict] = createSignal<ReturnType<typeof asAiModelConflict<AiModelVariant>>>(null);
  const close = (open: boolean) => {
    if (!open && !saving()) props.onClose();
  };
  const usage = query.create({
    source: () => props.variant?.id,
    enabled: () => props.open && !!props.variant,
    load: async (id, { abortSignal }) => ({
      id,
      assignments: id
        ? (
            await readAiAdmin<{ assignments: AiModelSlot[] }>(
              await aiAdminApi.variants[":id"].usage.$get({ param: { id } }, { init: { signal: abortSignal } }),
              t().loadFailed,
            )
          ).assignments
        : [],
    }),
  });
  const readFailed = createMemo<boolean>((failed) => Boolean(usage.error()) || (usage.refreshing() && failed), false);
  const currentUsage = () => (usage.data()?.id === props.variant?.id ? usage.data() : undefined);
  const slots = () => currentUsage()?.assignments;
  const usageLoading = () => (usage.loading() || usage.refreshing()) && !(currentUsage() && readFailed());
  const update = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    const changed = [...Object.keys(patch), ...("label" in patch ? ["slug"] : [])];
    setRefused((fields) => Object.fromEntries(Object.entries(fields).filter(([field]) => !changed.includes(field))));
  };
  const isStandard = () => props.variant?.id === props.model.id;
  const variantId = () => (props.variant ? props.variant.id : `${props.model.id}:${aiSlug(draft().label) || "…"}`);

  const body = (value: Draft) => {
    let extraBody: Record<string, unknown> | null = null;
    if (value.extraBody.trim()) {
      const parsed: unknown = JSON.parse(value.extraBody);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new SyntaxError("object");
      extraBody = parsed as Record<string, unknown>;
    }
    return {
      label: value.label.trim(),
      reasoningEffort: value.reasoningEffort.trim() || null,
      hint: value.hint.trim(),
      pricing: value.ownPrice ? tokenPricing(value) : null,
      maxOutputTokens: value.ownOut ? value.maxOutputTokens : null,
      showInPicker: value.showInPicker,
      extraBody,
    };
  };

  const saveMutation = mutation.create({
    onBefore: () => ({ intent: { base: base() } }),
    mutation: async ([value, revision]: [value: ReturnType<typeof draft>, revision: number | undefined], { abortSignal, intent }) => {
      let json: ReturnType<typeof body>;
      try {
        json = body(value);
      } catch {
        return refuse({ extraBody: t().extraParamsInvalid });
      }

      setError("");
      setUnchecked(null);
      const current = intent.base;
      const slug = aiSlug(value.label);
      const fields = variantRefused(t(), current ? json : { ...json, slug }, props.model);
      if (fields.maxOutputTokens && !value.ownOut) update({ ownOut: true });
      setRefused(fields);
      if (Object.keys(fields).length) return refuse(fields);
      try {
        if (current && revision !== undefined)
          await readAiAdmin(
            await aiAdminApi.variants[":id"].$patch(
              { param: { id: current.id }, json: { revision, ...json } },
              { init: { signal: abortSignal } },
            ),
            t().saveFailed,
          );
        else
          await readAiAdmin(
            await aiAdminApi.models[":id"].variants.$post(
              {
                param: { id: props.model.id },
                json: { ...json, slug, position: props.model.variants.length },
              },
              { init: { signal: abortSignal } },
            ),
            t().saveFailed,
          );
        toast(t().saved, { status: "ok" });
        return reloadAiArea();
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        const found = asAiModelConflict(failure, AiVariantSchema);
        const fields = variantRefusedByServer(t(), failure);
        if (found) setConflict(found);
        else if (fields) refuse(fields);
        else {
          const reason = failureReason(t(), failure);
          fail(connectionLost(failure) ?? (reason ? withReason(t().saveFailedShort, reason) : t().saveFailed));
        }
        throw failure;
      }
    },
  });
  const save = async (value = draft(), revision = base()?.revision) => saveMutation.mutate([value, revision]);

  const effortValue = () =>
    custom() ? CUSTOM : EFFORTS.some((effort) => effort === draft().reasoningEffort) ? draft().reasoningEffort : CUSTOM;
  const modelPrice = () =>
    props.model.pricing && "inputPerMillion" in props.model.pricing
      ? `${props.model.pricing.inputPerMillion} / ${props.model.pricing.outputPerMillion}`
      : t().noPrices;

  return (
    <Dialog
      title={props.variant ? t().editVariant : t().newVariant}
      open={props.open}
      onOpenChange={close}
      dismissible={!saving()}
      foot={
        <>
          <Show when={props.variant && !isStandard()}>
            <Button
              variant="text"
              danger
              icon="trash"
              disabled={saving()}
              onClick={() => {
                const variant = props.variant;
                if (variant && !saving()) props.onDelete(variant);
              }}
            >
              {t().deleteVariant}
            </Button>
          </Show>
          <Button disabled={saving()} onClick={() => close(false)}>
            {t().cancel}
          </Button>
          <Button
            variant="primary"
            icon="check"
            disabled={!draft().label.trim() || (draft().ownPrice && !tokenPricing(draft()))}
            mutation={saveMutation}
            failed={false}
            action={() => void save()}
          >
            {t().save}
          </Button>
        </>
      }
    >
      <Text muted>{props.model.label}</Text>
      <Show when={conflict()}>
        {(current) => (
          <ConflictNotice<Draft>
            conflict={current().conflict}
            moved={providerMoved(provider(), current().provider) && current().provider}
            fields={[
              { key: "label", label: t().variantName },
              { key: "reasoningEffort", label: t().thinkingLevel, format: (value) => effortLabel(t(), String(value ?? "")) },
              { key: "hint", label: t().hint },
              { key: "ownPrice", label: t().ownPrices },
              { key: "ownOut", label: t().ownOut },
              { key: "inputPerMillion", label: t().inPrice },
              { key: "outputPerMillion", label: t().outPrice },
              { key: "cacheReadPerMillion", label: t().cachedInput },
              { key: "cacheWritePerMillion", label: t().cacheWrite },
              { key: "maxOutputTokens", label: t().maxOut },
              { key: "showInPicker", label: t().showInPicker },
              { key: "extraBody", label: t().extraParams },
            ]}
            base={toDraft(base())}
            mine={draft()}
            theirs={toDraft(current().conflict.current)}
            busy={saving()}
            onMerge={(merged) => {
              const { conflict, provider: now } = current();
              const moved = providerMoved(provider(), now);
              setConflict(null);
              setBase(conflict.current);
              setProvider(now);
              setDraft(merged);
              // a model that another provider runs now gets nothing before the person has seen that provider
              if (!moved) return void save(merged, conflict.current.revision);
              setUnchecked(now);
              revealError(() => uncheckedNotice);
            }}
            onDiscard={() => {
              const theirs = current().conflict.current;
              setProvider(current().provider);
              setConflict(null);
              setBase(theirs);
              setDraft(toDraft(theirs));
            }}
          />
        )}
      </Show>
      <Show when={unchecked()}>
        {(now) => (
          <div ref={uncheckedNotice}>
            <Notice tone="bad" title={t().changesNotSaved}>
              {`${t().checkModelProvider} ${storedProvider(t(), now())}`}
            </Notice>
          </div>
        )}
      </Show>
      <Show when={usageLoading() || (slots() ?? []).length > 0}>
        <Facts
          loading={usageLoading()}
          items={[
            {
              label: t().delUsedAs,
              value: slots()?.length
                ? t().variantInUse({
                    p: slots()!
                      .map((slot) => aiSlotLabel(t(), slot))
                      .join(", "),
                  })
                : "",
            },
          ]}
        />
      </Show>
      <Show when={readFailed()}>
        <Notice tone="bad" actions={[{ label: t().retry, icon: "refresh", onClick: () => void usage.refresh() }]}>
          {t().loadFailed}
        </Notice>
      </Show>
      {/* each field has a hint at least as long as its errors, which then take the hint's room and move nothing */}
      <Field
        label={t().variantName}
        hint={props.variant ? t().variantNameHint : `${t().variantNameHint} ${t().variantIdHint}`}
        error={refused().label ?? refused().slug}
        required
      >
        <Input value={draft().label} placeholder={t().variantNamePh} disabled={saving()} onInput={(label) => update({ label })} />
      </Field>
      <Field label={t().thinkingLevel} hint={t().effField({ p: aiProviderTypeInfo(provider().type).effortField })}>
        <Select
          value={effortValue()}
          disabled={saving()}
          options={[
            ...EFFORTS.map((effort) => ({ value: effort, label: effortLabel(t(), effort) })),
            { value: CUSTOM, label: t().effCustom },
          ]}
          onChange={(value) => {
            if (value === CUSTOM) setCustom(true);
            else {
              setCustom(false);
              update({ reasoningEffort: value });
            }
          }}
        />
      </Field>
      <Show when={custom()}>
        <Field label={t().effCustom} hint={t().effortHint} error={refused().reasoningEffort}>
          <Input
            value={draft().reasoningEffort}
            spellcheck={false}
            disabled={saving()}
            onInput={(reasoningEffort) => update({ reasoningEffort })}
          />
        </Field>
      </Show>
      <Field label={t().hint} optional={t().optional}>
        <Input value={draft().hint} placeholder={t().hintPh} disabled={saving()} onInput={(hint) => update({ hint })} />
      </Field>
      <Check switch label={t().ownPrices} checked={draft().ownPrice} disabled={saving()} onChange={(ownPrice) => update({ ownPrice })} />
      <Show
        when={draft().ownPrice}
        fallback={
          <Text type="meta" muted>
            {t().fromModel({ p: modelPrice() })}
          </Text>
        }
      >
        <PriceFields value={draft()} refused={refused()} onChange={update} unit={props.unit} disabled={saving()} />
        <Show when={!tokenPricing(draft())}>
          <Notice tone="warn">{t().incompletePrice}</Notice>
        </Show>
      </Show>
      <Check switch label={t().ownOut} checked={draft().ownOut} disabled={saving()} onChange={(ownOut) => update({ ownOut })} />
      <Show
        when={draft().ownOut}
        fallback={
          <Text type="meta" muted>
            {t().fromModel({
              p: props.model.maxOutputTokens
                ? `${props.model.maxOutputTokens.toLocaleString(locale())} ${t().tokens}`
                : t().providerDefault,
            })}
          </Text>
        }
      >
        <Field label={t().maxOut} hint={t().maxOutHelp} error={refused().maxOutputTokens} optional={t().tokens}>
          <Input
            type="number"
            min={1}
            value={numberText(draft().maxOutputTokens)}
            disabled={saving()}
            onInput={(value) => update({ maxOutputTokens: numberOf(value) })}
          />
        </Field>
      </Show>
      <Field label={t().showInPicker} hint={t().showInPickerHelp}>
        <Check
          switch
          label={draft().showInPicker ? t().on : t().off}
          checked={draft().showInPicker}
          disabled={saving()}
          onChange={(showInPicker) => update({ showInPicker })}
        />
      </Field>
      <Disclosure title={t().advanced} open={advanced()} onOpenChange={setAdvanced}>
        <Field label={t().extraParams} hint={t().mergeHelp} error={refused().extraBody}>
          <Input
            multiline
            value={draft().extraBody}
            spellcheck={false}
            placeholder='{ "chat_template_kwargs": { "enable_thinking": false } }'
            disabled={saving()}
            onInput={(extraBody) => update({ extraBody })}
          />
        </Field>
        <Facts items={[{ label: t().variantId, value: variantId(), mono: true, copy: variantId(), hint: t().modelIdHelp }]} />
      </Disclosure>
      <FailedLine
        ref={(element) => {
          failedLine = element;
        }}
        words={error()}
        known={[t().saveFailed, t().variantNeedsContext, t().variantNeedsChat]}
      />
    </Dialog>
  );
}
