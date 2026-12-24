import { Empty, Failed, Illustration } from "@k2b/ui/v2";

/** No place is open: none is saved yet, or the address names one that is not saved (`missing`). */
export const NoPlace = (props: { missing: boolean; text: string; add: { label: string; onClick: () => void } }) => (
  <Empty illustration={<Illustration name={props.missing ? "missing" : "welcome"} />} text={props.text} inlineAction={props.add} />
);

/** The provider has no forecast for the open place at the moment. */
export const NoForecast = (props: { text: string; onRetry: () => void }) => (
  <Failed illustration={<Illustration name="offline" />} text={props.text} onRetry={props.onRetry} />
);
