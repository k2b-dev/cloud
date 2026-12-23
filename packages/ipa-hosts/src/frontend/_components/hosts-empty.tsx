// The states stand in a file of their own: `hosts.port.tsx` draws the mockup's markup and stays free of v2.
import { Empty, Illustration } from "@k2b/ui/v2";

/** A small section of a record that holds nothing: one quiet line between its neighbors. */
export const EmptySection = (props: { text: string }) => <Empty quiet text={props.text} />;

/** A group without hosts: its list is the record's main part, so the motif stands in it. */
export const EmptyGroup = (props: { text: string }) => <Empty illustration={<Illustration name="welcome" />} text={props.text} />;
