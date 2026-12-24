import { useLocale } from "@k2b/ui";
import { Button, Check, DateInput, Field, ImageInput, Input, Section, SegmentedControl, Text } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { createStore } from "solid-js/store";
import {
  isExternalMenuImage,
  MAX_PUBLIC_MENU_ITEMS,
  type PublicSection,
  type PublicSectionInput,
  publicLinkHref,
} from "../../../contracts";
import { type VenueMessages, venueMessages } from "../../../messages";
import { createSave, SaveDialog, type SaveDialogProps } from "./save-dialog";

type MenuItemDraft = {
  id: string;
  name: string;
  description: string;
  info: string;
  price: string;
  image: string | null;
  availableFrom: string | null;
  availableUntil: string | null;
};

type LinkDraft = {
  id: string;
  label: string;
  href: string;
};

export const sectionKindIcon = (kind: PublicSection["kind"]): string => {
  if (kind === "menu") return "ti ti-tools-kitchen-2";
  if (kind === "notice") return "ti ti-speakerphone";
  if (kind === "links") return "ti ti-link";
  return "ti ti-markdown";
};

export const sectionKindLabel = (kind: PublicSection["kind"], t: VenueMessages): string => {
  if (kind === "menu") return t.menu;
  if (kind === "notice") return t.notice;
  if (kind === "links") return t.links;
  return t.markdown;
};

const sectionText = (section: PublicSection, key: "markdown" | "text"): string => {
  const value = section.content[key];
  return typeof value === "string" ? value : "";
};

const readMenuItems = (section: PublicSection | null): MenuItemDraft[] => {
  const items = Array.isArray(section?.content.items) ? section.content.items : [];
  return items
    .map((raw, index) => {
      const item = raw as Record<string, unknown>;
      return {
        id: String(index + 1),
        name: String(item.name ?? ""),
        description: String(item.description ?? ""),
        info: String(item.info ?? item.allergens ?? ""),
        price: String(item.price ?? ""),
        image: typeof item.image === "string" ? item.image : null,
        availableFrom: typeof item.availableFrom === "string" ? item.availableFrom : null,
        availableUntil: typeof item.availableUntil === "string" ? item.availableUntil : null,
      };
    })
    .filter((item) => item.name || item.description || item.info || item.price || item.image);
};

const readLinks = (section: PublicSection | null): LinkDraft[] => {
  const links = Array.isArray(section?.content.links) ? section.content.links : [];
  return links
    .map((raw, index) => {
      const link = raw as Record<string, unknown>;
      return {
        id: String(index + 1),
        label: String(link.label ?? ""),
        href: String(link.href ?? ""),
      };
    })
    .filter((link) => link.label || link.href);
};

const menuContent = (items: MenuItemDraft[]) => ({
  items: items
    .map((item) => ({
      name: item.name.trim(),
      description: item.description.trim(),
      info: item.info.trim(),
      price: item.price.trim(),
      image: item.image || null,
      availableFrom: item.availableFrom,
      availableUntil: item.availableUntil,
    }))
    .filter((item) => item.name),
});

const linksContent = (links: LinkDraft[]) => ({
  links: links.map((link) => ({ label: link.label.trim(), href: link.href.trim() })).filter((link) => link.label && link.href),
});

const hasMenuContent = (item: MenuItemDraft) =>
  Boolean(item.name.trim() || item.description.trim() || item.info.trim() || item.price.trim() || item.image);

/** Why each field of the draft cannot be saved, keyed by the field it belongs to; empty when the draft is valid. */
const sectionFieldErrors = (
  draft: { title: string; kind: PublicSection["kind"]; items: MenuItemDraft[]; links: LinkDraft[] },
  t: VenueMessages,
): Record<string, string> => {
  const errors: Record<string, string> = {};
  if (!draft.title.trim()) errors.title = t.titleRequired;
  if (draft.kind === "menu") {
    for (const item of draft.items) {
      if (hasMenuContent(item) && !item.name.trim()) errors[`item:${item.id}:name`] = t.menuItemNameRequired;
      if (item.availableFrom && item.availableUntil && item.availableFrom > item.availableUntil) {
        errors[`item:${item.id}:availability`] = t.menuAvailabilityInvalid({ name: item.name.trim() || t.item });
      }
    }
    const first = draft.items[0];
    if (first && !draft.items.some((item) => item.name.trim())) errors[`item:${first.id}:name`] ??= t.addMenuItemRequired;
  }
  if (draft.kind === "links") {
    for (const link of draft.links) {
      const label = link.label.trim();
      const href = link.href.trim();
      if (href && !publicLinkHref(href)) errors[`link:${link.id}:href`] = t.linkUrlInvalid;
      else if (label && !href) errors[`link:${link.id}:href`] = t.linkRequiredFields;
      if (href && !label) errors[`link:${link.id}:label`] = t.linkRequiredFields;
    }
    const first = draft.links[0];
    if (first && !draft.links.some((link) => link.label.trim() && link.href.trim())) {
      errors[`link:${first.id}:href`] ??= t.addLinkRequired;
    }
  }
  return errors;
};

const buildPublicSectionContent = (
  kind: PublicSection["kind"],
  text: string,
  items: MenuItemDraft[],
  links: LinkDraft[],
): PublicSectionInput["content"] => {
  if (kind === "menu") return menuContent(items);
  if (kind === "links") return linksContent(links);
  return { markdown: text, text };
};

/**
 * Adds or edits one public section and saves it itself: fields say what is missing or wrong after the first
 * attempt to save, and the dialog stays open with its input until the server confirms the save.
 */
export function PublicSectionDialog(
  props: SaveDialogProps<PublicSectionInput> & {
    nextPosition: number;
    /** Whether the Venue's public page is on, so the switch says who sees the section. */
    publicPageEnabled: boolean;
    initial?: PublicSection;
    title?: string;
    submitLabel?: string;
    /** Menu items the Venue's other sections hold; with this menu's rows, they count toward {@link MAX_PUBLIC_MENU_ITEMS}. */
    otherMenuItems: number;
    /** The Venue's public ID, which tells its own menu images from images at other addresses. */
    venueId: string;
  },
) {
  const locale = useLocale();
  const dialog = createSave(props);
  const t = () => venueMessages.resolve([locale()]).t;
  let nextItemId = 1;
  const newItem = (): MenuItemDraft => ({
    id: String(nextItemId++),
    name: "",
    description: "",
    info: "",
    price: "",
    image: null,
    availableFrom: null,
    availableUntil: null,
  });
  let nextLinkId = 1;
  const newLink = (): LinkDraft => ({ id: String(nextLinkId++), label: "", href: "" });
  const initialItems = readMenuItems(props.initial ?? null);
  const initialLinks = readLinks(props.initial ?? null);
  nextItemId = initialItems.length + 1;
  nextLinkId = initialLinks.length + 1;
  const [kind, setKind] = createSignal<PublicSection["kind"]>(props.initial?.kind ?? "markdown");
  const [title, setTitle] = createSignal(props.initial?.title ?? "");
  // Visibility is its own explicit choice: saving an edit keeps whatever this switch shows.
  const [enabled, setEnabled] = createSignal(props.initial?.enabled ?? true);
  const [contentText, setContentText] = createSignal(
    props.initial ? sectionText(props.initial, props.initial.kind === "markdown" ? "markdown" : "text") : "",
  );
  const [items, setItems] = createStore<MenuItemDraft[]>(initialItems.length > 0 ? initialItems : [newItem()]);
  const [links, setLinks] = createStore<LinkDraft[]>(initialLinks.length > 0 ? initialLinks : [newLink()]);

  const updateItem = (id: string, patch: Partial<MenuItemDraft>) => {
    const index = items.findIndex((item) => item.id === id);
    if (index >= 0) setItems(index, patch);
  };
  const updateLink = (id: string, patch: Partial<LinkDraft>) => {
    const index = links.findIndex((link) => link.id === id);
    if (index >= 0) setLinks(index, patch);
  };

  const menuItemTotal = () => props.otherMenuItems + items.length;
  const atMenuItemLimit = () => menuItemTotal() >= MAX_PUBLIC_MENU_ITEMS;
  const addItem = () => {
    if (!atMenuItemLimit()) setItems(items.length, newItem());
  };
  const removeItem = (id: string) => {
    if (items.length > 1) setItems(items.filter((item) => item.id !== id));
  };
  // Fields say what is wrong only after the first attempt to save, not while someone is still typing.
  const [attempted, setAttempted] = createSignal(false);
  const errors = () =>
    attempted() ? sectionFieldErrors({ title: title(), kind: kind(), items: Array.from(items), links: Array.from(links) }, t()) : {};
  const fieldError = (key: string) => errors()[key];

  const addLink = () => setLinks(links.length, newLink());
  const removeLink = (id: string) => {
    if (links.length > 1) setLinks(links.filter((link) => link.id !== id));
  };

  const submit = () => {
    setAttempted(true);
    if (Object.keys(errors()).length > 0) return;
    void dialog.save({
      kind: kind(),
      title: title().trim(),
      content: buildPublicSectionContent(kind(), contentText(), Array.from(items), Array.from(links)),
      enabled: enabled(),
      position: props.nextPosition,
    });
  };

  return (
    <SaveDialog
      title={props.title ?? t().addPublicSection}
      icon={sectionKindIcon(kind()).replace("ti ti-", "")}
      // an edit keeps its kind: the dialog names it under its title instead of offering a choice
      meta={props.initial ? t().sectionKind({ kind: sectionKindLabel(kind(), t()) }) : undefined}
      submitLabel={props.submitLabel ?? t().addSection}
      open={props.open}
      onCancel={() => props.close(false)}
      onSubmit={submit}
      pending={dialog.pending()}
      error={dialog.error()}
    >
      <Show when={!props.initial}>
        <Field name="kind" label={t().sectionKindLabel}>
          <SegmentedControl
            name="kind"
            options={(["markdown", "menu", "notice", "links"] as const).map((value) => ({
              value,
              label: sectionKindLabel(value, t()),
              icon: sectionKindIcon(value).replace("ti ti-", ""),
            }))}
            value={kind()}
            onChange={(value) => setKind(value === "menu" || value === "notice" || value === "links" ? value : "markdown")}
          />
        </Field>
      </Show>
      <Field name="title" label={t().title} hint={t().sectionTitleDescription} error={fieldError("title")} required>
        <Input value={title()} onInput={setTitle} />
      </Field>
      <Check
        switch
        label={t().showOnPublicPage}
        description={
          !enabled()
            ? t().showOnPublicPageOffDescription
            : props.publicPageEnabled
              ? t().sectionPublicDetail
              : t().showOnPublicPagePageOffDescription
        }
        checked={enabled()}
        onChange={setEnabled}
      />
      <Show when={kind() === "markdown" || kind() === "notice"}>
        <Field name="content" label={t().content} hint={t().contentDescription}>
          <Input multiline rows={8} value={contentText()} onInput={setContentText} />
        </Field>
      </Show>
      <Show when={kind() === "links"}>
        <For each={links}>
          {(link, index) => (
            <Section
              title={t().linkNumber({ count: index() + 1 })}
              actions={[{ label: t().remove, icon: "trash", danger: true, disabled: links.length < 2, onClick: () => removeLink(link.id) }]}
            >
              <Field.Row>
                <Field
                  name={`link-${link.id}-label`}
                  label={t().label}
                  hint={t().linkLabelDescription}
                  error={fieldError(`link:${link.id}:label`)}
                  required
                >
                  <Input value={link.label} onInput={(value) => updateLink(link.id, { label: value })} />
                </Field>
                <Field
                  name={`link-${link.id}-href`}
                  label={t().url}
                  hint={t().linkUrlDescription}
                  error={fieldError(`link:${link.id}:href`)}
                  required
                >
                  <Input
                    type="url"
                    value={link.href}
                    placeholder="https://example.com"
                    onInput={(value) => updateLink(link.id, { href: value })}
                  />
                </Field>
              </Field.Row>
            </Section>
          )}
        </For>
        <Button icon="plus" onClick={addLink}>
          {t().addLink}
        </Button>
      </Show>
      <Show when={kind() === "menu"}>
        <For each={items}>
          {(item, index) => (
            <Section
              title={t().itemNumber({ count: index() + 1 })}
              actions={[{ label: t().remove, icon: "trash", danger: true, disabled: items.length < 2, onClick: () => removeItem(item.id) }]}
            >
              {/* An image at another address keeps showing while its item stays unchanged; saving a change needs it
                  uploaded again. The hint takes the description's place, so the layout stays. */}
              <Field
                name={`item-${item.id}-image`}
                label={t().image}
                hint={isExternalMenuImage(item.image, props.venueId) ? t().externalImageNotice : t().menuImageDescription}
              >
                <ImageInput value={item.image} onChange={(value) => updateItem(item.id, { image: value })} />
              </Field>
              <Field.Row>
                <Field
                  name={`item-${item.id}-name`}
                  label={t().name}
                  hint={t().menuNameDescription}
                  error={fieldError(`item:${item.id}:name`)}
                  required
                >
                  <Input value={item.name} onInput={(value) => updateItem(item.id, { name: value })} />
                </Field>
                <Field name={`item-${item.id}-price`} label={t().price} hint={t().priceDescription} optional={t().optional}>
                  <Input value={item.price} onInput={(value) => updateItem(item.id, { price: value })} />
                </Field>
              </Field.Row>
              <Field name={`item-${item.id}-description`} label={t().description} hint={t().menuDescription} optional={t().optional}>
                <Input multiline rows={2} value={item.description} onInput={(value) => updateItem(item.id, { description: value })} />
              </Field>
              <Field name={`item-${item.id}-info`} label={t().allergens} hint={t().allergensDescription} optional={t().optional}>
                <Input value={item.info} placeholder={t().containsNuts} onInput={(value) => updateItem(item.id, { info: value })} />
              </Field>
              <Field.Row>
                <Field name={`item-${item.id}-from`} label={t().availableFrom} optional={t().optional}>
                  <DateInput value={item.availableFrom ?? ""} onInput={(value) => updateItem(item.id, { availableFrom: value || null })} />
                </Field>
                <Field
                  name={`item-${item.id}-until`}
                  label={t().availableUntil}
                  hint={t().availabilityDescription}
                  error={fieldError(`item:${item.id}:availability`)}
                  optional={t().optional}
                >
                  <DateInput
                    value={item.availableUntil ?? ""}
                    onInput={(value) => updateItem(item.id, { availableUntil: value || null })}
                  />
                </Field>
              </Field.Row>
            </Section>
          )}
        </For>
        <Button icon="plus" disabled={atMenuItemLimit()} onClick={addItem}>
          {t().addMenuItem}
        </Button>
        {/* Always present, so reaching the limit changes its words, not the layout. */}
        <Text muted>
          {atMenuItemLimit()
            ? t().menuItemLimitHint({ count: menuItemTotal(), max: MAX_PUBLIC_MENU_ITEMS })
            : t().menuItemCount({ count: menuItemTotal(), max: MAX_PUBLIC_MENU_ITEMS })}
        </Text>
      </Show>
    </SaveDialog>
  );
}
