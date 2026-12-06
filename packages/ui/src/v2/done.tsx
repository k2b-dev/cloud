import { i18n } from "@k2b/stdlib";
import { useLocale } from "../intl/locale";
import { Icon } from "./icon";

// `Done` has a module of its own with its own words, so an island without it (every Workspace) loads neither.

const messages = /* @__PURE__ */ i18n.define({
  baseLocale: "en",
  messages: {
    en: { nothingToDo: "Nothing to do" },
    de: { nothingToDo: "Nichts zu tun" },
  },
});

export type DoneProps = {
  /**
   * The sentence assistive technology hears, such as "Jede Zahlung ist zugeordnet."; "Nichts zu tun" in the language
   * of the page when not set. It never shows.
   */
  label?: string;
};

/**
 * Nothing to do: a check in a green circle in the middle of the whole free place, without words or a way out (approved
 * 06.12.). It stands where the work would stand, such as an inbox of open cases that is cleared; after the last deed
 * the screen shows it at once, with no screen between ("Erledigt – Nächster Fall"), and while work is left the deed
 * goes straight to the next entry. A list that is empty for another reason, or behind a filter, is `Empty` with its
 * sentence and its way out.
 */
export const Done = (props: DoneProps) => {
  const locale = useLocale();
  return (
    <div class="k2-state" data-k2-part="Done" data-done="" role="status">
      <span class="k2-sign" aria-hidden="true">
        <Icon name="check" />
      </span>
      <span class="k2-hidden-text">{props.label ?? messages.resolve([locale()]).t.nothingToDo}</span>
    </div>
  );
};
