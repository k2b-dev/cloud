import { createSignal, Show } from "solid-js";
import { Button, Empty, Illustration, List, Notice, Pane, Row, Section, StatusRow, Text, Workspace } from "../src/v2";
import { ActionButton } from "../src/v2/button";

export const Demo = () => {
  const [busy, setBusy] = createSignal(false);
  const [calls, setCalls] = createSignal(0);
  const [order, setOrder] = createSignal<"both" | "reversed" | "one">("both");
  const [chosen, setChosen] = createSignal("none");
  const first = { label: "First option", onClick: () => setChosen("first") };
  const second = { label: "Second option", onClick: () => setChosen("second") };
  const [finished, setFinished] = createSignal(0);
  const [trackedRecovery, setTrackedRecovery] = createSignal(false);
  const [failure, setFailure] = createSignal<{ retry: () => Promise<void> }>();
  const recover = async (attempt: number) => {
    setFailure(undefined);
    await Promise.resolve();
    setFinished(attempt);
    if (attempt < 3) setFailure({ retry: () => recover(attempt + 1) });
  };
  setFailure({ retry: () => recover(1) });
  const retry = (label: string, icon?: string) => ({
    label,
    icon,
    busy: busy(),
    onClick: () => {
      setCalls((count) => count + 1);
      setBusy(true);
    },
  });
  return (
    <Workspace>
      <Pane label="Delivery updates">
        <Section title="Delivery updates" actions={[{ label: "Finish retry", onClick: () => setBusy(false) }]}>
          <Text>Retry calls: {calls()}</Text>
          <Notice tone="bad" primary={retry("Retry with icon", "refresh")}>
            The delivery update failed. Your list and selection stay.
          </Notice>
          <Notice tone="bad" primary={retry("Retry without icon")}>
            The delivery update failed. Your list and selection stay.
          </Notice>
          <Notice tone="bad" actions={[retry("Quiet retry with icon", "refresh")]}>
            The delivery update failed. Your list and selection stay.
          </Notice>
          <Notice tone="bad" actions={[retry("Quiet retry without icon")]}>
            The delivery update failed. Your list and selection stay.
          </Notice>
          <Button busy={busy()} icon="refresh" onClick={() => undefined}>
            Bound button look
          </Button>
        </Section>
        <Section title="Other action places">
          <ActionButton iconOnly action={retry("Retry icon only", "refresh")} />
          <List label="Deliveries">
            <Row lines={["Delivery 1042"]} action={retry("Reload delivery", "refresh")} />
          </List>
          <StatusRow
            lead="Delivery status"
            selection={{
              count: "1 selected",
              actions: [retry("Retry selected", "refresh")],
              clear: { label: "Clear", onClick: () => undefined },
            }}
          />
          <Empty
            illustration={<Illustration name="inbox" />}
            text="No delivery updates loaded."
            action={retry("Load updates", "refresh")}
          />
        </Section>
        <Section
          title="Changing notice options"
          actions={[
            { label: "Reverse options", onClick: () => setOrder("reversed") },
            { label: "Remove first option", onClick: () => setOrder("one") },
          ]}
        >
          <Notice tone="note" actions={order() === "both" ? [first, second] : order() === "reversed" ? [second, first] : [second]}>
            Choose an option.
          </Notice>
          <Text>Chosen option: {chosen()}</Text>
        </Section>
        <Section
          title="Retrying a replaced failure"
          actions={[
            {
              label: "Use busy recovery",
              onClick: () => {
                setTrackedRecovery(true);
                setFinished(0);
                setFailure({ retry: () => recover(1) });
              },
            },
          ]}
        >
          <Text>Completed recoveries: {finished()}</Text>
          <Show when={failure()}>
            {(current) => (
              <Notice
                tone="bad"
                actions={
                  current().retry
                    ? [{ label: "Retry recovery", busy: trackedRecovery() ? false : undefined, onClick: () => current().retry() }]
                    : undefined
                }
              >
                The previous attempt failed. Try the current recovery.
              </Notice>
            )}
          </Show>
        </Section>
      </Pane>
    </Workspace>
  );
};
