import { useLocale } from "@k2b/ui";
import { Canvas, useToast } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { insertsPlaceholder } from "../../../[id]/_components/detail/events";
import { StripPopover } from "../../../[id]/_components/template/StripPopover.port";
import { PlaceholderList } from "./PlaceholderList.port";
import { placeholderMessages } from "./words";

/** In the strip above a template: the list whose placeholder goes to where the caret stood last. */
export function PlaceholderButton(props: { author: string }) {
  const locale = useLocale();
  const t = () => placeholderMessages.resolve([locale()]).t;
  const toast = useToast();
  const [open, setOpen] = createSignal(false);
  return (
    <StripPopover
      title={t().placeholders}
      hint={t().typingHint}
      icon="braces"
      width={300}
      open={open()}
      onOpenChange={setOpen}
      content={
        <Canvas label={t().filledIn}>
          <PlaceholderList
            author={props.author}
            onPick={(placeholder) => {
              setOpen(false);
              if (!insertsPlaceholder(placeholder)) toast(t().notInserted, { status: "bad" });
            }}
          />
        </Canvas>
      }
    >
      <span class="nb-sr">{t().placeholders}</span>
      <span class="nb-template-wide" aria-hidden="true">
        {t().placeholders}
      </span>
    </StripPopover>
  );
}
