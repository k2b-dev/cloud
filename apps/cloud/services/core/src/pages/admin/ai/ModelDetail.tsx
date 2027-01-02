import { accessMessages, PrincipalPicker } from "@k2b/cloud/access/v2";
import type { AccessEntry, Principal } from "@k2b/cloud/contracts";
import { AccessEntrySchema } from "@k2b/cloud/contracts";
import {
  type AiModel,
  AiModelIconSchema,
  type AiModelIcon as AiModelIconSetting,
  AiModelSchema,
  type AiModelSlot,
  type AiModelUsage,
  type AiModelVariant,
  type AiProvider,
  AiVariantSchema,
  hasBillableAiPricing,
  principalLabel,
} from "@k2b/cloud/shared";
import { mutation } from "@k2b/stdlib/solid";
import { EmojiPicker } from "@k2b/ui";
import {
  Bar,
  Button,
  Cells,
  Check,
  Choice,
  Disclosure,
  Facts,
  Field,
  ImageInput,
  Inline,
  Input,
  Menu,
  Notice,
  Pane,
  Popover,
  Row,
  Section,
  Table,
  Text,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { z } from "zod";
import { revealError, revealField } from "../_area/reveal-error";
import { aiAreaHref } from "./area";
import { aiAdminApi, asAiModelConflict, readAiAdmin, reloadAiArea } from "./client";
import { ConflictNotice } from "./conflict";
import { aiAreaMessages } from "./messages";
import { PriceFields, tokenDraft, tokenPricing } from "./PriceFields";
import { type AiAreaMessages, aiProviderState, aiSlotLabel, isAiModelClass } from "./presentation";
import { providerMoved, storedProvider } from "./provider-dialogs";
import { AiProviderNotice } from "./provider-notice";
import {
  failureReason,
  hasOwnValues,
  type ModelRefused,
  missingLimits,
  modelRefused,
  modelRefusedByServer,
  refusedWithName,
} from "./refusals";
import { effortLabel } from "./variants";

export type AiModelDetailData = AiModel & { variants: AiModelVariant[]; access?: { entries: AccessEntry[]; revision: number } };
const DetailSchema = AiModelSchema.extend({
  variants: z.array(AiVariantSchema),
  access: z.object({ entries: z.array(AccessEntrySchema), revision: z.number() }).optional(),
});
type Grant = { principal: Principal; displayName?: string; avatarHash?: string | null; atRest?: true };

type Draft = ReturnType<typeof tokenDraft> & {
  enabled: boolean;
  label: string;
  description: string;
  icon: AiModelIconSetting;
  providerModel: string;
  kind: AiModel["kind"];
  tools: boolean;
  vision: boolean;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  temperature: number | null;
  maxLoadedTools: number | null;
  maxToolRounds: number | null;
  extraBody: string;
  priced: boolean;
  audioPerSecond: number | null;
  restricted: boolean;
  grants: Grant[];
};

const toDraft = (model: AiModelDetailData): Draft => {
  const entries = model.access?.entries ?? [];
  return {
    enabled: model.enabled,
    label: model.label,
    description: model.description,
    icon: model.icon,
    providerModel: model.providerModel,
    kind: model.kind,
    tools: model.capabilities.includes("tools"),
    vision: model.capabilities.includes("vision"),
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    temperature: model.temperature,
    maxLoadedTools: model.maxLoadedTools,
    maxToolRounds: model.maxToolRounds,
    extraBody: model.extraBody ? JSON.stringify(model.extraBody, null, 2) : "",
    priced: Boolean(model.pricing),
    ...tokenDraft(model.pricing),
    audioPerSecond: model.pricing && "audioPerSecond" in model.pricing ? model.pricing.audioPerSecond : null,
    restricted: !entries.some((entry) => entry.principal.type === "authenticated"),
    grants: entries
      .filter((entry) => entry.principal.type !== "authenticated")
      .map((entry) => ({
        principal: entry.principal,
        displayName: entry.displayName,
        avatarHash: entry.avatarHash,
        ...(entry.atRest ? { atRest: entry.atRest } : {}),
      })),
  };
};

const CONFLICT_FIELDS = [
  "enabled",
  "icon",
  "restricted",
  "grants",
  "label",
  "description",
  "providerModel",
  "kind",
  "tools",
  "vision",
  "contextWindow",
  "maxOutputTokens",
  "temperature",
  "maxLoadedTools",
  "maxToolRounds",
  "extraBody",
  "priced",
  "inputPerMillion",
  "outputPerMillion",
  "cacheReadPerMillion",
  "cacheWritePerMillion",
  "audioPerSecond",
] as const;

/** The fields under "Advanced", which opens when one of them is refused. */
const ADVANCED = ["temperature", "maxLoadedTools", "maxToolRounds", "extraBody"] as const;
/** What decides whether the type, the capabilities and the limits are right. */
const LEADING = ["kind", "vision", "priced", "inputPerMillion", "outputPerMillion", "cacheWritePerMillion"];
const LED = ["kind", "capabilities", "contextWindow", "maxOutputTokens"];

/** An uploaded icon becomes a 64 px picture (the people's chooser shows it at most that large). */
const readImage = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 64;
      const context = canvas.getContext("2d");
      if (!context) return reject(new Error("canvas"));
      const scale = Math.max(64 / image.width, 64 / image.height);
      context.drawImage(image, (64 - image.width * scale) / 2, (64 - image.height * scale) / 2, image.width * scale, image.height * scale);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/webp", 0.85));
    };
    image.onerror = () => reject(new Error("image"));
    image.src = url;
  });

export const aiMoney = (locale: string, value: number, unit: string, digits = 4) =>
  new Intl.NumberFormat(locale, {
    style: /^[a-z]{3}$/i.test(unit) ? "currency" : "decimal",
    currency: /^[a-z]{3}$/i.test(unit) ? unit : undefined,
    maximumFractionDigits: digits,
  }).format(value) + (/^[a-z]{3}$/i.test(unit) ? "" : ` ${unit}`);

const emojiOf = (icon: AiModelIconSetting) => (icon.kind === "emoji" ? icon.emoji : "✨");
const imageOf = (icon: AiModelIconSetting) => (icon.kind === "image" && icon.dataUrl ? icon.dataUrl : null);
const numberText = (value: number | null) => (value === null ? "" : String(value));
const numberOf = (value: string) => (value.trim() === "" ? null : Number(value));
const slotName = (t: AiAreaMessages, slot: AiModelSlot) =>
  isAiModelClass(slot) ? t.classWord({ p: aiSlotLabel(t, slot) }) : aiSlotLabel(t, slot);

/**
 * A3: one model as the detail beside its provider's models: what it did in the last 14 days, then its variants, what
 * people see, prices, budget, access and the technical details. "Speichern" in its head saves all of it with the
 * revision it was read at; someone else's save becomes a choice per field.
 */
export default function ModelDetail(props: {
  provider: AiProvider;
  model: AiModelDetailData;
  usage: AiModelUsage | null;
  slots: AiModelSlot[];
  /** Which variant fills each slot, for the classes a variant row names. */
  assignments: Partial<Record<AiModelSlot, string | null>>;
  accountingUnit: string | null;
  back: { label: string; href: string };
  onVariant: (variant?: AiModelVariant) => void;
  onDelete: () => void;
}) {
  const locale = useLocale();
  const t = () => aiAreaMessages.resolve([locale()]).t;
  const toast = useToast();
  const [base, setBase] = createSignal(props.model);
  const [provider, setProvider] = createSignal(props.provider);
  const [draft, setDraft] = createSignal(toDraft(props.model));
  const saving = () => saveMutation.loading();
  const testing = () => testMutation.loading();
  const [error, showError] = createSignal<{ title: string; reason?: string }>();
  let failedNotice: HTMLDivElement | undefined;
  // the deeds stand in the head and the words at the top of the page, which may be scrolled away
  const setError = (failed: { title: string; reason?: string }) => {
    showError(failed);
    revealError(() => failedNotice);
  };
  // an upload is chosen before its file: the choice shows the picker while the draft keeps the icon it had
  const [iconChoice, setIconChoice] = createSignal<AiModelIconSetting["kind"] | null>(null);
  const [refused, setRefused] = createSignal<ModelRefused>({});
  const [advanced, setAdvanced] = createSignal(false);
  /** Says at its field what the server would refuse, and brings the first of them into view. */
  const refuse = (fields: ModelRefused) => {
    setRefused(fields);
    if (ADVANCED.some((field) => fields[field])) setAdvanced(true);
    if (fields.icon) setIconChoice("image");
    // an audio model hides fields it still sends
    revealField(Object.values(fields), () => setError({ title: t().saveFailed, reason: refusedWithName(t(), fields) }));
  };
  /**
   * What `ImageInput` says itself about a file it cannot take comes into view, so the page does not say it again: at once
   * for the type of the file, else once it was read.
   */
  const revealPicture = () =>
    revealError(() => document.querySelector<HTMLElement>('[data-k2-part="ImageInput"] [role="alert"]') ?? undefined);
  const picked = (event: Event) => event.target instanceof HTMLInputElement && event.target.type === "file" && revealPicture();
  onMount(() => {
    document.addEventListener("change", picked);
    onCleanup(() => document.removeEventListener("change", picked));
  });
  /** The classes and tools a model or a variant of it is set for. */
  const slotsOf = (model: Pick<AiModelDetailData, "variants">) =>
    (Object.keys(props.assignments) as AiModelSlot[]).filter((slot) =>
      model.variants.some((variant) => variant.id === props.assignments[slot]),
    );
  const [conflict, setConflict] = createSignal<ReturnType<typeof asAiModelConflict<AiModelDetailData>>>(null);

  const providerState = () => aiProviderState(provider());
  const audio = () => draft().kind === "transcription" || draft().kind === "live-transcription";
  const chat = () => draft().kind === "chat";
  const pricing = (value: Draft) =>
    !value.priced
      ? null
      : value.kind === "transcription" || value.kind === "live-transcription"
        ? value.audioPerSecond === null
          ? null
          : { audioPerSecond: value.audioPerSecond }
        : tokenPricing(value);
  const incompletePrice = () => draft().priced && !pricing(draft());
  const limitsMissing = () => {
    const missing = missingLimits({ ...draft(), pricing: pricing(draft()), outputTokenLimit: base().outputTokenLimit }, base().variants);
    return missing.contextWindow || missing.maxOutputTokens;
  };
  const unit = () => props.accountingUnit ?? "";
  const update = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    // a field is no longer refused once it changes, nor is what the type and the prices ask for once those change
    const changed = [...Object.keys(patch), ...(LEADING.some((key) => key in patch) ? LED : [])];
    setRefused((fields) => Object.fromEntries(Object.entries(fields).filter(([field]) => !changed.includes(field))));
  };
  const dirty = () => JSON.stringify(draft()) !== JSON.stringify(toDraft(base()));

  const patchFrom = (value: Draft) => {
    let extraBody: Record<string, unknown> | null = null;
    if (value.kind === "chat" && value.extraBody.trim()) {
      const parsed: unknown = JSON.parse(value.extraBody);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new SyntaxError("object");
      extraBody = parsed as Record<string, unknown>;
    }
    return {
      label: value.label.trim(),
      description: value.description.trim(),
      icon: value.icon,
      providerModel: value.providerModel.trim(),
      kind: value.kind,
      capabilities:
        value.kind === "transcription" || value.kind === "live-transcription"
          ? [value.kind]
          : [...(value.kind === "chat" && value.tools ? ["tools" as const] : []), ...(value.vision ? ["vision" as const] : [])],
      contextWindow: value.contextWindow,
      maxOutputTokens: value.kind === "decision" ? null : value.maxOutputTokens,
      temperature: value.kind === "decision" ? null : value.temperature,
      maxLoadedTools: value.kind === "decision" ? null : value.maxLoadedTools,
      maxToolRounds: value.kind === "decision" ? null : value.maxToolRounds,
      // only a chat model shows this field, and the server takes it from no other
      extraBody: value.kind === "chat" ? extraBody : null,
      pricing: pricing(value),
      enabled: value.enabled,
    };
  };

  const accessDraft = (value: Draft, current: AiModelDetailData) => {
    const before = toDraft(current);
    if (before.restricted === value.restricted && JSON.stringify(before.grants) === JSON.stringify(value.grants)) return undefined;
    return {
      expectedRevision: current.access?.revision ?? null,
      entries: value.restricted
        ? value.grants.map((grant) => ({ principal: grant.principal, permission: "read" as const }))
        : [{ principal: { type: "authenticated" } as Principal, permission: "read" as const }],
    };
  };

  const saveMutation = mutation.create({
    mutation: async ([value, current]: [value: ReturnType<typeof draft>, current: ReturnType<typeof base>], { abortSignal }) => {
      showError(undefined);
      setRefused({});
      let patch: ReturnType<typeof patchFrom>;
      try {
        patch = patchFrom(value);
      } catch {
        refuse({ extraBody: t().extraParamsInvalid });
        return;
      }
      const fields = modelRefused(t(), patch, {
        provider: provider(),
        variants: current.variants,
        slots: slotsOf(current),
        outputTokenLimit: current.outputTokenLimit,
      });
      if (Object.keys(fields).length) return refuse(fields);

      try {
        const access = accessDraft(value, current);
        await readAiAdmin<AiModel>(
          await aiAdminApi.models[":id"].$patch(
            {
              param: { id: current.id },
              json: { revision: current.revision, ...patch, ...(access ? { access } : {}) },
            },
            { init: { signal: abortSignal } },
          ),
          t().saveFailed,
        );
        toast(t().saved, { status: "ok" });
        return reloadAiArea();
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        const found = asAiModelConflict<AiModelDetailData>(failure, DetailSchema);
        const fields = modelRefusedByServer(t(), failure);
        if (found) setConflict(found);
        else if (fields) refuse(fields);
        else setError({ title: t().saveFailed, reason: failureReason(t(), failure) });
        throw failure;
      }
    },
  });
  const save = async (value = draft(), current = base()) => saveMutation.mutate([value, current]);

  const testMutation = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      try {
        await readAiAdmin(
          await aiAdminApi.providers[":id"].test.$post({ param: { id: provider().id } }, { init: { signal: abortSignal } }),
          t().loadFailed,
        );
        return reloadAiArea();
      } catch (failure) {
        if (!abortSignal.aborted) setError({ title: t().testFailed, reason: failureReason(t(), failure) });
        throw failure;
      }
    },
  });
  const test = async () => testMutation.mutate();

  const variantSlots = (variantId: string) =>
    (Object.keys(props.assignments) as AiModelSlot[]).filter((slot) => props.assignments[slot] === variantId);
  const priceText = (price: AiModel["pricing"]) => {
    if (!price) return t().inherited;
    if (!unit()) return t().noDataShort;
    return "audioPerSecond" in price
      ? aiMoney(locale(), price.audioPerSecond, unit(), 6) + " / s"
      : aiMoney(locale(), price.inputPerMillion, unit(), 6) + " / " + aiMoney(locale(), price.outputPerMillion, unit(), 6);
  };
  const example = () => {
    const value = draft();
    if (value.inputPerMillion === null || value.outputPerMillion === null) return "";
    return t().example({ p: aiMoney(locale(), value.inputPerMillion * 0.01 + value.outputPerMillion * 0.002, unit()) });
  };
  const stats = () => props.usage?.stats;
  const unpricedChat = () => chat() && !hasBillableAiPricing(pricing(draft()));
  const kinds = () => [
    { value: "chat", label: t().kindChat },
    ...(provider().type === "openai-compatible" ? [{ value: "decision", label: t().kindDecision }] : []),
    // Audio is unavailable on providers without a data-protection commitment.
    ...(provider().dataBoundary === "restricted"
      ? []
      : [
          { value: "transcription", label: t().kindAudio },
          { value: "live-transcription", label: t().kindLiveAudio },
        ]),
  ];
  /** What stands in the way of another type, before a person tries: the same facts and names as the refusal. */
  const kindHint = () => {
    const slots = slotsOf(base()).map((slot) => aiSlotLabel(t(), slot));
    const hints = [
      ...(hasOwnValues(base().variants) || hasOwnValues(base().variants, true) ? [t().kindVariantsHint] : []),
      ...(slots.length ? [t().kindSetHint({ p: slots.join(", ") })] : []),
    ];
    return hints.join(" ") || t().kindHint;
  };
  const iconKind = () => iconChoice() ?? draft().icon.kind;

  return (
    <Pane
      detail
      label={props.model.label}
      back={props.back}
      scrollKey="admin-ai-model"
      head={
        <Bar
          start={
            // slot for #4208/#4223 (DP): the tinted object head (ObjectHead, #4360) with the model's mark (its picture, or its kind's symbol in its provider's colour); the name stands in
            <Text type="body">{props.model.label}</Text>
          }
          end={
            <>
              <Menu
                label={t().moreActions}
                items={[
                  {
                    label: t().testModel,
                    icon: "player-play",
                    disabled: providerState() !== "ok" || !chat() || saving() || testing(),
                    onClick: () => void test(),
                  },
                  { label: t().deleteModel, icon: "trash", danger: true, disabled: saving(), onClick: props.onDelete },
                ]}
              />
              <Button
                variant="primary"
                icon="check"
                keep
                disabled={!dirty() || Boolean(conflict()) || incompletePrice()}
                mutation={saveMutation}
                failed={false}
                action={() => void save()}
              >
                {t().save}
              </Button>
            </>
          }
        />
      }
    >
      <AiProviderNotice
        providerId={provider().id}
        providerLabel={provider().label}
        state={providerState()}
        status={provider().status}
        statusCode={provider().statusCode}
        statusMessage={provider().statusMessage}
        checkedAt={provider().statusCheckedAt}
      />
      {/* what the model did in the last 14 days, from the usage the page reads (identity B: key facts of the open object) */}
      <Cells>
        <Cells.Cell
          icon="message-2"
          label={t().answers14d}
          value={(stats()?.answers14d ?? 0).toLocaleString(locale())}
          meta={t().nChats({ p: (props.usage?.chats ?? 0).toLocaleString(locale()) })}
        />
        <Cells.Cell
          icon="coin"
          label={t().costPerAnswer}
          value={stats()?.avgCostPerAnswer != null ? aiMoney(locale(), stats()!.avgCostPerAnswer!, unit()) : t().noDataShort}
          meta={draft().priced ? priceText(base().pricing) : t().noPrices}
        />
        <Cells.Cell
          icon="clock"
          label={t().answerTime}
          value={
            stats()?.avgSecondsPerAnswer != null
              ? t().seconds({ p: stats()!.avgSecondsPerAnswer!.toLocaleString(locale(), { maximumFractionDigits: 1 }) })
              : t().noDataShort
          }
          meta={props.model.providerModel}
        />
      </Cells>
      <Show when={conflict()}>
        {(current) => (
          <ConflictNotice<Draft>
            conflict={current().conflict}
            moved={providerMoved(provider(), current().provider) && current().provider}
            fields={CONFLICT_FIELDS.map((key) => ({
              key,
              format:
                key === "icon"
                  ? (value: unknown) => {
                      const icon = AiModelIconSchema.parse(value);
                      return icon.kind === "emoji" ? icon.emoji : icon.kind === "image" ? t().iconUpload : t().iconProvider;
                    }
                  : key === "grants"
                    ? (value: unknown) =>
                        z
                          .array(AccessEntrySchema.pick({ principal: true, displayName: true, avatarHash: true }))
                          .parse(value)
                          .map((grant) => principalLabel(grant, locale()))
                          .join(", ")
                    : key === "restricted"
                      ? (value: unknown) => (value ? t().accessRestricted : t().accessAll)
                      : key === "enabled"
                        ? (value: unknown) => (value ? t().active : t().disabled)
                        : undefined,
              label: {
                enabled: t().enable,
                icon: t().iconLabel,
                restricted: t().accessRestricted,
                grants: t().access,
                label: t().displayName,
                description: t().description,
                providerModel: t().providerModelId,
                kind: t().kind,
                tools: t().capTools,
                vision: t().capVision,
                contextWindow: t().ctx,
                maxOutputTokens: t().maxOut,
                temperature: t().temperature,
                maxLoadedTools: t().toolLoaded,
                maxToolRounds: t().toolRounds,
                extraBody: t().extraParams,
                priced: t().setPrices,
                inputPerMillion: t().inPrice,
                outputPerMillion: t().outPrice,
                cacheReadPerMillion: t().cachedInput,
                cacheWritePerMillion: t().cacheWrite,
                audioPerSecond: t().priceSecond,
              }[key],
            }))}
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
              if (!moved) void save(merged, conflict.current);
              else if (dirty()) setError({ title: t().changesNotSaved, reason: `${t().checkModelProvider} ${storedProvider(t(), now)}` });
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
      <Show when={error()}>
        {(failed) => (
          <div ref={failedNotice}>
            <Notice tone="bad" title={failed().title}>
              {failed().reason}
            </Notice>
          </div>
        )}
      </Show>

      <Section
        icon="stairs-up"
        title={t().usedAs}
        actions={[{ label: t().editInRecs, href: aiAreaHref({ sec: "classes" }), forward: true }]}
      >
        <Text muted={props.slots.length === 0}>
          {props.slots.length ? props.slots.map((slot) => slotName(t(), slot)).join(" · ") : t().usedAsNone}
        </Text>
      </Section>

      <Show when={chat()}>
        <Section
          icon="versions"
          title={t().variants}
          count={base().variants.length}
          summary={t().variantsSub}
          actions={[{ label: t().addVariant, icon: "plus", disabled: saving(), onClick: () => props.onVariant() }]}
        >
          <Table
            virtual={{ lines: 2 }}
            label={t().variants}
            rows={base().variants}
            rowKey={(variant) => variant.id}
            open={(variant) => ({ onOpen: () => props.onVariant(variant) })}
            phone={(variant) => ({
              lines: [variant.label, `${effortLabel(t(), variant.reasoningEffort)} · ${priceText(variant.pricing)}`],
              time: variantSlots(variant.id)
                .map((slot) => aiSlotLabel(t(), slot))
                .join(", "),
            })}
            columns={[
              {
                title: t().colName,
                width: { min: 140, default: 180 },
                cell: (variant) => ({ lines: [variant.label, variant.id] }),
              },
              {
                title: t().colThinking,
                width: { min: 110, default: 130 },
                cell: (variant) => `${effortLabel(t(), variant.reasoningEffort)}${variant.extraBody ? " · JSON" : ""}`,
              },
              { title: t().colPrice, width: { min: 120, default: 150 }, drop: true, cell: (variant) => priceText(variant.pricing) },
              {
                title: t().colUse,
                rest: true,
                cell: (variant) =>
                  [...variantSlots(variant.id).map((slot) => aiSlotLabel(t(), slot)), ...(variant.showInPicker ? [] : [t().shownNo])].join(
                    " · ",
                  ),
              },
            ]}
          />
        </Section>
      </Show>

      <Section icon="user" title={t().forPeople}>
        {/* slot for #4208/#4223 (DP): the fields of this section and of the prices become Setting rows (name left, value at a fixed width) */}
        <Field label={t().active} hint={t().activeHint}>
          <Check
            switch
            label={draft().enabled ? t().on : t().off}
            checked={draft().enabled}
            disabled={saving()}
            onChange={(enabled) => update({ enabled })}
          />
        </Field>
        {/* each field has a hint at least as long as its errors, which then take the hint's room and move nothing */}
        <Field label={t().displayName} hint={t().displayNameHint} error={refused().label}>
          <Input value={draft().label} disabled={saving()} onInput={(label) => update({ label })} />
        </Field>
        <Field label={t().iconLabel} hint={t().iconHelp}>
          <Choice
            name="model-icon"
            value={iconKind()}
            disabled={saving()}
            options={[
              { value: "provider", label: t().iconProvider },
              { value: "emoji", label: t().iconEmoji },
              { value: "image", label: t().iconUpload },
            ]}
            onChange={(kind) => {
              setIconChoice(kind === "image" ? "image" : null);
              if (kind === "provider") update({ icon: { kind: "provider" } });
              if (kind === "emoji" && draft().icon.kind !== "emoji") update({ icon: { kind: "emoji", emoji: "✨" } });
            }}
          />
        </Field>
        <Show when={iconKind() === "emoji"}>
          <Field label={t().chooseEmoji}>
            {/* k2b-ui gap: no emoji picker in v2; the v1 picker stands in a v2 popover */}
            <Popover
              label={t().chooseEmoji}
              title={t().chooseEmoji}
              content={<EmojiPicker label={t().chooseEmoji} onPick={(emoji) => update({ icon: { kind: "emoji", emoji } })} />}
            >
              {emojiOf(draft().icon)}
            </Popover>
          </Field>
        </Show>
        <Show when={iconKind() === "image"}>
          <Field label={t().iconUpload} hint={t().iconUploadHint} error={refused().icon}>
            <ImageInput
              value={imageOf(draft().icon)}
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              disabled={saving()}
              transform={(file) => {
                // what the server said about the picture before does not hold for the next one
                setRefused(({ icon: _, ...others }) => others);
                return readImage(file).finally(revealPicture);
              }}
              onChange={(dataUrl) => update({ icon: dataUrl ? { kind: "image", dataUrl } : { kind: "provider" } })}
            />
          </Field>
        </Show>
        <Field
          label={t().description}
          hint={`${t().descHelp} ${draft().description.length}/160`}
          error={!audio() && !draft().description.trim() ? t().noSubtitle : undefined}
        >
          <Input
            multiline
            maxLength={160}
            value={draft().description}
            disabled={saving()}
            onInput={(description) => update({ description })}
          />
        </Field>
      </Section>

      <Section icon="coin" title={t().prices} summary={audio() ? t().audioPrice : t().pricesSub}>
        <Field label={t().setPrices}>
          <Check
            switch
            label={draft().priced ? t().on : t().off}
            checked={draft().priced}
            disabled={saving()}
            onChange={(priced) => update({ priced })}
          />
        </Field>
        <Show when={draft().priced} fallback={<Notice tone="warn">{t().unpricedWarn}</Notice>}>
          <Show
            when={audio()}
            fallback={
              <PriceFields
                unit={props.accountingUnit}
                value={draft()}
                refused={refused()}
                example={example()}
                disabled={saving()}
                onChange={update}
              />
            }
          >
            <Field label={t().priceSecond} hint={t().priceHint} error={refused().audioPerSecond}>
              <Input
                type="number"
                min={0}
                value={numberText(draft().audioPerSecond)}
                disabled={saving()}
                end={<Text type="meta">{unit()} / s</Text>}
                onInput={(raw) => update({ audioPerSecond: numberOf(raw) })}
              />
            </Field>
          </Show>
          <Show when={incompletePrice()}>
            <Notice tone="warn">{t().incompletePrice}</Notice>
          </Show>
        </Show>
        <Show when={unpricedChat()}>
          <Notice tone="note">{t().automationPriceRequired}</Notice>
        </Show>
        <Show when={limitsMissing()}>
          <Notice tone="warn">{t().modelLimitsRequired}</Notice>
        </Show>
      </Section>

      <Show when={!audio()}>
        <Section
          icon="gauge"
          title={t().budget}
          actions={[{ label: t().openBudgets, href: aiAreaHref({ sec: "budgets" }), forward: true }]}
        >
          <Text>
            {t().budgetRules({ p: props.usage?.budgetRules.length ?? 0 })}{" "}
            {(props.usage?.budgetRules ?? []).map((rule) => rule.label).join(" · ")}
          </Text>
          <Show when={(props.usage?.peopleAtLimit ?? 0) > 0}>
            <Notice tone="warn" icon="gauge">
              {t().atLimit({ p: props.usage?.peopleAtLimit ?? 0 })}
            </Notice>
          </Show>
        </Section>
      </Show>

      <Section icon="lock-access" title={t().access} summary={t().accessSub}>
        <Show
          when={provider().dataBoundary !== "restricted"}
          fallback={
            <>
              <Notice tone="warn" icon="shield-off">
                {t().accessAppsOnly}
              </Notice>
              <Facts items={[{ label: t().modelId, value: base().id, mono: true, copy: base().id }]} />
            </>
          }
        >
          <Field label={t().accessQuestion}>
            <Choice
              cards
              name="model-access"
              value={draft().restricted ? "restricted" : "all"}
              disabled={saving()}
              options={[
                { value: "all", label: t().accessAll, meta: t().accessAllEffect, mark: { icon: "users" } },
                { value: "restricted", label: t().accessRestricted, meta: t().accessRestrictedEffect, mark: { icon: "user-check" } },
              ]}
              onChange={(value) => update({ restricted: value === "restricted" })}
            />
          </Field>
          {/* the picker keeps its room while everyone may use the model, so the choice moves nothing below it */}
          <Field.Swap
            shown={draft().restricted ? "restricted" : "all"}
            versions={{
              all: null,
              restricted: (
                <>
                  <For each={draft().grants}>
                    {(grant, index) => (
                      <Row
                        avatar={{ name: principalLabel(grant, locale()) }}
                        lines={
                          grant.atRest
                            ? [principalLabel(grant, locale()), accessMessages.resolve([locale()]).t.atRest]
                            : [principalLabel(grant, locale())]
                        }
                        end={
                          <Button
                            danger
                            variant="ghost"
                            icon="x"
                            label={t().delete}
                            disabled={saving()}
                            onClick={() => update({ grants: draft().grants.filter((_, position) => position !== index()) })}
                          />
                        }
                      />
                    )}
                  </For>
                  {/* one pick adds one row above; the picker holds nothing itself */}
                  <PrincipalPicker
                    label={t().addPrincipalLabel}
                    single
                    value={[]}
                    existing={draft().grants.map((grant) => grant.principal)}
                    allowServiceAccounts
                    disabled={saving()}
                    onChange={([picked]) => {
                      if (picked)
                        update({
                          grants: [
                            ...draft().grants,
                            { principal: picked.principal, displayName: picked.display.displayName, avatarHash: picked.display.avatarHash },
                          ],
                        });
                    }}
                  />
                </>
              ),
            }}
          />
        </Show>
      </Section>

      <Section icon="cpu" title={t().modelSec}>
        {/* slot for #4208/#4223 (DP): the fields of this section and its advanced part become Setting rows (name left, value at a fixed width) */}
        <Field label={t().providerModelId} hint={t().providerModelHint} error={refused().providerModel}>
          <Input
            value={draft().providerModel}
            spellcheck={false}
            autocapitalize="off"
            disabled={saving()}
            onInput={(providerModel) => update({ providerModel })}
          />
        </Field>
        <Field label={t().kind} hint={kindHint()} error={refused().kind}>
          <Choice
            name="model-kind"
            value={draft().kind}
            disabled={saving()}
            options={kinds()}
            onChange={(value) => {
              const kind = kinds().find((option) => option.value === value)?.value;
              if (kind === "chat" || kind === "decision" || kind === "transcription" || kind === "live-transcription") update({ kind });
            }}
          />
        </Field>
        <Show when={!audio()}>
          <Field label={t().caps} hint={draft().kind === "decision" ? t().decisionHelp : t().capsHelp} error={refused().capabilities}>
            <Inline>
              <Show when={chat()}>
                <Check label={t().capTools} checked={draft().tools} disabled={saving()} onChange={(tools) => update({ tools })} />
              </Show>
              <Check label={t().capVision} checked={draft().vision} disabled={saving()} onChange={(vision) => update({ vision })} />
            </Inline>
          </Field>
          <Field label={t().ctx} hint={t().ctxHint} error={refused().contextWindow}>
            <Input
              type="number"
              min={1}
              value={numberText(draft().contextWindow)}
              placeholder={t().providerDefault}
              disabled={saving()}
              end={<Text type="meta">{t().tokens}</Text>}
              onInput={(value) => update({ contextWindow: numberOf(value) })}
            />
          </Field>
          <Show when={chat()}>
            <Field label={t().maxOut} hint={t().maxOutHelp} error={refused().maxOutputTokens}>
              <Input
                type="number"
                min={1}
                value={numberText(draft().maxOutputTokens)}
                placeholder={t().providerDefault}
                disabled={saving()}
                end={<Text type="meta">{t().tokens}</Text>}
                onInput={(value) => update({ maxOutputTokens: numberOf(value) })}
              />
            </Field>
          </Show>
        </Show>
        <Facts items={[{ label: t().modelId, value: base().id, mono: true, copy: base().id, hint: t().modelIdHelp }]} />
      </Section>

      <Show when={chat()}>
        <Disclosure title={t().advanced} open={advanced()} onOpenChange={setAdvanced}>
          <Field label={t().temperature} hint={t().temperatureHelp} error={refused().temperature}>
            <Input
              type="number"
              min={0}
              max={2}
              value={numberText(draft().temperature)}
              placeholder={t().providerDefault}
              disabled={saving()}
              onInput={(value) => update({ temperature: numberOf(value) })}
            />
          </Field>
          <Field label={t().toolLoaded} hint={t().unlimitedHint} error={refused().maxLoadedTools}>
            <Input
              type="number"
              min={0}
              value={numberText(draft().maxLoadedTools)}
              placeholder={t().unlimited}
              disabled={saving()}
              onInput={(value) => update({ maxLoadedTools: numberOf(value) })}
            />
          </Field>
          <Field label={t().toolRounds} hint={t().unlimitedHint} error={refused().maxToolRounds}>
            <Input
              type="number"
              min={0}
              value={numberText(draft().maxToolRounds)}
              placeholder={t().unlimited}
              disabled={saving()}
              onInput={(value) => update({ maxToolRounds: numberOf(value) })}
            />
          </Field>
          <Field label={t().extraParams} hint={t().extraParamsHelp} error={refused().extraBody}>
            <Input
              multiline
              value={draft().extraBody}
              spellcheck={false}
              placeholder='{ "top_p": 0.9 }'
              disabled={saving()}
              onInput={(extraBody) => update({ extraBody })}
            />
          </Field>
        </Disclosure>
      </Show>
    </Pane>
  );
}
