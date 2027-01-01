import { mutation as mutations } from "@k2b/stdlib/solid";
import { Button, confirm, Dialog, Field, Notice, openDialog, Select, StatusRow, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, onCleanup } from "solid-js";
import { apiClient } from "@/api/client";
import type { ContactTag } from "../../service";
import { safeTagColor } from "../../shared";
import { readErrorMessage } from "./api";
import { resultsMessages } from "./results-messages";

type BookOption = { id: string; name: string };

type BulkIntent =
  | { action: "tags"; bookId: string; contactIds: string[]; tagIds: string[] }
  | { action: "move"; bookId: string; contactIds: string[]; targetBookId: string }
  | { action: "export"; bookId: string; contactIds: string[] }
  | { action: "delete"; bookId: string; contactIds: string[] };

type BulkResult = { action: "tags" | "move" | "delete"; contactCount: number } | { action: "export"; blob: Blob; filename: string };

const saveBlob = (blob: Blob, filename: string) => {
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(href), 0);
};

export default function ContactsBulkActions(props: {
  bookId: string;
  selectedIds: () => string[];
  visibleIds: () => string[];
  tags: ContactTag[];
  writableBooks: BookOption[];
  onSelectVisible: () => void;
  onClear: () => void;
  onChanged: () => Promise<void>;
}) {
  const locale = useLocale();
  const t = () => resultsMessages.resolve([locale()]).t;
  const [preparing, setPreparing] = createSignal(false);
  const [reconciling, setReconciling] = createSignal(false);
  let disposed = false;
  const toast = useToast();
  let notice: string | undefined;
  const dismiss = () => {
    if (notice) toast.dismiss(notice);
    notice = undefined;
  };

  const runMutation = mutations.create<BulkResult, BulkIntent, BulkIntent>({
    onBefore: (intent) => {
      dismiss();
      return intent;
    },
    mutation: async (intent, { abortSignal }) => {
      if (intent.action === "tags") {
        const response = await apiClient.books[":bookId"].contacts.bulk.tags.$post(
          {
            param: { bookId: intent.bookId },
            json: { contactIds: intent.contactIds, tagIds: intent.tagIds },
          },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(await readErrorMessage(response, t().couldNotAddTags));
        return { action: "tags", contactCount: intent.contactIds.length };
      }

      if (intent.action === "move") {
        const response = await apiClient.books[":bookId"].contacts.bulk.move.$post(
          {
            param: { bookId: intent.bookId },
            json: { contactIds: intent.contactIds, targetBookId: intent.targetBookId },
          },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(await readErrorMessage(response, t().couldNotMoveContacts));
        return { action: "move", contactCount: intent.contactIds.length };
      }

      if (intent.action === "export") {
        const response = await apiClient.books[":bookId"].contacts.bulk["export.vcf"].$post(
          {
            param: { bookId: intent.bookId },
            json: { contactIds: intent.contactIds },
          },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(await readErrorMessage(response, t().couldNotExportContacts));
        // The server names the file after the book; a blob link would not carry that name.
        const encoded = /filename\*=UTF-8''([^;]+)/.exec(response.headers.get("content-disposition") ?? "")?.[1];
        const filename = encoded ? decodeURIComponent(encoded) : "contacts-selection.vcf";
        return { action: "export", blob: await response.blob(), filename };
      }

      const response = await apiClient.books[":bookId"].contacts.bulk.delete.$post(
        {
          param: { bookId: intent.bookId },
          json: { contactIds: intent.contactIds },
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().couldNotDeleteContacts));
      return { action: "delete", contactCount: intent.contactIds.length };
    },
    onSuccess: (result) => {
      if (result.action === "export") {
        saveBlob(result.blob, result.filename);
        return;
      }

      if (disposed) return;
      if (result.action === "move") {
        toast(t().contactsMoved({ count: result.contactCount }), { status: "ok" });
      } else if (result.action === "delete") {
        toast(t().contactsDeleted({ count: result.contactCount }), { status: "ok" });
      }

      setReconciling(true);
      // Directory queries own read failures and retries. The write has already succeeded.
      void props.onChanged().then(() => {
        if (disposed) return;
        if (result.action === "tags")
          toast(t().tagsAddedToContacts({ count: result.contactCount }), { title: t().tagsAdded, status: "ok" });
        props.onClear();
      });
    },
    onError: (error, intent) => {
      if (disposed || !intent) return;
      notice = toast(error.message, {
        status: "bad",
        keep: true,
        retry: () => {
          if (!disposed && !busy()) void runMutation.mutate(intent);
        },
      });
    },
  });

  onCleanup(() => {
    disposed = true;
    dismiss();
    runMutation.abort();
  });

  const prepare = async (action: BulkIntent["action"]) => {
    if (disposed || busy()) return;
    const bookId = props.bookId;
    const contactIds = [...props.selectedIds()];
    if (contactIds.length === 0) return;
    setPreparing(true);
    try {
      if (action === "delete") {
        const accepted = await confirm({
          title: t().deleteContactsTitle,
          description: t().deleteContactsConfirm({ count: contactIds.length }),
          confirm: t().deleteAction,
          danger: true,
        });
        if (accepted && !disposed) void runMutation.mutate({ action, bookId, contactIds });
      } else if (action === "export") {
        void runMutation.mutate({ action, bookId, contactIds });
      } else {
        const tagging = action === "tags";
        const choices = tagging ? props.tags : props.writableBooks.filter((book) => book.id !== bookId);
        if (!choices.length) {
          toast(tagging ? t().noTagsAvailableHint : t().noTargetBookHint, {
            title: tagging ? t().noTagsAvailable : t().noTargetBook,
          });
          return;
        }
        const options = tagging
          ? props.tags.map(({ id, name, color }) => ({ value: id, label: name, color: safeTagColor(color) }))
          : choices.map(({ id, name }) => ({ value: id, label: name }));
        const values = await openDialog<string[] | null>((close) => {
          const [selected, setSelected] = createSignal<string[]>([]);
          return (
            <Dialog
              open
              title={tagging ? t().addTags : t().moveContactsTitle({ count: contactIds.length })}
              onOpenChange={(open) => {
                if (!open) close(null);
              }}
              foot={
                <>
                  <Button onClick={() => close(null)}>{t().cancel}</Button>
                  <Button variant="primary" disabled={!selected().length} onClick={() => close(selected())}>
                    {tagging ? t().addTags : t().moveAction}
                  </Button>
                </>
              }
            >
              <Notice tone={tagging ? "neutral" : "warn"}>{tagging ? t().addTagsSubtitle : t().moveConsequence}</Notice>
              <Field name={tagging ? "tags" : "book"} label={tagging ? t().tagsLabel : t().targetBook}>
                {tagging ? (
                  <Select
                    multiple
                    search
                    options={options}
                    placeholder={t().findTag}
                    noResults={t().noTagFound}
                    value={selected()}
                    onChange={setSelected}
                  />
                ) : (
                  <Select options={options} value={selected()[0] ?? ""} onChange={(v) => setSelected([v])} />
                )}
              </Field>
            </Dialog>
          );
        }, locale());
        if (!values?.length || disposed) return;
        if (action === "tags") void runMutation.mutate({ action, bookId, contactIds, tagIds: values });
        else void runMutation.mutate({ action, bookId, contactIds, targetBookId: values[0]! });
      }
    } catch (error) {
      if (!disposed) toast(error instanceof Error ? error.message : t().couldNotPrepareBulkAction, { status: "bad" });
    } finally {
      if (!disposed) setPreparing(false);
    }
  };

  const disabled = () => busy() || props.selectedIds().length === 0;
  const busy = () => preparing() || runMutation.loading() || reconciling();

  return (
    <StatusRow
      lead={t().contactsListLabel}
      selection={{
        count: t().selectedCount({ count: props.selectedIds().length }),
        actions: [
          {
            label: t().selectPage,
            icon: "checks",
            onClick: props.onSelectVisible,
            disabled: busy() || props.visibleIds().length === 0,
          },
          { label: t().tagAction, icon: "tags", onClick: () => void prepare("tags"), disabled: disabled() },
          { label: t().moveAction, icon: "folder-symlink", onClick: () => void prepare("move"), disabled: disabled() },
          { label: t().exportAction, icon: "download", onClick: () => void prepare("export"), disabled: disabled() },
          { label: t().deleteAction, icon: "trash", danger: true, onClick: () => void prepare("delete"), disabled: disabled() },
        ],
        clear: { label: t().exitSelection, onClick: props.onClear, disabled: busy() },
      }}
    />
  );
}
