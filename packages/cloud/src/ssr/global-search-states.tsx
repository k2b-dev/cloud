/* What the search dialog shows where it has no hit to show: nothing found, a failed search, nothing chosen yet. */
import { Empty, Failed, Illustration } from "@k2b/ui/v2";
import { Show } from "solid-js";

/** No hit for the words: the title says so, the sentence offers the way out (`way`) in the middle of the dialog. */
export const NothingFound = (props: { title?: string; text: string; way?: { label: string; onClick: () => void } }) => (
  <div class="gs-none" role="status">
    <Empty illustration={<Illustration name="search" />} title={props.title} text={props.text} inlineAction={props.way} />
  </div>
);

/** A search that failed: beside hits that stay it is one quiet line. */
export const SearchFailed = (props: { text: string; quiet: boolean; onRetry: () => void }) => (
  <Failed quiet={props.quiet} text={props.text} onRetry={props.onRetry} />
);

/** The preview before a hit is chosen, or while the first hits are on their way. */
export const PreviewPlace = (props: { text: string; waiting: boolean }) => (
  <Show when={props.waiting} fallback={<Empty illustration={<Illustration name="preview" />} text={props.text} />}>
    <Empty quiet text={props.text} />
  </Show>
);
