// The state stands in a file of its own: `review-code.tsx` draws the diff with its own classes and stays free of v2.
import { Empty, Illustration } from "@k2b/ui/v2";

/** In place of the files when no line holds the search, with the way back to all of them. */
export const NoMatch = (props: { text: string; clear: string; onClear: () => void }) => (
  <div role="status">
    <Empty illustration={<Illustration name="search" />} text={props.text} inlineAction={{ label: props.clear, onClick: props.onClear }} />
  </div>
);
