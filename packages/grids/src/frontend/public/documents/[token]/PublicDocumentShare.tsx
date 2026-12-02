import { Button, useLocale } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import { resolvePublicMessages } from "../../messages";
import { type SharedDocument, SharedDocumentGone, SharedDocumentView } from "./SharedDocumentView";

export type { SharedDocument } from "./SharedDocumentView";

/**
 * A document someone shared by link, for a visitor without an account, as the content of the Empfang column
 * (`MinimalLayout reception`, whose plate names the installation that shares it): the file with its sign, its name
 * three facts in words, its first page and the one task, downloading. A link that expired or was
 * revoked says so in one sentence, without a download.
 */
export function PublicDocumentShare(props: { document?: SharedDocument; sharedBy?: string }): JSX.Element {
  const locale = useLocale();
  const t = () => resolvePublicMessages(locale()).t;
  return (
    <Show when={props.document} fallback={<SharedDocumentGone icon="link-off" title={t().documentGoneTitle} text={t().documentGoneText} />}>
      {(file) => (
        <SharedDocumentView
          file={file()}
          description={props.sharedBy ? t().sharedBy({ name: props.sharedBy }) : undefined}
          labels={{ size: t().sizeLabel, issued: t().issuedLabel, validUntil: t().validUntilLabel }}
          download={() => (
            <Button variant="primary" icon="download" href={file().downloadHref} download>
              {t().download}
            </Button>
          )}
        />
      )}
    </Show>
  );
}
