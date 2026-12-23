import { clipboard } from "@k2b/stdlib/browser";
import { mutation, query } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Button,
  Canvas,
  Check,
  Dialog,
  Empty,
  Failed,
  Illustration,
  List,
  Loading,
  Menu,
  type MenuEntry,
  Notice,
  Pane,
  Row,
  Section,
  StatusRow,
  Text,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createSignal, For, type JSX, on, onCleanup, Show } from "solid-js";
import { apiClient } from "../../../api/client";
import {
  isExternalMenuImage,
  MAX_PUBLIC_MENU_ITEMS,
  MAX_PUBLIC_SECTIONS,
  type PublicSection,
  type PublicSectionInput,
  type PublicStatus,
  PublicStatusSchema,
  publicMenuItemCount,
  type Venue,
  type VenueDashboard,
  type VenueInput,
} from "../../../contracts";
import { venueMessages } from "../../../messages";
import { buildPublicVenueUrl } from "../../public-runtime";
import { screenMessages } from "../../screens/messages";
import { iconName } from "../../screens/VenueOverviewScreen";
import { PublicPageBody } from "../public-page-view";
import { PublicSectionDialog, sectionKindIcon, sectionKindLabel } from "./public-sections";
import { createActionKeys } from "./shift-actions";
import { readError } from "./utils";

/** Everything `PATCH /venues/{id}` needs, from a Venue as the server last confirmed it. */
const venueInput = (venue: Venue, publicEnabled: boolean): VenueInput => ({
  name: venue.name,
  icon: venue.icon,
  slug: venue.slug,
  description: venue.description,
  timezone: venue.timezone,
  openMode: venue.openMode,
  signupMode: venue.signupMode,
  publicEnabled,
  feedbackEnabled: venue.feedbackEnabled,
  accentColor: venue.accentColor,
  logoBase64: venue.logoBase64,
  bannerBase64: venue.bannerBase64,
});

/** Stands in for the feedback form: the preview must not send feedback. */
function FeedbackPreview() {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  return (
    <Notice tone="note" icon="message-star" title={t().visitQuestion}>
      {t().feedbackPreviewNote}
    </Notice>
  );
}

/**
 * The admin's Public page view: the public page switch and its links, the sections in their public order, and a
 * preview that renders the page with the public page's own components, also while the page is off.
 */
export function PublicPageEditor(props: {
  dashboard: VenueDashboard;
  /** The public page as the server previews it; `null` when that failed. */
  initialPreview: PublicStatus | null;
  /** A section an old section link named: its row and its place in the preview are marked. */
  initialSectionId: string | null;
  /** Reloads the workspace after a change and announces `successMessage`; resolves to whether that worked. */
  reconcile: (successMessage?: string) => Promise<boolean>;
}) {
  const locale = useLocale();
  const t = () => venueMessages.resolve([locale()]).t;
  const words = () => screenMessages.resolve([locale()]).t;
  const toast = useToast();
  const venue = () => props.dashboard.venue;
  const actions = createActionKeys((message) => toast(message, { status: "bad" }));
  let disposed = false;

  const previewQuery = query.create({
    source: () => venue().id,
    initial: { source: venue().id, data: props.initialPreview },
    load: async (venueId, { abortSignal }) => {
      const response = await apiClient.venues[":id"]["public-preview"].$get({ param: { id: venueId } }, { init: { signal: abortSignal } });
      if (!response.ok) throw new Error(await readError(response, t().previewFailed));
      return PublicStatusSchema.parse(await response.json());
    },
  });
  const [previewRead, setPreviewRead] = createSignal<"quiet" | "retry">("quiet");
  const refreshPreview = (kind: "quiet" | "retry" = "quiet") => {
    setPreviewRead(kind);
    return previewQuery.invalidate().catch(() => undefined);
  };
  // Every confirmed change reloads the workspace data, so the preview follows it, also changes made in the settings.
  createEffect(
    on(
      () => props.dashboard,
      () => void refreshPreview(),
      { defer: true },
    ),
  );
  const previewFailed = () => Boolean(previewQuery.error()) || previewQuery.data() === null;
  const previewWaiting = () => previewQuery.refreshing() && (previewRead() === "retry" || previewQuery.data() === null);
  const previewSectionCount = () => props.dashboard.sections.filter((section) => section.enabled).length;

  const [selectedSectionId] = createSignal(props.initialSectionId);

  // The section dialog: it stays mounted after it closed, so it closes as a dialog does (focus back to what opened
  // it), and the next one opens fresh. `openDialog` answers whether it saved.
  const [dialogView, setDialogView] = createSignal<((open: () => boolean) => JSX.Element) | null>(null);
  const [dialogOpen, setDialogOpen] = createSignal(false);
  const openDialog = (render: (close: (saved: boolean) => void, open: () => boolean) => JSX.Element) =>
    new Promise<boolean>((resolve) => {
      const close = (saved: boolean) => {
        setDialogOpen(false);
        resolve(saved);
      };
      setDialogView(() => (open: () => boolean) => render(close, open));
      setDialogOpen(true);
    });

  /** One dialog at a time; a second click while a dialog is on its way does nothing. */
  const [prompting, setPrompting] = createSignal(false);
  const runPromptedAction = async <T,>(readIntent: () => Promise<T>, applyIntent: (intent: T) => Promise<void>) => {
    if (prompting()) return;
    setPrompting(true);
    try {
      const intent = await readIntent();
      if (!disposed) await applyIntent(intent);
    } finally {
      setPrompting(false);
    }
  };

  // The public page switch reads the Venue fresh before it saves, so it never writes back settings someone else
  // changed meanwhile.
  const [publicOverride, setPublicOverride] = createSignal<boolean | null>(null);
  const publicEnabled = () => publicOverride() ?? venue().publicEnabled;
  const setPublicPage = (enabled: boolean) => {
    const venueId = venue().id;
    setPublicOverride(enabled);
    void actions
      .run(["public-page"], async (signal) => {
        const fresh = await apiClient.venues[":id"]["settings-context"].$get({ param: { id: venueId } }, { init: { signal } });
        if (!fresh.ok) throw new Error(await readError(fresh, t().publicPageSwitchFailed));
        const current = (await fresh.json()).venue;
        const saved = await apiClient.venues[":id"].$patch(
          { param: { id: venueId }, json: venueInput(current, enabled) },
          { init: { signal } },
        );
        if (!saved.ok) throw new Error(await readError(saved, t().publicPageSwitchFailed));
        await props.reconcile(enabled ? t().publicPageTurnedOn : t().publicPageTurnedOff);
      })
      .finally(() => setPublicOverride(null));
  };

  const [copying, setCopying] = createSignal<"page" | "monitor" | null>(null);
  const copyLink = async (kind: "page" | "monitor") => {
    setCopying(kind);
    try {
      const options = kind === "monitor" ? ({ height: "full", refresh: true } as const) : {};
      await clipboard.copy(buildPublicVenueUrl(window.location.origin, venue().id, options));
      toast(kind === "monitor" ? t().monitorLinkCopied : t().publicPageLinkCopied, { status: "ok" });
    } catch (error) {
      toast(error instanceof Error ? error.message : t().copyPublicPageFailed, { status: "bad" });
    } finally {
      setCopying(null);
    }
  };

  // Sections in their public order. A move shows at once and saves in the background; moves made while a save or
  // the reload after it runs are saved right after it, so quick keyboard moves never race each other.
  const [order, setOrder] = createSignal<string[] | null>(null);
  const sections = (): PublicSection[] => {
    const ids = order();
    if (!ids) return props.dashboard.sections;
    const byId = new Map(props.dashboard.sections.map((section) => [section.id, section]));
    return [...ids.flatMap((id) => byId.get(id) ?? []), ...props.dashboard.sections.filter((section) => !ids.includes(section.id))];
  };
  // Saving refuses more sections or menu items than the page holds, drafts included; the list stops at the same
  // limits. A page saved before them shows every section here, and a notice says what visitors miss of the visible ones.
  const itemsIn = (sections: PublicSection[]) => sections.reduce((sum, section) => sum + publicMenuItemCount(section), 0);
  const sectionTotal = () => props.dashboard.sections.length;
  const menuItemTotal = () => itemsIn(props.dashboard.sections);
  const atSectionLimit = () => sectionTotal() >= MAX_PUBLIC_SECTIONS;
  const visibleSections = () => props.dashboard.sections.filter((section) => section.enabled);
  const overLimits = () => visibleSections().length > MAX_PUBLIC_SECTIONS || itemsIn(visibleSections()) > MAX_PUBLIC_MENU_ITEMS;
  /** Why saving would refuse a copy of `section`, as the server decides it; `null` when the copy fits. */
  const copyRefusal = (section: PublicSection): string | null => {
    if (atSectionLimit()) return t().sectionLimitHint({ count: sectionTotal(), max: MAX_PUBLIC_SECTIONS });
    const items = publicMenuItemCount(section);
    const total = menuItemTotal() + items;
    if (items > 0 && total > MAX_PUBLIC_MENU_ITEMS) return t().copyMenuItemsTooMany({ count: total, max: MAX_PUBLIC_MENU_ITEMS });
    // A new section takes no image from another address, so a copy waits until those images are uploaded again.
    const images = Array.isArray(section.content.items) ? section.content.items.map((item) => (item as { image?: unknown })?.image) : [];
    return images.some((image) => isExternalMenuImage(image, venue().id)) ? t().copyExternalImages : null;
  };

  /** Adding, copying, deleting, and reordering change the set of sections, so they wait for each other. */
  const SET_KEY = "sections:set";
  const sectionKey = (id: string) => `section:${id}`;
  const orderSaving = () => orderMutation.loading();
  const [announcement, setAnnouncement] = createSignal("");
  let orderDirty = false;
  /** The row and control that had focus when a move started; the list renders its rows anew after a move. */
  let focusAfterMove: { id: string; direction: -1 | 1 } | null = null;

  const moveLabel = (direction: -1 | 1, title: string) => `${direction === -1 ? words().moveUp : words().moveDown}: ${title}`;
  const restoreFocus = () => {
    const target = focusAfterMove;
    if (!target) return;
    // Focus stays where it is unless the move took it away: the row rendered anew, or its control got disabled.
    const active = document.activeElement as HTMLButtonElement | null;
    if (active && active !== document.body && active.isConnected && !active.disabled) return;
    const section = sections().find((entry) => entry.id === target.id);
    if (!section) return;
    // Compared as text, so a title with quotes or brackets needs no escaping in a selector.
    const button = (direction: -1 | 1) =>
      [...document.querySelectorAll<HTMLButtonElement>("button[aria-label]")].find(
        (entry) => entry.getAttribute("aria-label") === moveLabel(direction, section.title),
      );
    const preferred = button(target.direction);
    const fallback = button(target.direction === -1 ? 1 : -1);
    (preferred && !preferred.disabled ? preferred : fallback)?.focus();
  };

  createEffect(on(sections, () => queueMicrotask(restoreFocus), { defer: true }));
  // Fresh workspace data carries the confirmed order; a local one only bridges a running save.
  createEffect(
    on(
      () => props.dashboard,
      () => {
        if (!orderSaving()) setOrder(null);
      },
      { defer: true },
    ),
  );

  const orderMutation = mutation.create({
    mutation: async (venueId: string, { abortSignal }) => {
      let reloaded = false;
      do {
        while (orderDirty) {
          orderDirty = false;
          const sectionIds = order();
          if (!sectionIds) return;
          const response = await apiClient.venues[":id"].sections.order.$put(
            { param: { id: venueId }, json: { sectionIds } },
            { init: { signal: abortSignal } },
          );
          if (!response.ok) throw new Error(await readError(response, t().reorderSectionsFailed));
        }
        reloaded = await props.reconcile();
        // A move made during the reload is not in the reloaded order yet, so it saves next.
      } while (orderDirty);
      if (reloaded) setOrder(null);
    },
    onFinally: () => {
      focusAfterMove = null;
    },
  });
  const saveOrder = () => {
    orderDirty = true;
    if (orderSaving()) return;
    const venueId = venue().id;
    void actions.run([SET_KEY], async () => {
      const outcome = await orderMutation.mutate(venueId);
      if (outcome === "error") {
        setOrder(null);
        void props.reconcile();
        throw orderMutation.error();
      }
    });
  };

  const move = (section: PublicSection, direction: -1 | 1) => {
    const ids = sections().map((entry) => entry.id);
    const from = ids.indexOf(section.id);
    const to = from + direction;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    focusAfterMove = { id: section.id, direction };
    setOrder(ids);
    setAnnouncement(t().sectionMoved({ title: section.title, position: to + 1, count: ids.length }));
    saveOrder();
  };
  // Another change of the set waits; a running order save accepts further moves.
  const reorderBlocked = () => actions.pending(SET_KEY) && !orderSaving();

  const [visibilityChange, setVisibilityChange] = createSignal<{ id: string; enabled: boolean } | null>(null);
  const visible = (section: PublicSection) => {
    const pending = visibilityChange();
    return pending?.id === section.id ? pending.enabled : section.enabled;
  };
  const setVisible = (section: PublicSection, enabled: boolean) => {
    const venueId = venue().id;
    setVisibilityChange({ id: section.id, enabled });
    void actions
      .run([sectionKey(section.id), `${sectionKey(section.id)}:visibility`], async (signal) => {
        const response = await apiClient.venues[":id"].sections[":resourceId"].$patch(
          { param: { id: venueId, resourceId: section.id }, json: { enabled } },
          { init: { signal } },
        );
        if (!response.ok) throw new Error(await readError(response, t().updateSectionFailed));
        await props.reconcile(enabled ? t().sectionShown : t().sectionHidden);
      })
      // A failed save leaves the confirmed state, so the switch flips back.
      .finally(() => setVisibilityChange(null));
  };

  const openAdd = () => {
    const intent = {
      venueId: venue().id,
      nextPosition: Math.max(0, ...props.dashboard.sections.map((section) => section.position)) + 1,
      publicPageEnabled: venue().publicEnabled,
      otherMenuItems: menuItemTotal(),
    };
    return runPromptedAction(
      () =>
        openDialog((close, open) => (
          <PublicSectionDialog
            close={close}
            open={open()}
            nextPosition={intent.nextPosition}
            publicPageEnabled={intent.publicPageEnabled}
            otherMenuItems={intent.otherMenuItems}
            venueId={intent.venueId}
            submit={async (input) => {
              const response = await apiClient.venues[":id"].sections.$post({ param: { id: intent.venueId }, json: input });
              return response.ok ? null : await readError(response, t().addSectionFailed);
            }}
          />
        )),
      async (saved) => {
        if (saved) await props.reconcile(t().sectionAdded);
      },
    );
  };

  const openEdit = (section: PublicSection) => {
    const intent = {
      venueId: venue().id,
      section: { ...section, content: { ...section.content } },
      publicPageEnabled: venue().publicEnabled,
      otherMenuItems: menuItemTotal() - publicMenuItemCount(section),
    };
    return runPromptedAction(
      () =>
        openDialog((close, open) => (
          <PublicSectionDialog
            close={close}
            open={open()}
            initial={intent.section}
            nextPosition={intent.section.position}
            publicPageEnabled={intent.publicPageEnabled}
            otherMenuItems={intent.otherMenuItems}
            venueId={intent.venueId}
            title={t().editPublicSection}
            submitLabel={t().saveSection}
            submit={async ({ position: _position, ...patch }) => {
              // The position stays out of an edit, so saving never undoes a reorder made meanwhile.
              const response = await apiClient.venues[":id"].sections[":resourceId"].$patch({
                param: { id: intent.venueId, resourceId: intent.section.id },
                json: patch,
              });
              return response.ok ? null : await readError(response, t().updateSectionFailed);
            }}
          />
        )),
      async (saved) => {
        if (saved) await props.reconcile(t().sectionUpdated);
      },
    );
  };

  /** A copy starts as a draft at the end, so the public page never shows the same section twice by accident. */
  const duplicate = (section: PublicSection) => {
    const venueId = venue().id;
    const input: PublicSectionInput = {
      kind: section.kind,
      title: t().sectionCopy({ title: section.title }),
      content: { ...section.content },
      enabled: false,
      position: Math.max(0, ...props.dashboard.sections.map((entry) => entry.position)) + 1,
    };
    void actions.run([SET_KEY, `${sectionKey(section.id)}:copy`], async (signal) => {
      const response = await apiClient.venues[":id"].sections.$post({ param: { id: venueId }, json: input }, { init: { signal } });
      if (!response.ok) throw new Error(await readError(response, t().duplicateSectionFailed));
      await props.reconcile(t().sectionDuplicated);
    });
  };

  const confirmDelete = (section: PublicSection) => {
    const intent = { venueId: venue().id, id: section.id, title: section.title };
    return runPromptedAction(
      () =>
        Dialog.confirm({
          title: t().deletePublicSection,
          description: t().deletePublicSectionQuestion({ title: intent.title }),
          confirm: t().delete,
          danger: true,
          cancel: t().cancel,
        }),
      async (confirmed) => {
        if (!confirmed) return;
        await actions.run([SET_KEY, sectionKey(intent.id), `${sectionKey(intent.id)}:delete`], async (signal) => {
          const response = await apiClient.venues[":id"].sections[":resourceId"].$delete(
            { param: { id: intent.venueId, resourceId: intent.id } },
            { init: { signal } },
          );
          if (!response.ok) throw new Error(await readError(response, t().deleteSectionFailed));
          await props.reconcile(t().sectionDeleted);
        });
      },
    );
  };

  onCleanup(() => {
    disposed = true;
    actions.abortAll();
  });

  const sectionMenu = (section: PublicSection): MenuEntry[] => [
    {
      label: t().showOnPublicPage,
      icon: "world",
      checked: visible(section),
      disabled: actions.pending(sectionKey(section.id)),
      onClick: () => setVisible(section, !visible(section)),
    },
    "separator",
    { label: t().editPublicSection, icon: "pencil", disabled: prompting(), onClick: () => void openEdit(section) },
    // A copy the server would refuse names the reason in the menu, where the entry is.
    // k2b-ui gap: a v2 menu entry has no description; the reason stands as the quiet heading over the entry.
    ...((): MenuEntry[] => {
      const refusal = copyRefusal(section);
      const entry = { label: t().duplicateSection, icon: "copy", onClick: () => duplicate(section) };
      return refusal === null
        ? [{ ...entry, disabled: actions.pending(SET_KEY) }]
        : [{ title: refusal, items: [{ ...entry, disabled: true }] }];
    })(),
    {
      label: t().deleteSection,
      icon: "trash",
      danger: true,
      disabled: actions.pending(SET_KEY),
      onClick: () => void confirmDelete(section),
    },
  ];
  return (
    <>
      <Pane.Split>
        <Pane label={t().sections} width={{ min: 360, default: 520 }} scrollKey={`venue-public-${venue().id}`}>
          {/* named by what it holds, not by the page the sidebar already names */}
          <Section
            icon="world"
            title={words().visibilityAndLinks}
            summary={publicEnabled() ? t().previewLiveDescription : t().publicPageOffNotice}
            actions={[{ label: t().copyPageLink, icon: "copy", disabled: copying() !== null, onClick: () => void copyLink("page") }]}
          >
            <Check
              switch
              label={t().publicPageOn}
              checked={publicEnabled()}
              disabled={actions.pending("public-page")}
              onChange={setPublicPage}
            />
            <Row icon="external-link" lines={[t().openPublicPage, t().openPublicPageLabel]} href={`/app/venue/public/${venue().id}`} />
            <Row
              icon="device-tv"
              lines={[t().copyMonitorLink, t().fullDisplayDescription]}
              action={{ label: t().copyLink, icon: "copy", disabled: copying() !== null, onClick: () => void copyLink("monitor") }}
            />
          </Section>
          <Section
            icon="layout-list"
            title={t().sections}
            count={sections().length}
            summary={`${t().sectionsDescription} ${
              atSectionLimit()
                ? t().sectionLimitHint({ count: sectionTotal(), max: MAX_PUBLIC_SECTIONS })
                : t().sectionCount({ count: sectionTotal(), max: MAX_PUBLIC_SECTIONS })
            }`}
            actions={[
              {
                label: t().addSection,
                icon: "plus",
                disabled: actions.pending(SET_KEY) || prompting() || atSectionLimit(),
                onClick: () => void openAdd(),
              },
            ]}
          >
            <Show when={overLimits()}>
              <Notice tone="warn">
                {t().pageOverLimits({
                  sections: visibleSections().length,
                  items: itemsIn(visibleSections()),
                  maxSections: MAX_PUBLIC_SECTIONS,
                  maxItems: MAX_PUBLIC_MENU_ITEMS,
                })}
              </Notice>
            </Show>
            <Show when={sections().length > 0} fallback={<Empty illustration={<Illustration name="welcome" />} text={t().noSections} />}>
              <List label={t().sections}>
                <For each={sections()}>
                  {(section, index) => (
                    <Row
                      icon={iconName(sectionKindIcon(section.kind))}
                      current={selectedSectionId() === section.id}
                      lines={[
                        section.title,
                        section.enabled
                          ? sectionKindLabel(section.kind, t())
                          : `${sectionKindLabel(section.kind, t())} · ${t().sectionDraft}`,
                      ]}
                      end={
                        <>
                          <Button
                            variant="ghost"
                            icon="arrow-up"
                            label={moveLabel(-1, section.title)}
                            disabled={reorderBlocked() || index() === 0}
                            onClick={() => move(section, -1)}
                          />
                          <Button
                            variant="ghost"
                            icon="arrow-down"
                            label={moveLabel(1, section.title)}
                            disabled={reorderBlocked() || index() === sections().length - 1}
                            onClick={() => move(section, 1)}
                          />
                          <Menu
                            label={t().sectionActions({ title: section.title })}
                            disabled={actions.pending(sectionKey(section.id))}
                            items={sectionMenu(section)}
                          />
                        </>
                      }
                    />
                  )}
                </For>
              </List>
            </Show>
            {/* k2b-ui gap: no live region in v2; the move is announced to assistive technology here. */}
            <Text type="meta" muted>
              <span role="status" aria-live="polite">
                {announcement()}
              </span>
            </Text>
          </Section>
        </Pane>
        <Pane
          label={t().preview}
          scrollKey={`venue-preview-${venue().id}`}
          status={<StatusRow lead={t().preview} loading={previewQuery.refreshing()} />}
        >
          <Show
            when={!previewWaiting()}
            fallback={
              // k2b-ui gap: Loading reserves the known section rows, but not the public renderer's cards and hours.
              <Loading rows={Math.max(1, previewSectionCount())} lines={2} />
            }
          >
            <Show when={!previewFailed()} fallback={<Failed text={t().previewFailed} onRetry={() => void refreshPreview("retry")} />}>
              <Show when={previewQuery.data()}>
                {(status) => (
                  // k2b-ui gap (lane PS: MinimalLayout ui="v2" and a public page recipe): the public page is not on v2 yet; its own components draw the preview in a canvas.
                  <Canvas label={t().preview}>
                    {/* the page's own cards keep the pane's text edge, so no card edge stands on the grip's line */}
                    <div class="px-5 pb-5">
                      <PublicPageBody
                        status={status()}
                        layout="preview"
                        selectedSectionId={selectedSectionId()}
                        feedback={<FeedbackPreview />}
                      />
                    </div>
                  </Canvas>
                )}
              </Show>
            </Show>
          </Show>
        </Pane>
      </Pane.Split>
      <Show when={dialogView()} keyed>
        {(view) => view(dialogOpen)}
      </Show>
    </>
  );
}
