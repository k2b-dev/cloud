import { refreshCurrentPath } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { confirm, Lookup, Menu, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, type JSX, on, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { PageTemplateSummary } from "../../../../lib/page-templates";
import { navigateToNotebookNote } from "../../../lib/soft-navigation";
import { buildNoteUrl } from "../../../params";
import { noteIsSent } from "../detail/events";
import { readErrorMessage } from "../settings/utils";
import { leaveForDeletion } from "../sidebar/trashed-notes";
import { templateMessages } from "./messages";
import { StripPopover } from "./StripPopover.port";

/** The value of the top level in the list of places; a note's ID has six characters. */
const TOP_LEVEL = "top";
const PLACES = 8;

/**
 * Above a template: what this page is, the note its new notes go below, and the way to start one. It stands outside the
 * note's scroller, so it keeps its place and moves nothing.
 */
export function TemplateStrip(props: {
  notebookId: string;
  template: PageTemplateSummary;
  /** Where the page goes once the template is deleted. */
  onDeleted: () => Promise<void>;
  /** The list of placeholders, beside "Use template". */
  children?: JSX.Element;
}) {
  const locale = useLocale();
  const t = createMemo(() => templateMessages.resolve([locale()]).t);
  const toast = useToast();
  const [choosing, setChoosing] = createSignal(false);
  const [changed, setChanged] = createSignal<PageTemplateSummary["target"]>();
  // A place chosen here shows at once, until the notebook's list follows with the event of the change.
  const target = () => {
    const chosen = changed();
    return chosen === undefined ? props.template.target : chosen;
  };
  createEffect(
    on(
      () => props.template,
      () => setChanged(undefined),
      { defer: true },
    ),
  );
  const param = () => ({ id: props.notebookId, templateId: props.template.id });
  const failed = (error: Error) => toast(error.message, { status: "bad" });

  const loadPlaces = async (query: string, { signal }: { signal: AbortSignal }) => {
    const wanted = query.trim();
    const response = await apiClient[":id"].titles.$get(
      { param: { id: props.notebookId }, query: { limit: String(PLACES), ...(wanted ? { q: wanted } : {}) } },
      { init: { signal } },
    );
    if (!response.ok) throw new Error(t().placesFailed);
    const notes = (await response.json()).data.map((note) => ({ value: note.id, label: note.title || t().untitled }));
    const top = t().topLevel.toLocaleLowerCase(locale()).includes(wanted.toLocaleLowerCase(locale()));
    return { items: [...(top ? [{ value: TOP_LEVEL, label: t().topLevel }] : []), ...notes].slice(0, PLACES) };
  };
  const place = mutation.create<PageTemplateSummary, string | null>({
    mutation: async (targetId) => {
      const response = await apiClient[":id"]["page-templates"][":templateId"].$patch({ param: param(), json: { targetId } });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().placeFailed));
      return response.json();
    },
    onSuccess: (template) => {
      setChanged(template.target);
      toast(template.target ? t().placeChanged({ name: template.target.title || t().untitled }) : t().placeTopLevel, { status: "ok" });
    },
    onError: failed,
  });
  const choosePlace = (value: string | undefined) => {
    setChoosing(false);
    const next = !value || value === TOP_LEVEL ? null : value;
    if (next !== (target()?.id ?? null)) void place.mutate(next);
  };

  const sent = async () => {
    if (!(await noteIsSent())) throw new Error(t().notSaved);
  };
  const use = mutation.create<{ id: string }, void>({
    mutation: async () => {
      await sent();
      const response = await apiClient[":id"].notes.$post({ param: { id: props.notebookId }, json: { templateId: props.template.id } });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().useFailed));
      const note = await response.json();
      // Part of the same press, so a second quick one before the note opens makes no second note.
      await navigateToNotebookNote(buildNoteUrl(props.notebookId, note.id, "write"), { selectInitialTitle: note.id });
      return note;
    },
    onError: failed,
  });
  const turn = mutation.create<void, void>({
    mutation: async () => {
      await sent();
      const response = await apiClient[":id"]["page-templates"][":templateId"].note.$post({ param: param() });
      if (!response.ok) throw new Error(await readErrorMessage(response, t().turnFailed));
    },
    onSuccess: () => refreshCurrentPath(),
    onError: failed,
  });
  const remove = mutation.create<void, void>({
    onBefore: async (_, { cancel }) => {
      const agreed = await confirm({
        title: t().deleteConfirm({ name: props.template.name }),
        description: t().deleteDetail,
        confirm: t().deleteTemplate,
        danger: true,
      });
      if (!agreed) cancel();
    },
    mutation: () =>
      leaveForDeletion(async () => {
        const response = await apiClient[":id"]["page-templates"][":templateId"].$delete({ param: param() });
        if (!response.ok) throw new Error(await readErrorMessage(response, t().deleteFailed));
        await props.onDeleted();
      }),
    onError: failed,
  });
  const busy = () => use.loading() || turn.loading() || remove.loading();

  return (
    <section class="nb-template" data-port aria-label={t().template}>
      <span class="nb-template-sign" aria-hidden="true">
        <i class="ti ti-template" />
      </span>
      <div class="nb-template-text">
        <b>{t().template}</b>
        <div class="nb-template-line">
          <span class="nb-template-wide" aria-hidden="true">
            {t().newNotesGoTo}
          </span>
          <span class="nb-template-place">
            <StripPopover
              inline
              title={t().changePlace}
              open={choosing()}
              onOpenChange={setChoosing}
              disabled={place.loading()}
              content={
                <Lookup
                  label={t().changePlace}
                  placeholder={t().searchPlace}
                  single
                  limit={PLACES}
                  value={[target()?.id ?? TOP_LEVEL]}
                  known={[{ value: target()?.id ?? TOP_LEVEL, label: target() ? target()?.title || t().untitled : t().topLevel }]}
                  load={loadPlaces}
                  onChange={(value) => choosePlace(value[0])}
                />
              }
            >
              <span class="nb-sr">{`${t().newNotesGoTo} `}</span>
              <span class="nb-strip-name">{target() ? target()?.title || t().untitled : t().topLevel}</span>
            </StripPopover>
          </span>
          <span class="nb-template-wide nb-template-hint">{t().onlyNewNotes}</span>
        </div>
      </div>
      <div class="nb-template-deeds">
        {props.children}
        <button
          type="button"
          class="nb-strip-btn"
          data-primary=""
          aria-busy={use.loading() ? "true" : undefined}
          disabled={busy()}
          onClick={() => void use.mutate()}
        >
          <span class="nb-template-wide">{t().use}</span>
          <span class="nb-template-narrow">{t().useShort}</span>
          <Show when={use.loading()}>
            <i class="ti ti-loader-2 animate-spin" aria-hidden="true" />
          </Show>
        </button>
        <span class="nb-template-more">
          <Menu
            label={t().moreActions}
            disabled={busy()}
            items={[
              { label: t().turnIntoNote, icon: "file-text", onClick: () => void turn.mutate() },
              "separator",
              { label: t().deleteTemplate, icon: "trash", danger: true, onClick: () => void remove.mutate() },
            ]}
          />
        </span>
      </div>
    </section>
  );
}
