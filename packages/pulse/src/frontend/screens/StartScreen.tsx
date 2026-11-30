import { navigateTo } from "@k2b/ssr/nav";
import { Empty, Pane, useToast, Workspace } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { usePulseMessages } from "../use-messages";
import { NewBaseDialog } from "./base-lifecycle";
import { baseHref } from "./base-nav";
import { useScreenMessages } from "./messages";

/**
 * Pulse before the first base: no sidebar, only the way to begin in the middle of the page. The start tiles and the
 * deletions an admin follows here come later (#4542).
 */
export default function StartScreen() {
  const t = usePulseMessages();
  const words = useScreenMessages();
  const toast = useToast();
  const [creating, setCreating] = createSignal(false);
  return (
    <Workspace>
      <Pane label={words().startLabel} center>
        <Empty
          icon="activity-heartbeat"
          text={words().firstBaseLead}
          action={{ label: t().newBase, icon: "plus", onClick: () => setCreating(true) }}
        />
      </Pane>
      <NewBaseDialog
        open={creating()}
        onOpenChange={setCreating}
        onCreated={(base) => {
          toast(t().baseCreated, { status: "ok" });
          navigateTo(baseHref(base.id));
        }}
      />
    </Workspace>
  );
}
