import { swapPage } from "@k2b/ssr/nav";
import { Button, Inline, List, Pane, Section, Text, useToast, Workspace } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import type { PulseBaseNav } from "../../contracts";
import { usePulseMessages } from "../use-messages";
import { DeletingBase, NewBaseDialog } from "./base-lifecycle";
import { baseHref } from "./base-nav";
import { useScreenMessages } from "./messages";

export type StartScreenProps = {
  /** Bases in deletion the person administers: they follow or resume the deletion here until it finishes. */
  deleting: PulseBaseNav[];
};

/**
 * Pulse before the first base: no sidebar, the page's line and its one deed in the middle of the page, as the first
 * start of every app (mockup empty-start-tiles v4: the line as the page's title, centred, on the phone at the start).
 * Pulse has one way to begin, an empty base, so "Neue Basis" is the primary button and there are no cards to choose
 * from; the ways to the first source wait in the empty base. An admin whose bases are being deleted follows them
 * under it, since no sidebar names them here.
 */
export default function StartScreen(props: StartScreenProps) {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const toast = useToast();
  const [creating, setCreating] = createSignal(false);
  return (
    // the start's one deed stands in the middle of the page on every width, so no main action floats beside it
    <Workspace>
      {/* the deletions an admin follows stand in the same centred column under the deed */}
      <Pane label={words().startLabel} center>
        {/* k2b-ui gap: Text has no heading level; v4 makes this line the page's h1 */}
        <Text type="lead">{words().firstBaseLead}</Text>
        <Inline>
          <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>
            {t().newBase}
          </Button>
        </Inline>
        <Show when={props.deleting.length > 0}>
          <Section title={words().deletingTitle} count={props.deleting.length}>
            <List label={words().deletingTitle}>
              <For each={props.deleting}>{(base) => <DeletingBase base={base} />}</For>
            </List>
          </Section>
        </Show>
      </Pane>
      <NewBaseDialog
        open={creating()}
        onOpenChange={setCreating}
        onCreated={(base) => {
          toast(t().baseCreated, { status: "ok" });
          void swapPage(baseHref(base.id));
        }}
      />
    </Workspace>
  );
}
