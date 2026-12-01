import { Bar, Inline, Mark, Text } from "@k2b/ui/v2";
import { Show } from "solid-js";

/** Who shares a public page: the Cloud installation's name and sign. */
export type PublicOrg = { name: string; logo?: string };

/**
 * The top of a page a visitor opens without an account: the installation's sign and name, no app bar and no
 * navigation (mockup `p-pubdoc`, `p-pubform`). `note` adds how it reached them, such as "· geteilt über Cloud".
 * k2b-ui gap: the shared Bar clips a long installation name without an ellipsis on a narrow screen.
 */
export function PublicTop(props: { org: PublicOrg; note?: string }) {
  return (
    <Bar
      start={
        <Inline>
          <Mark icon="cloud" image={props.org.logo} />
          <Text weight="medium">{props.org.name}</Text>
          <Show when={props.note}>{(note) => <Text muted>{note()}</Text>}</Show>
        </Inline>
      }
    />
  );
}
