import { mutation } from "@k2b/stdlib/solid";
import { toast, useLocale } from "@k2b/ui";
import { Button, Failed, Loading } from "@k2b/ui/v2";
import { onCleanup } from "solid-js";
import { notebookWorkspaceMessages } from "../../messages";
import { noteFromVersion, restoreVersion } from "./restore";

const useWords = () => {
  const locale = useLocale();
  return () => notebookWorkspaceMessages.resolve([locale()]).t;
};

/** Newer, older and close, beside the heading of the list. */
export function HistorySteps(props: { newer: boolean; older: boolean; onNewer: () => void; onOlder: () => void; onClose: () => void }) {
  const t = useWords();
  return (
    <>
      <Button
        variant="ghost"
        icon="chevron-up"
        label={t().newerVersion}
        disabled={!props.newer}
        reason={props.newer ? undefined : t().newestReached}
        onClick={props.onNewer}
      />
      <Button
        variant="ghost"
        icon="chevron-down"
        label={t().olderVersion}
        disabled={!props.older}
        reason={props.older ? undefined : t().oldestReached}
        onClick={props.onOlder}
      />
      <Button variant="ghost" icon="x" label={t().closeHistory} onClick={props.onClose} />
    </>
  );
}

/** What a version is used for: as the note's text again, or as a note of its own. Without a reason against it, both work. */
export function HistoryActions(props: {
  notebookId: string;
  noteId: string;
  versionId: string | null;
  noRestore?: string;
  noCopy?: string;
  onRestored: (undoVersionId: string | null) => void;
  onCopied: (noteId: string) => void;
}) {
  const t = useWords();
  const place = { notebookId: props.notebookId, noteId: props.noteId };
  let over = false;
  onCleanup(() => {
    over = true;
  });
  // What comes after is part of the work: it also happens, and a failure also shows, when the history closed meanwhile.
  const restore = mutation.create({
    mutation: async (versionId: string) => {
      const { onRestored } = props;
      const { restoreFailed, restoreFailedHint } = t();
      try {
        onRestored((await restoreVersion(place, versionId, restoreFailedHint)).previousVersionId);
      } catch (error) {
        toast.error(error instanceof Error && error.message ? error.message : restoreFailedHint, { title: restoreFailed });
        throw error;
      }
    },
  });
  const copy = mutation.create({
    mutation: async (versionId: string) => {
      const { copyVersionFailed, copyVersionFailedHint } = t();
      try {
        const { id } = await noteFromVersion(place, versionId, copyVersionFailedHint);
        if (!over) props.onCopied(id);
      } catch (error) {
        toast.error(error instanceof Error && error.message ? error.message : copyVersionFailedHint, { title: copyVersionFailed });
        throw error;
      }
    },
  });
  const run = (work: typeof restore) => {
    if (props.versionId) void work.mutate(props.versionId);
  };
  return (
    <>
      <Button mutation={copy} failed={false} action={() => run(copy)} disabled={!!props.noCopy || restore.loading()} reason={props.noCopy}>
        {t().restoreAsCopy}
      </Button>
      <Button
        variant="primary"
        mutation={restore}
        failed={false}
        action={() => run(restore)}
        disabled={!!props.noRestore || copy.loading()}
        reason={props.noRestore}
      >
        {t().restore}
      </Button>
    </>
  );
}

/** Rows that are on their way. */
export const HistoryLoading = (props: { rows: number }) => <Loading rows={props.rows} lines={2} />;

/** What did not load, with the way to try again. */
export const HistoryFailed = (props: { text: string; onRetry: () => void }) => <Failed quiet text={props.text} onRetry={props.onRetry} />;
