import { useLocale } from "@k2b/ui";
import { Popover, useToast } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { insertsPlaceholder } from "../../../[id]/_components/detail/events";
import { PlaceholderList } from "./PlaceholderList";
import { placeholderMessages } from "./words";

/** In the strip above a template: the list whose placeholder goes to where the caret stood last. */
export function PlaceholderButton(props: { author: string }) {
  const locale = useLocale();
  const t = () => placeholderMessages.resolve([locale()]).t;
  const toast = useToast();
  const [open, setOpen] = createSignal(false);
  return (
    <span class="nb-template-placeholders" title={t().typingHint}>
      <Popover
        title={t().placeholders}
        icon="braces"
        width={300}
        open={open()}
        onOpenChange={setOpen}
        content={
          <PlaceholderList
            author={props.author}
            onPick={(placeholder) => {
              setOpen(false);
              if (!insertsPlaceholder(placeholder)) toast(t().notInserted, { status: "bad" });
            }}
          />
        }
      >
        <span class="nb-sr">{t().placeholders}</span>
        <span class="nb-template-wide" aria-hidden="true">
          {t().placeholders}
        </span>
      </Popover>
    </span>
  );
}
