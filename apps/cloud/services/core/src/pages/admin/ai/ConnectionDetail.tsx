import type { AiProvider } from "@k2b/cloud/shared";
import { mutation } from "@k2b/stdlib/solid";
import { Bar, Button, Facts, Field, Input, Menu, Notice, Pane, Section, Text, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, onMount, Show } from "solid-js";
import { revealError, revealField } from "../_area/reveal-error";
import { type AiAdminConflict, AiAdminError, aiAdminApi, asAiConflict, readAiAdmin, reloadAiArea } from "./client";
import { ConflictNotice } from "./conflict";
import { aiAreaMessages } from "./messages";
import { aiProviderState, aiProviderTypeInfo, aiProviderTypeLabel } from "./presentation";
import { aboutAddress, BoundaryField, HeaderRows, providerMoved } from "./provider-dialogs";
import { AiProviderNotice } from "./provider-notice";
import { AiProviderDetailSchema } from "./read-shapes";
import { failureReason, providerRefused, refusedWithName } from "./refusals";
import { type HeaderRow, headerChange, type RefusedHeader } from "./request-headers";

type Draft = { label: string; baseUrl: string; dataBoundary: AiProvider["dataBoundary"]; enabled: boolean };
type ProviderField = "label" | "baseUrl";
const draftOf = (provider: AiProvider): Draft => ({
  label: provider.label,
  baseUrl: provider.baseUrl ?? "",
  dataBoundary: provider.dataBoundary,
  enabled: provider.enabled,
});

/**
 * A4: the provider's connection, which every model of the provider uses: name, address, key, data boundary and extra
 * headers, saved with "Speichern" in the head; testing, switching off and deleting wait behind "…".
 */
export default function ConnectionDetail(props: { provider: AiProvider; back: { label: string; href: string }; onDelete: () => void }) {
  const locale = useLocale();
  const t = () => aiAreaMessages.resolve([locale()]).t;
  const toast = useToast();
  const [base, setBase] = createSignal<AiProvider>(props.provider);
  const [draft, setDraft] = createSignal(draftOf(props.provider));
  const [key, setKey] = createSignal("");
  const storedHeaders = () => base().requestHeaderNames.map((name) => ({ name, value: "", stored: true }));
  const [headers, setHeaders] = createSignal<HeaderRow[]>(storedHeaders());
  const saving = () => saveMutation.loading() || toggleMutation.loading();
  const testing = () => testMutation.loading();
  const [error, showError] = createSignal<{ title: string; reason?: string }>();
  let failedNotice: HTMLDivElement | undefined;
  // the deeds stand in the head and the words at the top of the page, which may be scrolled away
  const setError = (failed: { title: string; reason?: string }) => {
    showError(failed);
    revealError(() => failedNotice);
  };
  const [refusedHeaders, setRefusedHeaders] = createSignal<readonly RefusedHeader[]>([]);
  const [refused, setRefused] = createSignal<Partial<Record<ProviderField, string>>>({});
  const refuse = (fields: Partial<Record<ProviderField, string>>) => {
    setRefused(fields);
    revealField(Object.values(fields), () => setError({ title: t().saveFailed, reason: refusedWithName(t(), fields) }));
  };
  const [conflict, setConflict] = createSignal<AiAdminConflict<AiProvider> | null>(null);
  let keyField: HTMLInputElement | HTMLTextAreaElement | undefined;

  const info = () => aiProviderTypeInfo(base().type);
  const state = () => aiProviderState(base());
  const headersSent = () => headerChange(headers(), base().requestHeaderNames);
  const fieldsDirty = () => JSON.stringify(draft()) !== JSON.stringify(draftOf(base()));
  const dirty = () => fieldsDirty() || Boolean(key().trim()) || headersSent().patches.length > 0;

  const saveMutation = mutation.create({
    onBefore: () => ({ intent: { base: base(), key: key(), headers: headersSent() } }),
    mutation: async ([fields, revision]: [fields: ReturnType<typeof draft>, revision: number], { abortSignal, intent }) => {
      showError(undefined);
      // what the server would refuse: said at its field or row, and nothing is sent
      const patch = { label: fields.label.trim(), baseUrl: fields.baseUrl.trim() || null, dataBoundary: fields.dataBoundary };
      const wrong = providerRefused(t(), patch, info().url === "required");
      setRefused(wrong);
      setRefusedHeaders(intent.headers.refused);
      if (Object.keys(wrong).length) return refuse(wrong);
      if (intent.headers.refused.length) return;
      let provider: AiProvider = intent.base;
      // each step that is saved is the state the next try goes on from
      const saved = (next: AiProvider) => {
        provider = next;
        setBase(next);
      };
      try {
        const { enabled } = fields;
        if (
          fields.label !== provider.label ||
          fields.baseUrl !== (provider.baseUrl ?? "") ||
          fields.dataBoundary !== provider.dataBoundary ||
          enabled !== provider.enabled
        ) {
          const next = await readAiAdmin<AiProvider>(
            await aiAdminApi.providers[":id"].$patch(
              {
                param: { id: provider.id },
                json: { revision, ...patch, ...(enabled !== provider.enabled ? { enabled } : {}) },
              },
              { init: { signal: abortSignal } },
            ),
            t().saveFailed,
          );
          saved(next);
          setDraft(draftOf(next));
          // another address takes the stored headers along
          setHeaders((rows) => rows.filter((row) => !row.stored || row.value || next.requestHeaderNames.includes(row.name)));
        }
        if (intent.key.trim()) {
          const next = await readAiAdmin<AiProvider>(
            await aiAdminApi.providers[":id"].credential.$put(
              {
                param: { id: provider.id },
                json: { revision: provider.revision, apiKey: intent.key.trim() },
              },
              { init: { signal: abortSignal } },
            ),
            t().saveFailed,
          );
          saved(next);
          setKey("");
        }
        for (const headers of intent.headers.patches) {
          const next = await readAiAdmin<AiProvider>(
            await aiAdminApi.providers[":id"].headers.$put(
              {
                param: { id: provider.id },
                json: { revision: provider.revision, headers },
              },
              { init: { signal: abortSignal } },
            ),
            t().saveFailed,
          );
          saved(next);
        }
        toast(t().saved, { status: "ok" });
        return reloadAiArea();
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        const found = asAiConflict(failure, AiProviderDetailSchema);
        if (found) setConflict(found);
        else if (failure instanceof AiAdminError && aboutAddress(failure.message)) refuse({ baseUrl: t().addressInvalidHelp });
        else setError({ title: t().saveFailed, reason: failureReason(t(), failure) });
        throw failure;
      }
    },
  });
  const save = async (fields = draft(), revision = base().revision) => saveMutation.mutate([fields, revision]);

  const testMutation = mutation.create({
    onBefore: () => ({ intent: { base: base() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      try {
        const result = await readAiAdmin<{ status: string; latencyMs?: number; message: string }>(
          await aiAdminApi.providers[":id"].test.$post({ param: { id: intent.base.id } }, { init: { signal: abortSignal } }),
          t().loadFailed,
        );
        if (result.status === "ok") toast(t().testOkPlain({ time: `${Math.round(result.latencyMs ?? 0)} ms` }), { status: "ok" });
        return reloadAiArea();
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        setError({ title: t().testFailed, reason: failureReason(t(), failure) });
        throw failure;
      }
    },
  });
  const test = async () => testMutation.mutate();

  const toggleMutation = mutation.create({
    onBefore: () => ({ intent: { base: base() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      showError(undefined);
      try {
        await readAiAdmin(
          await aiAdminApi.providers[":id"].$patch(
            {
              param: { id: intent.base.id },
              json: { revision: intent.base.revision, enabled: !intent.base.enabled },
            },
            { init: { signal: abortSignal } },
          ),
          t().saveFailed,
        );
        return reloadAiArea();
      } catch (failure) {
        if (abortSignal.aborted) throw failure;
        const found = asAiConflict(failure, AiProviderDetailSchema);
        // the switch is one of the changes the person decides about now
        if (found) {
          update({ enabled: !intent.base.enabled });
          setConflict(found);
        } else setError({ title: t().saveFailed, reason: failureReason(t(), failure) });
        throw failure;
      }
    },
  });
  const toggle = async () => toggleMutation.mutate();

  onMount(() => {
    if (new URLSearchParams(window.location.search).get("focus") === "key") keyField?.focus();
  });
  const update = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setRefused((fields) => Object.fromEntries(Object.entries(fields).filter(([field]) => !(field in patch))));
  };

  return (
    <Pane
      detail
      label={t().connection}
      back={props.back}
      scrollKey="admin-ai-connection"
      head={
        <Bar
          start={
            // slot for #4208/#4223 (DP): the tinted object head (ObjectHead, #4360) with the provider's mark (its kind's symbol in its colour); the name stands in
            <Text type="body">{t().connectionOf({ p: base().label })}</Text>
          }
          end={
            <>
              <Menu
                label={t().moreActions}
                items={[
                  {
                    label: t().testConn,
                    icon: "plug-connected",
                    disabled: !base().enabled || dirty() || saving() || testing(),
                    onClick: () => void test(),
                  },
                  { label: base().enabled ? t().disable : t().enable, icon: "power", disabled: saving(), onClick: () => void toggle() },
                  { label: t().deleteProvider, icon: "trash", danger: true, disabled: saving(), onClick: props.onDelete },
                ]}
              />
              <Button
                variant="primary"
                icon="check"
                keep
                disabled={!dirty() || Boolean(conflict())}
                mutation={saveMutation}
                busy={toggleMutation.loading()}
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
        providerId={base().id}
        providerLabel={base().label}
        state={state()}
        status={base().status}
        statusCode={base().statusCode}
        statusMessage={base().statusMessage}
        checkedAt={base().statusCheckedAt}
        inConnection
      />
      <Show when={conflict()}>
        {(current) => (
          <ConflictNotice<Draft>
            conflict={current()}
            fields={[
              { key: "label", label: t().name },
              { key: "baseUrl", label: t().baseUrl },
              {
                key: "dataBoundary",
                label: t().dataBoundary,
                format: (value) => (value === "private" ? t().private : value === "restricted" ? t().boundaryRestricted : t().hosted),
              },
              { key: "enabled", label: t().enable, format: (value) => (value ? t().active : t().disabled) },
            ]}
            base={draftOf(base())}
            mine={draft()}
            theirs={draftOf(current().current)}
            busy={saving()}
            onMerge={(merged) => {
              const theirs = current().current;
              const known = base().requestHeaderNames;
              // after this conflict no typed key or header follows to a provider the person has not seen; the choice above
              // has shown their address when both changed it
              const addressShown = draft().baseUrl !== draftOf(base()).baseUrl;
              const moved = providerMoved(addressShown ? { ...base(), baseUrl: theirs.baseUrl } : base(), theirs);
              const secret = Boolean(key().trim()) || headers().some((row) => row.value);
              setConflict(null);
              // the headers the other person added or removed are theirs, those typed or removed here stay
              setHeaders((rows) => [
                ...rows.filter((row) => row.stored && theirs.requestHeaderNames.includes(row.name)),
                // a new value for a header they removed adds it again
                ...rows
                  .filter((row) => row.stored && row.value && !theirs.requestHeaderNames.includes(row.name))
                  .map(({ name, value }) => ({ name, value })),
                ...theirs.requestHeaderNames.filter((name) => !known.includes(name)).map((name) => ({ name, value: "", stored: true })),
                ...rows.filter((row) => !row.stored),
              ]);
              setBase(theirs);
              setDraft(merged);
              if (moved && secret) setError({ title: t().secretsNotSaved, reason: t().checkProvider });
              else void save(merged, theirs.revision);
            }}
            onDiscard={() => {
              const theirs = current().current;
              setConflict(null);
              setBase(theirs);
              setDraft(draftOf(theirs));
              setKey("");
              setHeaders(theirs.requestHeaderNames.map((name) => ({ name, value: "", stored: true })));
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
      <Section icon="plug-connected" title={t().connection}>
        <Facts items={[{ label: t().type, value: aiProviderTypeLabel(t(), base().type), hint: t().typeFixed }]} />
        {/* each hint is at least as long as the errors of its field, which take its room and move nothing */}
        <Field label={t().name} hint={t().nameHint} error={refused().label} required>
          <Input value={draft().label} disabled={saving()} onInput={(label) => update({ label })} />
        </Field>
        <Field
          label={t().baseUrl}
          required={info().url === "required"}
          hint={`${info().url === "required" ? t().urlRequired : t().urlOptional} ${t().addressHint}`}
          error={refused().baseUrl ?? (state() === "unreachable" && !fieldsDirty() ? t().testFailNet : undefined)}
        >
          <Input
            type="url"
            value={draft().baseUrl}
            spellcheck={false}
            autocapitalize="off"
            placeholder={info().urlPlaceholder ?? t().providerDefaultUrl}
            disabled={saving()}
            onInput={(baseUrl) => update({ baseUrl })}
          />
        </Field>
        <Show when={info().key !== "none"}>
          <Field
            label={t().apiKey}
            hint={base().credentialSet ? t().keyStoredPlain : t().keyNone}
            error={state() === "badkey" && !key() ? t().keyRejected : undefined}
          >
            <Input
              ref={(element) => {
                keyField = element;
              }}
              type="password"
              autocomplete="off"
              value={key()}
              placeholder={base().credentialSet ? t().keyKeep : "sk-…"}
              disabled={saving()}
              onInput={setKey}
            />
          </Field>
        </Show>
      </Section>
      <Section icon="shield" title={t().dataBoundary}>
        <Show
          when={base().dataBoundary !== "restricted"}
          fallback={
            <Notice tone="warn" icon="shield-off" title={t().boundaryRestricted}>
              {`${t().boundaryHelpRestricted} ${t().boundaryFixed}`}
            </Notice>
          }
        >
          <BoundaryField
            t={t()}
            value={draft().dataBoundary}
            options={["private", "hosted"]}
            disabled={saving()}
            onChange={(dataBoundary) => update({ dataBoundary })}
          />
        </Show>
      </Section>
      <Show when={info().headers}>
        <Section icon="list-details" title={t().extraHeaders}>
          <HeaderRows
            t={t()}
            headers={headers()}
            refused={refusedHeaders()}
            onChange={(next) => {
              setHeaders(next);
              setRefusedHeaders([]);
            }}
            disabled={saving()}
          />
        </Section>
      </Show>
    </Pane>
  );
}
