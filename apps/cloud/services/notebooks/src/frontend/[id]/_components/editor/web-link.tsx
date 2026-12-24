import { isComposingKey } from "@k2b/stdlib/browser";
import { Button, Dialog, Field, Input } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { openV2Dialog } from "../../../lib/open-v2-dialog";
import { notebookWorkspaceMessages } from "../../messages";

export function requestWebLink(locale = document.documentElement.lang || "en") {
  const { t } = notebookWorkspaceMessages.resolve([locale]);
  return openV2Dialog<string | undefined>((close) => {
    const [value, setValue] = createSignal("");
    const [error, setError] = createSignal(false);
    const submit = () => {
      const url = URL.parse(value().trim());
      if (!url || !["http:", "https:"].includes(url.protocol)) return setError(true);
      close(url.href.replaceAll("(", "%28").replaceAll(")", "%29"));
    };
    return (
      <Dialog
        title={t.webLink}
        open
        onOpenChange={(open) => {
          if (!open) close(undefined);
        }}
        foot={
          <>
            <Button onClick={() => close(undefined)}>{t.cancel}</Button>
            <Button variant="primary" disabled={!value().trim()} onClick={submit}>
              {t.moreInsert}
            </Button>
          </>
        }
      >
        <Field label="URL" required error={error() ? t.urlHint : undefined}>
          <Input
            type="url"
            value={value()}
            onInput={(next) => {
              setValue(next);
              setError(false);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !isComposingKey(event)) {
                event.preventDefault();
                submit();
              }
            }}
          />
        </Field>
      </Dialog>
    );
  }, locale);
}
