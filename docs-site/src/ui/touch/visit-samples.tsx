import { Button, Facts, Notice, Section, SectionBody, SegmentedControl } from "@k2b/ui/v2";
import { createSignal, Match, Show, Switch } from "solid-js";
import { receiptAttempt } from "./attempt";
import { Guest } from "./guest";
import { Summary } from "./handover";
import { sample } from "./reception";
import { Screen, scene } from "./screen";

function Retry() {
  const [attempt, start] = createSignal(receiptAttempt("missing"));
  const begin = (lost: boolean) => {
    const next = receiptAttempt(lost ? "missing" : "unknown");
    next.send();
    start(next);
  };
  begin(true);
  const status = () => attempt().status();
  return (
    <Screen title="Retry" icon="refresh">
      <Section title="Receipt H 2841">
        <Facts
          items={[
            {
              label: "Submissions",
              get value() {
                return String(attempt().attempts());
              },
            },
          ]}
        />
        <Switch>
          <Match when={status() === "unknown"}>
            <Notice tone="warn" primary={{ label: "Check status", onClick: () => attempt().check() }}>
              The reply was lost. Check the original submission first.
            </Notice>
          </Match>
          <Match when={status() === "rejected"}>
            <Notice tone="bad" primary={{ label: "Try again", onClick: () => attempt().send() }}>
              The server confirmed that nothing was saved.
            </Notice>
          </Match>
          <Match when={status() === "saved"}>
            <Notice tone="note">The receipt was saved.</Notice>
          </Match>
        </Switch>
      </Section>
      <Section title="Simulate another lost reply">
        <SectionBody>
          <Button onClick={() => begin(false)}>Already saved</Button>
          <Button onClick={() => begin(true)}>Not saved</Button>
        </SectionBody>
      </Section>
    </Screen>
  );
}

function Permission() {
  const [state, access] = createSignal("Active");
  return (
    <Screen title="Session" icon="device-tablet">
      <Section title="Device state">
        <SectionBody>
          <SegmentedControl
            label="Session simulation"
            value={state()}
            onChange={access}
            options={["Active", "Offline", "Locked"].map((label) => ({ label, value: label }))}
          />
        </SectionBody>
        <Notice tone="note">
          Simulation only. A real app checks its session and permissions on the server for every protected action.
        </Notice>
      </Section>
      <Switch>
        <Match when={state() === "Offline"}>
          <Notice tone="warn">Reconnect before checking this device.</Notice>
        </Match>
        <Match when={state() === "Locked"}>
          <Notice tone="warn" primary={{ label: "Simulate sign-in", onClick: () => access("Active") }}>
            The visit has ended. The team must sign in again.
          </Notice>
        </Match>
        <Match when={state() === "Active"}>
          <Notice tone="neutral" primary={{ label: "End session", onClick: () => access("Locked") }}>
            Team access is active for this device.
          </Notice>
        </Match>
      </Switch>
    </Screen>
  );
}

function Receipt() {
  const visit = sample();
  const [started, begin] = createSignal(false);
  return (
    <Show
      when={started()}
      fallback={
        <Screen title="Summary" icon="list-check" primary={{ label: "Continue", icon: "arrow-right", onClick: () => begin(true) }}>
          <Section title="Check the handover">
            <Summary items={visit.items} />
          </Section>
        </Screen>
      }
    >
      <Guest visit={{ ...visit, start: "signature" }} resume={() => begin(false)} />
    </Show>
  );
}

export default function VisitSamples() {
  return (
    <Switch>
      <Match when={scene() === "session"}>
        <Permission />
      </Match>
      <Match when={scene() === "summary"}>
        <Receipt />
      </Match>
      <Match when={scene() === "retry"}>
        <Retry />
      </Match>
    </Switch>
  );
}
