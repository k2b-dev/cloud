import { createSignal } from "solid-js";
import { Button, Empty, Field, Input, List, Notice, Pane, Row, Section, StatusRow, Workspace } from "../src/v2";
import { ActionButton } from "../src/v2/button";
import type { Action } from "../src/v2/types";

/**
 * One action at every place that draws an `Action`. The head's buttons turn all of them red, busy and disabled, so the
 * test compares each place with itself.
 */
export const Demo = () => {
  const [danger, setDanger] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [disabled, setDisabled] = createSignal(false);
  const remove = (label: string, icon?: string): Action => ({
    label,
    icon,
    onClick: () => {},
    danger: danger(),
    busy: busy(),
    disabled: disabled(),
  });
  return (
    <Workspace>
      <Pane
        label="Keys"
        status={
          <StatusRow
            lead=""
            selection={{
              count: "3 selected",
              actions: [
                { label: "Archive the keys", icon: "archive", onClick: () => {} },
                { label: "Move the keys", icon: "folder-symlink", onClick: () => {} },
                { label: "Export the keys", icon: "download", onClick: () => {} },
                { label: "Name the keys anew", icon: "pencil", onClick: () => {} },
                { label: "Share the keys", icon: "share", onClick: () => {} },
                { label: "Print the keys", icon: "printer", onClick: () => {} },
                remove("Delete selected", "trash"),
              ],
              clear: { label: "Clear", onClick: () => {} },
            }}
          />
        }
      >
        <Section title="Stored key" actions={[{ label: "Replace", icon: "replace", onClick: () => {} }, remove("Remove key", "trash")]}>
          <Notice tone="warn" title="Not verified" actions={[remove("Revoke access", "trash")]}>
            The client registered itself.
          </Notice>
          <Notice tone="warn" deeds={[remove("Discard my copy"), { label: "Keep it", onClick: () => {} }]}>
            Someone else saved this page.
          </Notice>
          <Field label="Header" action={remove("Remove header", "x")}>
            <Input value="X-Key" onInput={() => {}} />
          </Field>
          <List label="Keys">
            <Row lines={["Key 7"]} action={remove("Delete key", "trash")} />
          </List>
          <ActionButton iconOnly variant="ghost" action={remove("Delete by symbol", "trash")} />
          <Empty icon="key" text="No other key." action={remove("Delete the list", "trash")} />
        </Section>
        <Section title="States">
          <Button onClick={() => setDanger((on) => !on)}>Toggle red</Button>
          <Button onClick={() => setBusy((on) => !on)}>Toggle busy</Button>
          <Button onClick={() => setDisabled((on) => !on)}>Toggle disabled</Button>
        </Section>
      </Pane>
    </Workspace>
  );
};
