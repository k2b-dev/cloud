import { createComputed, createSignal, on, Show } from "solid-js";
import { useUiMessages } from "../intl/messages";
import { Button } from "./button";
import { Input } from "./controls";
import { safeProps } from "./safe-props";

// The search of a section's head lives here, not in `structure.tsx`: a page whose sections have no search loads none of
// its code. The app brings it with `SectionSearch` in `Section search`, as a head brings `HeadSearch`.

export type SectionSearchProps = {
  /** What it searches, such as "Mitglieder suchen": the magnifier's name and hint, and the field's name and placeholder. */
  label: string;
  /** The words searched now; the caller filters the section's rows with them. */
  value: string;
  /** The words as they are typed; "" when the search is cleared. */
  onInput: (value: string) => void;
};

/**
 * The search of a section's head (`Section search`): a magnifier at the start of the head's end. Pressed, the field opens
 * in the head's row itself, over its title and deeds, so nothing below moves, and takes the focus. Words keep it open,
 * also words the app sets and those of the server's page; when the app empties them while the focus is elsewhere, it
 * closes. Escape (in the field or on "Clear") and "Clear" empty it, close it and hand the focus back to the magnifier;
 * when the focus leaves it empty, it closes too, and a focus that would rest on nothing goes back to the magnifier.
 */
export const SectionSearch = (incoming: SectionSearchProps) => {
  // read also in the focus and key handlers, where a conditional value would make a memo without an owner
  const props = safeProps(incoming);
  const t = useUiMessages();
  const [shown, setShown] = createSignal(props.value !== "");
  let place: HTMLSpanElement | undefined;
  let field: HTMLInputElement | HTMLTextAreaElement | undefined;
  const magnifier = () => place?.querySelector<HTMLElement>(":scope > .k2-btn");
  const holdsFocus = () => !!place && place.contains(document.activeElement);
  // The app's words: words open it, as on the server's page; emptied while the focus is elsewhere, it closes.
  createComputed(
    on(
      () => props.value,
      (value) => {
        if (value !== "") setShown(true);
        else if (!holdsFocus()) setShown(false);
      },
      { defer: true },
    ),
  );
  /** The one way it closes: shut, and the focus back to the magnifier when it asks so or would rest on nothing. */
  const shut = (focusBack: boolean) => {
    setShown(false);
    if (!place?.isConnected) return;
    const active = document.activeElement;
    if (focusBack || !active || active === document.body) magnifier()?.focus();
  };
  const clear = () => {
    if (props.value !== "") props.onInput("");
    shut(true);
  };
  return (
    <span
      class="k2-sh-search"
      ref={place}
      data-open={shown() ? "" : undefined}
      // a listener of its own (not delegated to the document), so Escape stops here before a dialog or a page around
      // takes it
      on:keydown={(event) => {
        // Escape in the field and on "Clear" alike
        if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !shown()) return;
        event.preventDefault();
        event.stopPropagation();
        clear();
      }}
      onFocusOut={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        // left empty: it closes; a focus that went nowhere comes back to the magnifier once the field is gone
        // the check runs again then: in between the app may set words or the focus may come back
        if (shown() && props.value === "")
          queueMicrotask(() => {
            if (!place?.isConnected || props.value !== "" || holdsFocus()) return;
            shut(false);
          });
      }}
    >
      <Button
        variant="ghost"
        icon="search"
        label={props.label}
        onClick={() => {
          setShown(true);
          field?.focus();
        }}
      />
      <Show when={shown()}>
        <span class="k2-sh-search-field">
          <Input
            type="search"
            icon="search"
            label={props.label}
            placeholder={props.label}
            value={props.value}
            onInput={(value) => props.onInput(value)}
            ref={(element) => {
              field = element;
            }}
            end={<Button variant="text" icon="x" label={t().clear} onClick={clear} />}
          />
        </span>
      </Show>
    </span>
  );
};
