import { Button, Dialog, Lookup, type LookupLoad } from "@k2b/ui/v2";
import { openDialog } from "./lib/open-dialog";

export type SpacePickerOptions = {
  locale: string;
  /** The question, such as "Where should it go?". */
  title: string;
  /** What is searched, such as "Spaces"; the search field is named after it. */
  label: string;
  placeholder: string;
  cancel: string;
  /** The Spaces that match a search, best first. */
  load: LookupLoad;
};

/**
 * Asks in which Space something goes, such as a new task from outside a Space: a v2 dialog with a search of the
 * Spaces, which shows the first ones at once and narrows while the person types. A pick closes it with that Space's
 * ID; Cancel, Escape or a press outside close it with none.
 */
export const chooseSpace = (options: SpacePickerOptions): Promise<string | undefined> =>
  openDialog<string | undefined>(options.locale, (close) => (
    <Dialog
      title={options.title}
      open
      onOpenChange={(open) => !open && close(undefined)}
      foot={<Button onClick={() => close(undefined)}>{options.cancel}</Button>}
    >
      <Lookup
        single
        label={options.label}
        placeholder={options.placeholder}
        value={[]}
        onChange={(value) => {
          if (value[0]) close(value[0]);
        }}
        load={options.load}
      />
    </Dialog>
  ));
