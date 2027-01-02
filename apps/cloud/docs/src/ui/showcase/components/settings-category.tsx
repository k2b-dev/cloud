import { Check, Input, Select, Setting, SettingsCategory } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(SettingsCategory, {
  lead: "One topic of a settings page: its title and sentence, and one card with its settings.",
  start: {
    title: "Sessions",
    summary: "How long people stay signed in on their devices.",
    warning: "",
    changed: false,
    error: false,
    folded: true,
    foldedError: false,
  },
  options: [
    "title",
    "summary",
    "warning",
    { name: "changed", label: "Unsaved changes" },
    { name: "error", label: "Error in a setting" },
    { name: "folded", label: "Rarely needed settings" },
    { name: "foldedError", label: "Error in the fold" },
  ],
  variants: {
    Standard: {},
    "With a warning": { warning: "3 people are signed in on shared computers for longer than a day." },
    Changed: { changed: true },
    Error: { error: true },
    "Error in the fold": { foldedError: true },
    "Without a fold": { folded: false },
  },
  place: "pane",
  height: 420,
  example: (p) => {
    const [length, setLength] = createSignal("8 hours");
    const [idle, setIdle] = createSignal("15");
    const [alerts, setAlerts] = createSignal(true);
    const [devices, setDevices] = createSignal("5");
    return (
      <SettingsCategory
        title={p.title}
        summary={p.summary}
        warning={p.warning}
        rare={
          p.folded && (
            <Setting
              label="Devices per person"
              hint="The oldest sign-in ends when a new one goes over it."
              default="5"
              was={p.changed ? "10" : undefined}
              error={p.foldedError ? "Your organisation allows 20 devices at most." : undefined}
            >
              <Input type="number" value={devices()} onInput={setDevices} />
            </Setting>
          )
        }
      >
        <Setting label="Session length" hint="After that, people sign in again." default="8 hours" was={p.changed ? "7 days" : undefined}>
          <Select options={["8 hours", "24 hours", "7 days"]} value={length()} onChange={setLength} />
        </Setting>
        <Setting
          label="Shared computers"
          hint="Sign out when nobody uses the computer."
          default="15 min"
          error={p.error ? "Enter 1 to 240 minutes." : undefined}
        >
          <Input type="number" value={idle()} onInput={setIdle} end="min" />
        </Setting>
        <Setting label="Sign-in alerts" hint="Email people after a sign-in from a new device." compact>
          <Check label="Sign-in alerts" labelHidden switch checked={alerts()} onChange={setAlerts} />
        </Setting>
      </SettingsCategory>
    );
  },
});
