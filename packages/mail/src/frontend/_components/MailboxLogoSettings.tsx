import { chooseFiles } from "@k2b/cloud/browser/files";
import { toBase64 } from "@k2b/stdlib";
import { mutation as mutations, query } from "@k2b/stdlib/solid";
import { Button, FileDropzone, InlineGuidance, NumberInput, Paper, Placeholder, toast, useLocale } from "@k2b/ui";
import { Canvas, createDraft, describeChanges, Field, Input, Section, useSettingsDialog } from "@k2b/ui/v2";
import { batch, createEffect, createMemo, createSignal, createUniqueId, Match, on, onCleanup, Show, Switch } from "solid-js";
import { isServer } from "solid-js/web";
import { apiClient } from "../../api/client";
import { type MailboxComposeLogo, mailboxLogoDisplayHeight } from "../../contracts";
import { readApiError } from "./api-response";
import { useMailSettings } from "./MailSettingsControls";
import { mailRetry } from "./mail-failure-text";
import { mailSettingsMessages } from "./mail-settings-messages";

type Logo = NonNullable<MailboxComposeLogo["logo"]>;
type LogoUpload = { expectedVersionId?: string | null; content: string; displayWidth?: number; altText?: string };

/** The largest file the server accepts; larger files are not read or sent. */
const MAX_LOGO_BYTES = 102_400;
const DEFAULT_DISPLAY_WIDTH = 200;
const LOGO_ACCEPT = "image/png,image/jpeg,.png,.jpg,.jpeg";

/** The stored bytes of a logo, as the server sent them: its data URL already carries canonical padded base64. */
const storedContent = (logo: Logo): string => logo.dataUrl.slice(logo.dataUrl.indexOf(",") + 1);

/**
 * The mailbox logo that `{{ mailbox.logo }}` places in signatures. Mailbox admins upload, replace, adjust, and remove it;
 * people with write access see the same values with every control disabled. The server checks the file and the right.
 */
export default function MailboxLogoSettings(props: { mailboxId: string; canManage: boolean }) {
  const settings = useMailSettings();
  const host = useSettingsDialog();
  const locale = useLocale();
  const messages = createMemo(() => mailSettingsMessages.resolve([locale()]).t);
  const id = createUniqueId();
  const dropzoneId = `mail-logo-file-${id}`;
  let altInput: HTMLInputElement | HTMLTextAreaElement | undefined;
  const logoQuery = query.create({
    enabled: () => !isServer,
    source: () => props.mailboxId,
    load: async (mailboxId, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["compose-logo"].$get(
        { param: { mailboxId } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, messages().failedLoadLogo));
      return response.json();
    },
  });
  // `undefined` until the first load answers; `null` when the mailbox has no logo.
  const [logo, setLogo] = createSignal<Logo | null | undefined>(undefined);
  const [conflict, setConflict] = createSignal(false);
  const draft = createDraft<{ displayWidth: number | null; altText: string }>({ displayWidth: DEFAULT_DISPLAY_WIDTH, altText: "" });
  const displayWidth = () => draft.value().displayWidth;
  const setDisplayWidth = (width: number | null) => draft.set("displayWidth", width);
  const altText = () => draft.value().altText;
  const setAltText = (text: string) => draft.set("altText", text);
  const adoptLogo = (current: Logo | null, preserveDetails = false) => {
    const fields = { displayWidth: current?.displayWidth ?? DEFAULT_DISPLAY_WIDTH, altText: current?.altText ?? "" };
    // Validate the new logo with its own text. A transient missing-text error also moves a scrolled panel in WebKit.
    batch(() => {
      setLogo(current);
      draft.saved(fields, preserveDetails && current ? draft.stored() : draft.value());
    });
  };
  createEffect(
    on(logoQuery.data, (data) => {
      if (!data) return;
      adoptLogo(data.logo, conflict());
      if (conflict()) {
        setUploadError();
        setDetailsError();
      }
      setConflict(false);
    }),
  );
  const [uploadError, setUploadError] = createSignal<string>();
  const [detailsError, setDetailsError] = createSignal<string>();

  // Saving disables the control that started it; focus returns to a control that stays.
  const focusControl = (controlId: string) => queueMicrotask(() => document.getElementById(controlId)?.focus({ preventScroll: true }));

  const putLogo = async (json: LogoUpload, abortSignal: AbortSignal) => {
    const response = await apiClient.mailboxes[":mailboxId"]["compose-logo"].$put(
      { param: { mailboxId: props.mailboxId }, json },
      { init: { signal: abortSignal } },
    );
    if (response.status === 409) {
      setConflict(true);
      throw new Error(messages().logoChanged);
    }
    if (!response.ok) throw new Error(await readApiError(response, messages().failedSaveLogo));
    return (await response.json()).logo;
  };
  // A cancelled save (the settings closed meanwhile) reaches neither handler, so it never reports success.
  const upload = mutations.create<Logo | null, LogoUpload>({
    mutation: (json, { abortSignal }) => putLogo(json, abortSignal),
    onSuccess: (next) => {
      adoptLogo(next);
      setDetailsError();
      toast.success(messages().logoUploaded);
      focusControl(dropzoneId);
    },
    onError: (error) => {
      // A conflict shows once, in the notice above the logo.
      if (!conflict()) setUploadError(error.message);
      focusControl(dropzoneId);
    },
  });
  const saveDetails = mutations.create<Logo | null, LogoUpload>({
    mutation: (json, { abortSignal }) => putLogo(json, abortSignal),
    onSuccess: (next) => {
      adoptLogo(next);
      toast.success(messages().logoDetailsSaved);
      queueMicrotask(() => altInput?.focus({ preventScroll: true }));
    },
    onError: (error) => {
      if (!conflict()) setDetailsError(error.message);
      queueMicrotask(() => altInput?.focus({ preventScroll: true }));
    },
  });
  const remove = mutations.create<void, string>({
    mutation: async (expectedVersionId, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"]["compose-logo"].$delete(
        { param: { mailboxId: props.mailboxId }, query: { expectedVersionId } },
        { init: { signal: abortSignal } },
      );
      if (response.status === 409) {
        setConflict(true);
        throw new Error(messages().logoChanged);
      }
      if (!response.ok) throw new Error(await readApiError(response, messages().failedRemoveLogo));
    },
    onSuccess: () => {
      adoptLogo(null);
      setUploadError();
      setDetailsError();
      toast.success(messages().logoRemoved);
      focusControl(dropzoneId);
    },
    onError: (error) => {
      if (!conflict()) void toast.error(error.message);
    },
  });
  // A file read that finishes after the settings closed must not start an upload.
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    upload.abort();
    saveDetails.abort();
    remove.abort();
  });

  // Reading the chosen file is part of the upload: no other change may start meanwhile.
  const [reading, setReading] = createSignal(false);
  const uploading = () => reading() || upload.loading();
  const busy = () => uploading() || saveDetails.loading() || remove.loading();
  const loaded = () => logo() !== undefined;
  const editable = () => props.canManage && loaded() && !busy();
  const detailsEditable = () => editable() && Boolean(logo());
  const trimmedAlt = () => altText().trim();
  const chooseFile = async (file: File | undefined) => {
    if (!file) return;
    setUploadError();
    if (file.size > MAX_LOGO_BYTES) {
      setUploadError(messages().logoTooLarge);
      return;
    }
    let content: string;
    setReading(true);
    try {
      content = toBase64(new Uint8Array(await file.arrayBuffer()));
    } catch {
      setUploadError(messages().logoReadFailed);
      return;
    } finally {
      setReading(false);
    }
    if (disposed) return;
    // A replacement keeps the stored width and alt text; a first upload takes the server's defaults.
    const current = logo();
    await upload.mutate(
      current
        ? { content, expectedVersionId: current.versionId, displayWidth: current.displayWidth, altText: current.altText }
        : { content, expectedVersionId: null },
    );
  };

  host?.add({
    changes: () => describeChanges(draft, { displayWidth: messages().logoDisplayWidth, altText: messages().logoAltText }),
    invalid: () => !props.canManage || !logo() || !trimmedAlt() || displayWidth() === null || uploading() || remove.loading() || conflict(),
    discard: () => {
      draft.discard();
      setDetailsError();
    },
    save: async () => {
      const current = logo();
      const width = displayWidth();
      if (!current || width === null) throw new Error(messages().failedSaveLogo);
      setDetailsError();
      // Versions are immutable: a new width or alt text stores the same bytes again.
      const result = await saveDetails.mutate({
        expectedVersionId: current.versionId,
        content: storedContent(current),
        displayWidth: width,
        altText: trimmedAlt(),
      });
      if (result !== "success") throw saveDetails.error();
    },
  });

  const confirmRemove = async () => {
    const current = logo();
    if (!current) return;
    const confirmed = await settings.confirm(messages().removeLogoDescription, {
      title: messages().removeLogoTitle,
      confirmText: messages().removeLogo,
      danger: true,
    });
    if (confirmed) await remove.mutate(current.versionId);
  };

  return (
    <Section title={messages().logo} summary={messages().logoDescription}>
      <Show when={conflict()}>
        <InlineGuidance tone="warning" icon="ti ti-alert-triangle" role="alert">
          {messages().logoChanged}{" "}
          <Button variant="text" size="xs" type="button" disabled={logoQuery.loading()} onClick={() => void logoQuery.refresh()}>
            {messages().loadCurrentLogo}
          </Button>
          <Show when={logoQuery.error() && !logoQuery.loading()}> {messages().failedLoadLogo}</Show>
        </InlineGuidance>
      </Show>
      <Canvas label={messages().logoPreview}>
        <div class="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,15rem)]">
          {/* One fixed box for every state; the logo's box comes from its stored size, so nothing moves while it loads. */}
          {/* The logo sits on the white paper recipients see, also in dark mode. */}
          <Paper
            class="flex h-44 min-w-0 items-center justify-center overflow-hidden"
            style={{ "background-color": logo() ? "#fff" : undefined }}
            data-mail-logo-stage
          >
            <Switch>
              <Match when={logo()}>
                {(current) => (
                  <img
                    src={current().dataUrl}
                    alt={current().altText}
                    title={messages().logoPreview}
                    width={current().displayWidth}
                    height={mailboxLogoDisplayHeight(current())}
                    class="block max-h-[calc(100%-2rem)] max-w-[calc(100%-2rem)] object-contain"
                    // The stored pixel size, not the rounded height, keeps the box identical before and after the image loads.
                    style={{ height: "auto", "aspect-ratio": `${current().pixelWidth} / ${current().pixelHeight}` }}
                  />
                )}
              </Match>
              <Match when={logo() === null}>
                {/* The small motif a Placeholder chooses itself: the stage is too low for the full picture over two lines. */}
                <Placeholder title={messages().noLogoTitle} titleLevel={4} description={messages().noLogo} />
              </Match>
              <Match when={!logoQuery.loading() && logoQuery.error()}>
                {(error) => (
                  <Placeholder
                    state="error"
                    title={messages().logoFailedTitle}
                    titleLevel={4}
                    description={mailRetry(locale(), error().message, messages().failedLoadLogo).text}
                    inlineAction={{ label: mailRetry(locale()).retryLabel, onClick: () => void logoQuery.refresh() }}
                  />
                )}
              </Match>
              <Match when={true}>
                <Placeholder state="loading" title={messages().loadingLogo} />
              </Match>
            </Switch>
          </Paper>
          <FileDropzone
            id={dropzoneId}
            aria-label={logo() ? messages().replaceLogo : messages().uploadLogo}
            accept={LOGO_ACCEPT}
            multiple={false}
            icon="ti ti-photo-up"
            title={logo() ? messages().replaceLogo : messages().uploadLogo}
            subtitle={messages().logoLimits}
            dropLabel={messages().dropLogo}
            class="sm:[&_.k2b-dropzone]:h-44"
            busy={uploading()}
            disabled={!editable()}
            error={uploadError}
            // This device or any Cloud app that offers files, such as Files.
            choose={() => chooseFiles({ accept: LOGO_ACCEPT, maxBytes: MAX_LOGO_BYTES, openDetail: host?.openDetail })}
            onDrop={([file]) => chooseFile(file)}
          />
        </div>
      </Canvas>
      <NumberInput
        label={messages().logoDisplayWidth}
        description={messages().logoDisplayWidthDescription}
        value={displayWidth}
        onValueChange={setDisplayWidth}
        min={1}
        max={600}
        allowNegative={false}
        suffix="px"
        disabled={!detailsEditable()}
      />
      <Field
        name="mail-logo-alt"
        label={messages().logoAltText}
        hint={messages().logoAltTextDescription}
        required
        error={logo() && !trimmedAlt() ? messages().logoAltTextRequired : detailsError()}
      >
        <Input ref={altInput} value={altText()} onInput={setAltText} maxLength={200} disabled={!detailsEditable()} />
      </Field>
      <Show when={!props.canManage}>
        <InlineGuidance icon="ti ti-lock">{messages().logoAdminOnly}</InlineGuidance>
      </Show>
      <Button variant="ghost" size="sm" type="button" disabled={!detailsEditable()} onClick={() => void confirmRemove()}>
        {messages().removeLogo}
      </Button>
    </Section>
  );
}
