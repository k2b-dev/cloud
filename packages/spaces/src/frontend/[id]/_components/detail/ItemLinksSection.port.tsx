import { openCloudResourcePicker } from "@k2b/cloud/browser/resource-picker";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { Button, Dialog, Field, Input, Menu, Notice, useToast } from "@k2b/ui/v2";
import { createSignal, For, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { SpaceItemLink, SpaceItemLinkPreview, SpaceItemResourceReferenceInput } from "@/contracts";
import { linkHostname, parseGitHubLink } from "@/lib/link-targets";
import { createRetryToasts } from "../../../lib/feedback";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import type { SpaceItemDetail } from "../workspace/workspace-types";

type Props = {
  spaceId: string;
  itemId: string;
  /** Cloud resource references, related tasks (`spaces.item`) first. */
  references: SpaceItemDetail["references"];
  /** External links with the previews known at render time. */
  links: SpaceItemLink[];
  canEdit: boolean;
  /** Re-reads the canonical detail after a write. */
  onChanged: () => void;
};

const isHttpUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
};

/** A site's favicon; falls back to a generic icon when the host serves none. */

/**
 * One "Linked" list per item: related tasks and other Cloud resource references, then external URLs.
 * GitHub links render their cached issue or pull request state; the section
 * fills a missing GitHub preview once through the API after mount so SSR never
 * waits on GitHub.
 */
/**
 * The links of an open item, ported from the approved mockup v6 (frame "task", styles in item.port.css): its head counts
 * them and holds the two ways to add one; each link a row with its symbol, its name and where it points, a pull request's
 * state as dot and word, and its menu. It stands in the open item's Canvas (port markup).
 */
export default function ItemLinksSection(props: Props) {
  const t = useSpaceMessages();
  const toast = useToast();
  const retryToast = createRetryToasts(toast);
  const [filled, setFilled] = createSignal<SpaceItemLink[] | null>(null);
  const links = () => filled() ?? props.links;

  onMount(() => {
    const missing = props.links.some((link) => link.preview === null && parseGitHubLink(link.url));
    if (!missing) return;
    void apiClient[":id"].items[":itemId"].links
      .$get({ param: { id: props.spaceId, itemId: props.itemId } })
      .then(async (response) => {
        if (response.ok) setFilled(await response.json());
      })
      .catch(() => {
        // A failed fill keeps the plain links; the next detail load retries.
      });
  });

  const unlinkReference = mutations.create<void, { type: string; id: string }>({
    mutation: async (ref, { abortSignal }) => {
      const response = await apiClient[":id"].items[":itemId"].references.$delete(
        { param: { id: props.spaceId, itemId: props.itemId }, json: { ref } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readResponseError(response, t.unlinkResourceFailed));
    },
    onSuccess: () => props.onChanged(),
    onError: (error) => toast(error.message, { status: "bad" }),
  });

  type LinkReferenceIntent = { itemId: string; reference: SpaceItemResourceReferenceInput };
  const linkReference = mutations.create<void, LinkReferenceIntent, { intent: LinkReferenceIntent }>({
    onBefore: (intent) => ({ intent }),
    mutation: async ({ itemId, reference }, { abortSignal }) => {
      const response = await apiClient[":id"].items[":itemId"].references.$post(
        { param: { id: props.spaceId, itemId }, json: reference },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readResponseError(response, t.linkResourceFailed));
    },
    onSuccess: () => props.onChanged(),
    // The picker has closed, so Retry links the captured choice to the same item, and stays until closed.
    onError: (error, context) => retryToast(error.message, () => context && linkReference.mutate(context.intent), { keep: true }),
  });

  const [addError, setAddError] = createSignal<string>();
  type AddLinkIntent = { itemId: string; link: { url: string; label: string | null } };
  // A failure stays in the open form, under its fields (submitLink): adding again sends what the fields say then.
  const addLink = mutations.create<void, AddLinkIntent>({
    mutation: async ({ itemId, link }, { abortSignal }) => {
      const response = await apiClient[":id"].items[":itemId"].links.$post(
        { param: { id: props.spaceId, itemId }, json: link },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readResponseError(response, t.addLinkFailed));
    },
    onSuccess: () => {
      setFilled(null);
      props.onChanged();
    },
    onError: (error) => setAddError(error.message),
  });

  const removeLink = mutations.create<void, string>({
    mutation: async (url, { abortSignal }) => {
      const response = await apiClient[":id"].items[":itemId"].links.$delete(
        { param: { id: props.spaceId, itemId: props.itemId }, json: { url } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readResponseError(response, t.removeLinkFailed));
    },
    onSuccess: () => {
      setFilled(null);
      props.onChanged();
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });

  const busy = () => unlinkReference.loading() || linkReference.loading() || addLink.loading() || removeLink.loading();

  const linkCloudResource = async () => {
    const selected = await openCloudResourcePicker({
      title: t.linkCloudResource,
      excludeRefs: [{ type: "spaces.item", id: props.itemId }, ...props.references.map((reference) => reference.ref)],
      requireReader: true,
    });
    if (!selected) return;
    await linkReference.mutate({ itemId: props.itemId, reference: { ref: selected.ref, label: selected.title } });
  };

  const [adding, setAdding] = createSignal(false);
  const [url, setUrl] = createSignal("");
  const [label, setLabel] = createSignal("");
  const [urlError, setUrlError] = createSignal<string>();
  const openAdding = () => {
    setAddError(undefined);
    setAdding(true);
  };
  const submitLink = async () => {
    const value = url().trim();
    if (!value || !isHttpUrl(value)) return setUrlError(t.invalidLinkUrl);
    setAddError(undefined);
    const outcome = await addLink.mutate({ itemId: props.itemId, link: { url: value, label: label().trim() || null } });
    if (outcome !== "success") return;
    setAdding(false);
    setUrl("");
    setLabel("");
  };
  const stateLabel = (state: SpaceItemLinkPreview["state"]) =>
    state === "open" ? t.linkStateOpen : state === "merged" ? t.linkStateMerged : t.linkStateClosed;
  const referenceIcon = (reference: SpaceItemDetail["references"][number]) =>
    (
      reference.resource?.icon ??
      (reference.ref.type === "spaces.item" ? "checkbox" : reference.ref.type === "mail.conversation" ? "mail" : "link")
    ).replace(/^ti\s+ti-/, "");
  const unlinkMenu = (name: string, run: () => void, words: string) =>
    props.canEdit ? (
      <Menu label={t.moreActionsFor({ label: name })} items={[{ label: words, icon: "unlink", disabled: busy(), onClick: run }]} />
    ) : undefined;

  /** A row's name opens what it names; one the person can no longer open stands as words. */
  const name = (title: string, href: string | undefined) =>
    href ? (
      <a class="it-nm" href={href}>
        {title}
      </a>
    ) : (
      <span class="it-nm">{title}</span>
    );

  return (
    <section class="it-sec" data-port="" aria-label={t.links}>
      <h3 class="it-sh">
        {t.links}
        <em>{props.references.length + links().length}</em>
        <Show when={props.canEdit}>
          <span class="it-sh-act">
            <Button variant="text" icon="link-plus" disabled={busy()} onClick={openAdding}>
              {t.addLink}
            </Button>
            <Button variant="text" icon="cloud-plus" disabled={busy()} onClick={() => void linkCloudResource()}>
              {t.linkCloudResource}
            </Button>
          </span>
        </Show>
      </h3>
      <For each={props.references}>
        {(reference) => {
          const href = reference.resource?.links?.find((link) => link.rel === "open")?.href;
          // A reference the person can no longer open stays visible and says why.
          const second = !href
            ? reference.ref.type === "spaces.item"
              ? t.taskUnavailable
              : t.resourceUnavailable
            : reference.resource?.title !== reference.label
              ? reference.resource?.title
              : undefined;
          return (
            <div class="it-drow">
              <i class={`ti ti-${referenceIcon(reference)} it-lead`} aria-hidden="true" />
              {name(reference.label, href)}
              <Show when={second}>{(words) => <span class="it-meta">{words()}</span>}</Show>
              <span class="it-end">{unlinkMenu(reference.label, () => unlinkReference.mutate(reference.ref), t.unlink)}</span>
            </div>
          );
        }}
      </For>
      <For each={links()}>
        {(link) => {
          const preview = link.preview;
          const github = parseGitHubLink(link.url);
          const title =
            preview?.title ?? link.label ?? (github ? `${github.owner}/${github.repo}#${github.number}` : linkHostname(link.url));
          const second = preview
            ? `${preview.repo}#${preview.number}`
            : link.label
              ? linkHostname(link.url)
              : link.url.replace(/^https?:\/\//, "");
          return (
            <div class="it-drow">
              <i
                class={`ti ti-${preview?.type === "pull" ? "git-pull-request" : github ? "brand-github" : "world"} it-lead`}
                aria-hidden="true"
              />
              {name(title, link.url)}
              <span class="it-meta">{second}</span>
              <span class="it-end">
                <Show when={preview}>
                  {(state) => (
                    <span class="it-state" classList={{ "it-ok": state().state === "open", "it-warn": state().state !== "open" }}>
                      <span class="it-sdot" />
                      {stateLabel(state().state)}
                    </span>
                  )}
                </Show>
                {unlinkMenu(title, () => removeLink.mutate(link.url), t.removeLink)}
              </span>
            </div>
          );
        }}
      </For>
      <Show when={adding()}>
        <Dialog
          title={t.addLink}
          open
          onOpenChange={(open) => !open && setAdding(false)}
          foot={
            <>
              <Button onClick={() => setAdding(false)}>{t.cancel}</Button>
              <Button variant="primary" icon="link-plus" busy={addLink.loading()} onClick={() => void submitLink()}>
                {t.addLink}
              </Button>
            </>
          }
        >
          <Field label={t.linkUrl} name="link-url" error={urlError()} required>
            <Input
              type="url"
              value={url()}
              placeholder="https://"
              onInput={(value) => {
                setUrl(value);
                setUrlError(undefined);
              }}
            />
          </Field>
          <Field label={t.linkLabel} name="link-label" hint={t.linkLabelDescription} optional={t.optional}>
            <Input value={label()} onInput={setLabel} />
          </Field>
          <Show when={addError()}>
            {(message) => (
              <Notice tone="bad" icon="alert-circle">
                {message()}
              </Notice>
            )}
          </Show>
        </Dialog>
      </Show>
    </section>
  );
}
