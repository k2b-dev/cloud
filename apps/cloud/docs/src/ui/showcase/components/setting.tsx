import { Check, Section, Select, Setting } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Setting, {
  lead: "One line of a settings page: the name on the left, its control on the right.",
  start: { label: "Session length", length: "7 days", hint: true, was: "", default: "", action: false, compact: false, error: false },
  options: ["label", "hint", "was", "default", "action", "compact", "error"],
  variants: {
    Standard: {},
    Changed: { length: "24 hours", was: "7 days" },
    "With its default": { default: "7 days" },
    "With action": { length: "24 hours", action: true },
    "Compact control": { compact: true },
    "Without hint": { hint: false },
    Error: { length: "30 days", error: true },
  },
  place: "pane",
  height: 250,
  example: (p) => {
    const [length, setLength] = createSignal(p.length);
    const [alerts, setAlerts] = createSignal(true);
    return (
      <Section title="Sign-in">
        <Setting
          label={p.label}
          hint={p.hint ? "After that, people sign in again." : undefined}
          error={p.error ? "Your organisation allows 7 days at most." : undefined}
          was={p.was}
          default={p.default}
          action={p.action ? { label: "Reset to default", onClick: () => setLength("7 days") } : undefined}
          compact={p.compact}
        >
          <Select options={["8 hours", "24 hours", "7 days", "30 days"]} value={length()} onChange={setLength} />
        </Setting>
        <Setting label="Sign-in alerts" hint="Email people after a sign-in from a new device." compact>
          <Check label="Sign-in alerts" labelHidden switch checked={alerts()} onChange={setAlerts} />
        </Setting>
      </Section>
    );
  },
});
