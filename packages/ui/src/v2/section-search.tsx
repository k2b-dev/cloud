import { createSignal, Show } from "solid-js";
import { useUiMessages } from "../intl/messages";
import { Button } from "./button";
import { Input } from "./controls";

// The search of a section's head lives here, not in `structure.tsx`: a page whose sections have no search loads none of
// its code. The app brings it with `SectionSearch` in `Section search`, as a head brings `HeadSearch`.

export type SectionSearchProps = {
  /** What it searches, such as "Mitglieder suchen": the magnifier's name and hint, and the field's name and placeholder. */
  label: string;
  /** The words searched now; the caller filters the section's rows with them. */
  value: string;
  /** The words as they are typed; "" when the search is cleared or closed. */
  onInput: (value: string) => void;
};

/**
 * The search of a section's head (`Section search`): a magnifier at the start of the head's end. Pressed, the field opens
 * in the head's row itself, over its title and deeds, so nothing below moves, and takes the focus. Its words keep it
 * open, also on the server's page. Escape or "Clear" empties it, closes it and hands the focus back to the magnifier;
 * when the focus leaves it empty, it closes too.
 */
export const SectionSearch = (props: SectionSearchProps) => {
  const t = useUiMessages();
  const [open, setOpen] = createSignal(props.value !== "");
  let place: HTMLSpanElement | undefined;
  let field: HTMLInputElement | HTMLTextAreaElement | undefined;
  const magnifier = () => place?.querySelector<HTMLElement>(":scope > .k2-btn");
  const close = () => {
    props.onInput("");
    setOpen(false);
    magnifier()?.focus();
  };
  return (
    <span
      class="k2-sh-search"
      ref={place}
      data-open={open() ? "" : undefined}
      onFocusOut={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        if (props.value === "") setOpen(false);
      }}
    >
      <Button
        variant="ghost"
        icon="search"
        label={props.label}
        onClick={() => {
          setOpen(true);
          field?.focus();
        }}
      />
      <Show when={open()}>
        <span class="k2-sh-search-field">
          <Input
            type="search"
            icon="search"
            label={props.label}
            placeholder={props.label}
            value={props.value}
            onInput={props.onInput}
            ref={(element) => {
              field = element;
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
              event.preventDefault();
              close();
            }}
            end={<Button variant="text" icon="x" label={t().clear} onClick={close} />}
          />
        </span>
      </Show>
    </span>
  );
};
