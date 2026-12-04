import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import { announce, Button, Dialog, Field, Input, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { apiClient } from "@/api/client";
import { normalizePageTemplateName, PAGE_TEMPLATE_NAME_MAX_LENGTH, type PageTemplateSummary } from "@/lib/page-templates";
import { openV2Dialog } from "../../../lib/open-v2-dialog";
import { notebookWorkspaceMessages } from "../../messages";
import { readErrorMessage } from "../settings/utils";

type Messages = ReturnType<(typeof notebookWorkspaceMessages)["resolve"]>["t"];

/** What the dialog did: the saved template, and whether it replaced the text of one the notebook had. */
type Saved = { template: PageTemplateSummary; replaced: boolean };

/** The notebook's own template with this name, ignoring case, as the server compares names. */
const ownTemplateNamed = async (
  notebookId: string,
  name: string,
  locale: string,
  signal: AbortSignal,
): Promise<PageTemplateSummary | null> => {
  const res = await apiClient[":id"]["page-templates"].$get({ param: { id: notebookId } }, { init: { signal } });
  if (!res.ok) return null;
  const needle = sameName(name, locale);
  return (await res.json()).find((template) => !template.builtIn && template.name.toLocaleLowerCase(locale) === needle) ?? null;
};

/** A name as the server compares it: normalized, ignoring case. */
const sameName = (name: string, locale: string) => (normalizePageTemplateName(name) ?? name.trim()).toLocaleLowerCase(locale);

/**
 * The name dialog. It stays open until the template is saved, so a failed save keeps the name; a name the notebook
 * already uses asks once whether to replace that template's text. The hint, the replace question and an error share
 * the field's one line under the name, so the question takes the hint's place.
 */
function SaveAsTemplateDialog(props: {
  notebookId: string;
  noteId: string;
  initialName: string;
  t: Messages;
  locale: string;
  close: (saved: Saved | undefined) => void;
}) {
  const [open, setOpen] = createSignal(true);
  const [name, setName] = createSignal(props.initialName.slice(0, PAGE_TEMPLATE_NAME_MAX_LENGTH));
  const [error, setError] = createSignal<string | null>(null);
  /** The own template whose text a second press replaces, once the name turned out to be taken. */
  const [replacing, setReplacing] = createSignal<PageTemplateSummary | null>(null);
  const t = () => props.t;

  const finish = (saved: Saved | undefined) => {
    setOpen(false);
    props.close(saved);
  };

  const asksReplace = () => {
    const target = replacing();
    return Boolean(target && sameName(target.name, props.locale) === sameName(name(), props.locale));
  };

  // A form's save: it reads the name when it runs and says a failure at the field, so the button shows no toast.
  const save = mutation.create({
    mutation: async (_: void, { abortSignal }): Promise<Saved | null> => {
      const trimmed = name().trim();
      setError(null);
      try {
        const target = replacing();
        if (target && asksReplace()) {
          const res = await apiClient[":id"]["page-templates"][":templateId"].$patch(
            { param: { id: props.notebookId, templateId: target.id }, json: { noteId: props.noteId } },
            { init: { signal: abortSignal } },
          );
          if (!res.ok) throw new Error(await readErrorMessage(res, t().failedSaveTemplate));
          return { template: await res.json(), replaced: true };
        }
        const res = await apiClient[":id"]["page-templates"].$post(
          { param: { id: props.notebookId }, json: { name: trimmed, noteId: props.noteId } },
          { init: { signal: abortSignal } },
        );
        if (res.status === 409) {
          const existing = await ownTemplateNamed(props.notebookId, trimmed, props.locale, abortSignal);
          // a dialog closed meanwhile asks nothing any more
          abortSignal.throwIfAborted();
          if (existing) {
            setReplacing(existing);
            announce(t().replaceTemplateConfirm({ name: existing.name }));
            return null;
          }
        }
        if (!res.ok) throw new Error(await readErrorMessage(res, t().failedSaveTemplate));
        const template = (await res.json()) as PageTemplateSummary;
        abortSignal.throwIfAborted();
        return { template, replaced: false };
      } catch (cause) {
        if (abortSignal.aborted) throw cause;
        const message = cause instanceof Error ? cause.message : t().failedSaveTemplate;
        setError(message);
        announce(message, { assertive: true });
        throw new Error(message);
      }
    },
    onSuccess: (saved) => {
      if (saved) finish(saved);
    },
  });
  const submit = () => {
    if (name().trim()) void save.mutate();
  };
  const cancel = () => {
    save.abort();
    finish(undefined);
  };

  return (
    <Dialog
      title={t().saveAsTemplateTitle}
      mark={{ icon: "template" }}
      open={open()}
      onOpenChange={(next) => {
        if (!next) cancel();
      }}
      foot={
        <>
          <Button onClick={cancel}>{t().cancel}</Button>
          <Button variant="primary" disabled={!name().trim()} mutation={save} failed={false} action={submit}>
            {asksReplace() ? t().replaceTemplate : error() ? t().retry : t().saveAsTemplateTitle}
          </Button>
        </>
      }
    >
      <Field
        label={t().templateName}
        hint={asksReplace() ? t().replaceTemplateConfirm({ name: replacing()?.name ?? name().trim() }) : t().templateNameHint}
        error={error() ?? undefined}
        required
      >
        <Input
          value={name()}
          onInput={setName}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isComposingKey(event)) return;
            event.preventDefault();
            submit();
          }}
          maxLength={PAGE_TEMPLATE_NAME_MAX_LENGTH}
          icon="template"
          disabled={save.loading()}
          autocomplete="off"
        />
      </Field>
    </Dialog>
  );
}

/** "Save as template…" for the tree and the note panel: the note's current text becomes a template of its notebook. */
export function useSaveAsTemplate(notebookId: string) {
  const locale = useLocale();
  // The toast belongs to the caller, so it outlives the dialog that closes with the save.
  const toast = useToast();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  return {
    save: async (note: { id: string; title: string }): Promise<PageTemplateSummary | undefined> => {
      const saved = await openV2Dialog<Saved | undefined>(
        (close) => (
          <SaveAsTemplateDialog notebookId={notebookId} noteId={note.id} initialName={note.title} t={t()} locale={locale()} close={close} />
        ),
        locale(),
      );
      if (!saved) return undefined;
      toast(saved.replaced ? t().templateReplaced({ name: saved.template.name }) : t().templateSaved({ name: saved.template.name }), {
        status: "ok",
      });
      return saved.template;
    },
  };
}
