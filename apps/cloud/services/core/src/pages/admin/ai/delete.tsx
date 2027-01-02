import {
  type AiModel,
  AiModelSchema,
  type AiModelSlot,
  type AiModelUsage,
  type AiModelVariant,
  type AiProvider,
  AiVariantSchema,
  aiModelClassFallbackChain,
  aiModelSupportsSlot,
  aiReplacementProblem,
} from "@k2b/cloud/shared";
import { mutation, query } from "@k2b/stdlib/solid";
import { Button, Check, Dialog, Failed, Field, Loading, Notice, Row, Section, Select, useLocale } from "@k2b/ui/v2";
import { batch, createSignal, For, Show } from "solid-js";
import { revealError } from "../_area/reveal-error";
import { aiAreaHref } from "./area";
import { aiAdminApi, asAiConflict, asAiModelConflict, readAiAdmin, reloadAiArea } from "./client";
import { aiAreaMessages } from "./messages";
import { type AiAreaMessages, aiSlotLabel, aiVariantName, isAiModelClass } from "./presentation";
import { providerMoved, storedProvider } from "./provider-dialogs";
import { AiProviderDetailSchema } from "./read-shapes";

export type AiDeleteTarget =
  | { kind: "provider"; provider: AiProvider }
  | { kind: "model"; model: AiModel; provider: AiProvider }
  | { kind: "variant"; variant: AiModelVariant; model: AiModel; provider: AiProvider };

type Catalog = {
  providers: AiProvider[];
  models: AiModel[];
  variants: AiModelVariant[];
  assignments: Record<AiModelSlot, { variantId: string | null }>;
  usage: AiModelUsage;
  referenceModels: string[];
};

const NONE = "__none";

const emptyUsage = (): AiModelUsage => ({
  assignments: [],
  projects: [],
  workflows: [],
  chats: 0,
  budgetRules: [],
  peopleAtLimit: 0,
  stats: { answers14d: 0, avgCostPerAnswer: null, avgSecondsPerAnswer: null },
});

const mergeUsage = (all: AiModelUsage[]): AiModelUsage =>
  all.reduce(
    (sum, usage) => ({
      ...sum,
      assignments: [...new Set([...sum.assignments, ...usage.assignments])],
      projects: [...sum.projects, ...usage.projects.filter((entry) => !sum.projects.some((known) => known.id === entry.id))],
      workflows: [...sum.workflows, ...usage.workflows.filter((entry) => !sum.workflows.some((known) => known.id === entry.id))],
      chats: sum.chats + usage.chats,
      budgetRules: [...sum.budgetRules, ...usage.budgetRules.filter((entry) => !sum.budgetRules.some((known) => known.id === entry.id))],
    }),
    emptyUsage(),
  );

const loadCatalog = async (target: AiDeleteTarget, t: AiAreaMessages, abortSignal: AbortSignal): Promise<Catalog> => {
  const [providers, models, overview] = await Promise.all([
    aiAdminApi.providers
      .$get(undefined, { init: { signal: abortSignal } })
      .then((response) => readAiAdmin<{ providers: AiProvider[] }>(response, t.loadFailed)),
    aiAdminApi.models
      .$get(undefined, { init: { signal: abortSignal } })
      .then((response) => readAiAdmin<{ models: AiModel[] }>(response, t.loadFailed)),
    aiAdminApi.overview
      .$get(undefined, { init: { signal: abortSignal } })
      .then((response) => readAiAdmin<{ assignments: Record<AiModelSlot, { variantId: string | null }> }>(response, t.loadFailed)),
  ]);
  const details = await Promise.all(
    models.models.map((model) =>
      aiAdminApi.models[":id"]
        .$get({ param: { id: model.id } }, { init: { signal: abortSignal } })
        .then((response) => readAiAdmin<AiModel & { variants: AiModelVariant[] }>(response, t.loadFailed)),
    ),
  );
  const affectedModels =
    target.kind === "provider" ? models.models.filter((model) => model.providerId === target.provider.id).map((model) => model.id) : [];
  const modelUsages = await Promise.all(
    (target.kind === "variant" ? [target.model.id] : target.kind === "model" ? [target.model.id] : affectedModels).map(async (id) => ({
      modelId: id,
      usage: await (target.kind === "variant"
        ? aiAdminApi.variants[":id"].usage.$get({ param: { id: target.variant.id } }, { init: { signal: abortSignal } })
        : aiAdminApi.models[":id"].usage.$get({ param: { id } }, { init: { signal: abortSignal } })
      ).then((response) => readAiAdmin<AiModelUsage>(response, t.loadFailed)),
    })),
  );
  const usage = mergeUsage(modelUsages.map((entry) => entry.usage));
  return {
    providers: providers.providers,
    models: models.models,
    variants: details.flatMap((detail) => detail.variants),
    assignments: overview.assignments,
    usage,
    referenceModels: modelUsages.filter(({ usage }) => usage.projects.length + usage.workflows.length > 0).map((entry) => entry.modelId),
  };
};

/** What is stored now under the ID of the target, when someone else changed it or created it again. */
const storedNow = (failure: unknown, target: AiDeleteTarget): AiDeleteTarget | null => {
  if (target.kind === "provider") {
    const provider = asAiConflict(failure, AiProviderDetailSchema)?.current;
    return provider ? { kind: "provider", provider } : null;
  }
  if (target.kind === "model") {
    const found = asAiModelConflict(failure, AiModelSchema);
    return found && { kind: "model", model: found.conflict.current, provider: found.provider };
  }
  const found = asAiModelConflict(failure, AiVariantSchema);
  return found && { ...target, variant: found.conflict.current, provider: found.provider };
};

/**
 * B4: everything a delete changes, a replacement for every slot it fills, and the switch that moves references. The
 * dialog is the screen's: it opens with a target and reads the catalog while open. If someone else changed the target, it
 * shows what is stored now, keeps what was chosen, and deletes only when the person presses again.
 */
export function DeleteDialog(props: { target: AiDeleteTarget | null; onClose: () => void }) {
  const locale = useLocale();
  const t = () => aiAreaMessages.resolve([locale()]).t;
  // the entry as it is stored now, once the server has said that it is another one than the person saw
  const [changed, setChanged] = createSignal<AiDeleteTarget | null>(null);
  const target = () => changed() ?? props.target;
  const moved = () => {
    const [before, now] = [props.target, changed()];
    return before && now && providerMoved(before.provider, now.provider) ? now.provider : undefined;
  };
  let changedNotice: HTMLDivElement | undefined;
  const catalog = query.create({
    source: target,
    enabled: () => target() !== null,
    load: async (target, { abortSignal }) => (target ? loadCatalog(target, t(), abortSignal) : undefined),
  });
  const refetch = catalog.refresh;
  const [replacements, setReplacements] = createSignal<Partial<Record<AiModelSlot, string>>>({});
  const [retarget, setRetarget] = createSignal(true);
  const [retargetTo, setRetargetTo] = createSignal<string | null>(null);
  const busy = () => confirmMutation.loading();
  const [error, setError] = createSignal("");
  const close = (open: boolean) => {
    if (open || busy()) return;
    batch(() => {
      setReplacements({});
      setRetargetTo(null);
      setError("");
      setChanged(null);
      props.onClose();
    });
  };

  const name = (target: AiDeleteTarget) =>
    target.kind === "provider"
      ? target.provider.label
      : target.kind === "model"
        ? target.model.label
        : `${target.model.label} · ${target.variant.label}`;
  const removedVariantIds = (data: Catalog, target: AiDeleteTarget) =>
    target.kind === "variant"
      ? [target.variant.id]
      : data.variants
          .filter((variant) => {
            const model = data.models.find((candidate) => candidate.id === variant.modelId);
            return target.kind === "provider" ? model?.providerId === target.provider.id : variant.modelId === target.model.id;
          })
          .map((variant) => variant.id);
  const assignedSlots = (data: Catalog, target: AiDeleteTarget): AiModelSlot[] =>
    (Object.keys(data.assignments) as AiModelSlot[]).filter((slot) =>
      removedVariantIds(data, target).includes(data.assignments[slot]?.variantId ?? ""),
    );

  /** Same or stricter data boundary; the right kind and capability for the slot. Named with their provider. */
  const candidates = (data: Catalog, target: AiDeleteTarget, slot: AiModelSlot | null) =>
    data.variants.flatMap((variant) => {
      if (removedVariantIds(data, target).includes(variant.id)) return [];
      const model = data.models.find((candidate) => candidate.id === variant.modelId);
      const provider = model ? data.providers.find((candidate) => candidate.id === model.providerId) : undefined;
      if (!model || !provider) return [];
      const sourceVariant = slot ? data.assignments[slot]?.variantId : null;
      const originals = slot
        ? data.models.filter((entry) => entry.id === data.variants.find((candidate) => candidate.id === sourceVariant)?.modelId)
        : data.models.filter((entry) => data.referenceModels.includes(entry.id));
      if (
        !originals.length ||
        originals.some((original) => {
          const source = data.providers.find((entry) => entry.id === original.providerId);
          return !source || aiReplacementProblem(source, provider, original, model) !== null;
        })
      )
        return [];
      if (slot && !aiModelSupportsSlot(slot, model)) return [];
      // k2b-ui gap: Select has no option groups; the provider stands before the model's name instead
      return [{ value: variant.id, label: `${provider.label} · ${aiVariantName(model, variant, data.variants)}` }];
    });

  const emptyLabel = (data: Catalog, target: AiDeleteTarget, slot: AiModelSlot) => {
    if (!isAiModelClass(slot)) return t().leaveEmpty;
    const next = aiModelClassFallbackChain(slot).find(
      (modelClass) =>
        data.assignments[modelClass]?.variantId && !removedVariantIds(data, target).includes(data.assignments[modelClass]?.variantId ?? ""),
    );
    return next ? t().leaveEmptyUses({ p: aiSlotLabel(t(), next) }) : t().leaveEmpty;
  };

  const hasReferences = (data: Catalog) => data.usage.projects.length + data.usage.workflows.length > 0;
  const ready = (data: Catalog, target: AiDeleteTarget) =>
    assignedSlots(data, target).every((slot) => replacements()[slot]) && (!retarget() || !hasReferences(data) || Boolean(retargetTo()));

  const confirmMutation = mutation.create({
    onBefore: () => ({
      intent: { replacements: replacements(), retarget: retarget(), retargetTo: retargetTo(), data: loaded(), target: target() },
    }),
    mutation: async (_: void, { abortSignal, intent }) => {
      const data = intent.data;
      const target = intent.target;
      if (!data || !target || !ready(data, target)) return;

      setError("");
      const json = {
        revision:
          target.kind === "provider" ? target.provider.revision : target.kind === "model" ? target.model.revision : target.variant.revision,
        replacements: Object.fromEntries(
          assignedSlots(data, target).map((slot) => [
            slot,
            intent.replacements[slot] === NONE ? null : (intent.replacements[slot] ?? null),
          ]),
        ),
        retarget: intent.retarget && hasReferences(data),
        retargetTo: intent.retarget && hasReferences(data) ? intent.retargetTo : null,
      };
      try {
        const response =
          target.kind === "provider"
            ? await aiAdminApi.providers[":id"].$delete({ param: { id: target.provider.id }, json }, { init: { signal: abortSignal } })
            : target.kind === "model"
              ? await aiAdminApi.models[":id"].$delete({ param: { id: target.model.id }, json }, { init: { signal: abortSignal } })
              : await aiAdminApi.variants[":id"].$delete({ param: { id: target.variant.id }, json }, { init: { signal: abortSignal } });
        await readAiAdmin(response, t().saveFailed);
        return reloadAiArea(
          target.kind === "provider"
            ? aiAreaHref({ sec: "providers" })
            : target.kind === "model"
              ? aiAreaHref({ sec: "providers", p: target.provider.id })
              : undefined,
        );
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        const now = storedNow(failure, target);
        if (now) {
          setChanged(now);
          revealError(() => changedNotice);
        } else setError(failure instanceof Error ? failure.message : t().saveFailed);
        throw failure;
      }
    },
  });
  const confirm = async () => confirmMutation.mutate();

  const fact = (icon: string, text: string) => <Row icon={icon} lines={[text]} />;
  const loaded = () => (catalog.loading() || catalog.refreshing() || catalog.stale() || catalog.error() ? undefined : catalog.data());
  const shown = () => {
    const [data, open] = [loaded(), target()];
    return data && open ? { data, target: open } : undefined;
  };
  const title = () => {
    const open = target();
    if (!open) return "";
    return open.kind === "provider" ? t().delProvTitle({ p: name(open) }) : t().delTitle({ p: name(open) });
  };

  return (
    <Dialog
      title={title()}
      open={target() !== null}
      onOpenChange={close}
      dismissible={!busy()}
      foot={
        <>
          <Button disabled={busy()} onClick={() => close(false)}>
            {t().cancel}
          </Button>
          <Button
            variant="primary"
            danger
            icon="trash"
            disabled={!shown() || !ready(shown()!.data, shown()!.target)}
            mutation={confirmMutation}
            failed={false}
            action={() => void confirm()}
          >
            {shown() && assignedSlots(shown()!.data, shown()!.target).length ? t().delConfirm : t().delSimple}
          </Button>
        </>
      }
    >
      <Show when={changed()}>
        <div ref={changedNotice}>
          <Notice tone="bad" title={t().notDeleted}>
            {moved() ? `${t().checkBeforeDelete} ${storedProvider(t(), moved()!)}` : t().checkBeforeDelete}
          </Notice>
        </div>
      </Show>
      <Show when={catalog.loading() || catalog.refreshing()}>
        <Section title={t().delEffects}>
          <Loading
            rows={
              2 +
              (catalog.data()?.usage.projects.length ? 1 : 0) +
              (catalog.data()?.usage.workflows.length ? 1 : 0) +
              (catalog.data()?.usage.budgetRules.length ? 1 : 0)
            }
            lines={1}
          />
        </Section>
      </Show>
      <Show when={catalog.error()}>
        <Failed text={t().loadFailed} onRetry={() => void refetch()} />
      </Show>
      <Show when={shown()}>
        {(current) => (
          <>
            <Show when={assignedSlots(current().data, current().target).length > 0}>
              <Section title={t().delUsedAs} summary={t().delBoundary}>
                <For each={assignedSlots(current().data, current().target)}>
                  {(slot) => (
                    <Field label={aiSlotLabel(t(), slot)}>
                      <Select
                        placeholder={t().delPick}
                        value={replacements()[slot]}
                        disabled={busy()}
                        options={[
                          { value: NONE, label: emptyLabel(current().data, current().target, slot) },
                          ...candidates(current().data, current().target, slot),
                        ]}
                        onChange={(value) => {
                          setReplacements((before) => ({ ...before, [slot]: value }));
                          if (slot === "balanced" && value !== NONE && !retargetTo()) setRetargetTo(value);
                        }}
                      />
                    </Field>
                  )}
                </For>
              </Section>
            </Show>
            <Section title={t().delEffects}>
              {fact("messages", t().delChats({ p: current().data.usage.chats }))}
              <Show when={current().data.usage.projects.length > 0}>
                {fact(
                  "folders",
                  t().delProjects({
                    p: current()
                      .data.usage.projects.map((entry) => entry.name)
                      .join(", "),
                  }),
                )}
              </Show>
              <Show when={current().data.usage.workflows.length > 0}>
                {fact(
                  "route",
                  t().delWorkflows({
                    p: current()
                      .data.usage.workflows.map((entry) => entry.name)
                      .join(", "),
                  }),
                )}
              </Show>
              <Show when={current().data.usage.budgetRules.length > 0}>
                {fact(
                  "gauge",
                  t().delBudgets({
                    p: current()
                      .data.usage.budgetRules.map((entry) => entry.label)
                      .join(", "),
                  }),
                )}
              </Show>
              {fact("api", t().delRunning)}
            </Section>
            <Show when={hasReferences(current().data)}>
              <Field label={t().delMove} hint={t().delMoveHelp}>
                <Check switch label={retarget() ? t().on : t().off} checked={retarget()} disabled={busy()} onChange={setRetarget} />
              </Field>
              <Show when={retarget()}>
                <Field label={t().delRefTarget}>
                  <Select
                    placeholder={t().delPick}
                    value={retargetTo() ?? undefined}
                    disabled={busy()}
                    options={candidates(current().data, current().target, null)}
                    onChange={setRetargetTo}
                  />
                </Field>
              </Show>
            </Show>
          </>
        )}
      </Show>
      <Show when={error()}>
        <Notice tone="bad" title={t().saveFailed}>
          {error()}
        </Notice>
      </Show>
    </Dialog>
  );
}
