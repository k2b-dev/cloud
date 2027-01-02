import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import {
  Check,
  createDraft,
  createSettings,
  DateInput,
  describeChanges,
  Input,
  Nav,
  Pane,
  Select,
  Setting,
  SettingsCategory,
  SettingsDialog,
  UnsavedBar,
  Workspace,
} from "../src/v2";

/** What the test tells the page: the error of a setting, also of a folded one, and `hold` while a save has no answer. */
export type Told = { name?: string; hours?: string; fresh?: string; devices?: string; hold?: boolean; error?: string; was?: string };
declare global {
  interface WindowEventMap {
    tell: CustomEvent<Told>;
  }
}

const longAddress = `https://cloud.example.org/${"sign-in/".repeat(21)}start/`;
const text = {
  en: { hint: "Shown on every page.", refused: "The server allows 20 devices at most.", nameless: "Enter a name." },
  de: { hint: "Steht auf jeder Seite.", refused: "Der Server erlaubt höchstens 20 Geräte.", nameless: "Gib einen Namen ein." },
};

/** A page of settings with every place in use: `scene` is "<locale>", then ":failed", ":side" or ":dialog"; "<locale>:kinds" is a row of every kind. */
export const SettingsRows = (props: { scene: string }) => {
  const [locale = "en", state] = props.scene.split(":");
  return (
    <LocaleProvider locale={locale}>
      <Show when={state === "kinds"} fallback={<Rows locale={locale === "de" ? "de" : "en"} state={state} />}>
        <Kinds />
      </Show>
    </LocaleProvider>
  );
};

const useTold = (start: Told) => {
  const [told, setTold] = createSignal<Told>(start);
  onMount(() => {
    const listen = (event: CustomEvent<Told>) => setTold((now) => ({ ...now, ...event.detail }));
    window.addEventListener("tell", listen);
    onCleanup(() => window.removeEventListener("tell", listen));
  });
  return [told, setTold] as const;
};

const optional = ["hint", "error", "was", "default", "action"] as const;
const names = [
  "Alerts",
  "Alerts for everybody who takes part, also for guests who come only once, and for people of another workspace ".repeat(3),
];

/** A row for every mix of the places it can keep, with a name of one line and of two, a switch and a field. */
const Kinds = () => {
  const [told] = useTold({});
  const row = (mix: number, label: string, control: "compact" | "switch" | "field") => {
    const has = (place: (typeof optional)[number]) => (mix & (1 << optional.indexOf(place))) > 0;
    return (
      <div data-kind={`${control}, ${label.length > 9 ? "two lines" : "one line"}: ${optional.filter(has).join(" ") || "only the name"}`}>
        <Setting
          label={label}
          hint={has("hint") ? "Shown on every page." : undefined}
          compact={control === "compact"}
          {...(has("error")
            ? {
                get error() {
                  return told().error;
                },
              }
            : {})}
          {...(has("was")
            ? {
                get was() {
                  return told().was;
                },
              }
            : {})}
          {...(has("default") ? { default: "Off" } : {})}
          {...(has("action")
            ? {
                get action() {
                  return told().was ? { label: "Reset", onClick: () => {} } : undefined;
                },
              }
            : {})}
        >
          {control === "field" ? <Input value="On" /> : <Check label="Alerts" labelHidden switch checked />}
        </Setting>
      </div>
    );
  };
  return (
    <Workspace sidebar={<Nav title="Administration" icon="adjustments" groups={[]} />}>
      <Pane label="Kinds">
        <SettingsCategory title="Kinds">
          {(["compact", "switch", "field"] as const).map((control) =>
            names.map((name) => Array.from({ length: 2 ** optional.length }, (_, mix) => row(mix, name, control))),
          )}
        </SettingsCategory>
      </Pane>
    </Workspace>
  );
};

const Rows = ({ locale, state }: { locale: "en" | "de"; state?: string }) => {
  const t = text[locale];
  const stored = {
    name: "North",
    fresh: "",
    hours: "12",
    address: longAddress,
    about: "",
    motto: "",
    alerts: true,
    secret: "",
    devices: "5",
    day: "",
  };
  const draft = createDraft(stored);
  const [told, setTold] = useTold(state === "failed" ? { devices: t.refused } : {});
  const was = (key: keyof typeof stored, empty = "–") => (draft.changed(key) ? String(draft.stored()[key] || empty) : undefined);
  const rows = () => (
    <>
      <SettingsCategory
        title="Workspace"
        summary={t.hint}
        rare={
          <>
            <Setting label="Devices" hint={t.hint} default="5" was={was("devices")} error={told().devices}>
              <Input type="number" value={draft.value().devices} onInput={(value) => draft.set("devices", value)} />
            </Setting>
            <Setting label="Token" hint={t.hint} was={was("secret", "none")} default="secret-default">
              <Input type="password" value={draft.value().secret} onInput={(value) => draft.set("secret", value)} />
            </Setting>
          </>
        }
      >
        <Setting label="Name" hint={t.hint} was={was("name")} error={told().name}>
          <Input value={draft.value().name} onInput={(value) => draft.set("name", value)} />
        </Setting>
        <Setting label="Short name" was={was("fresh")} error={told().fresh}>
          <Input value={draft.value().fresh} onInput={(value) => draft.set("fresh", value)} />
        </Setting>
        <Setting
          label="Stay signed in"
          hint={t.hint}
          default="12 h"
          was={was("hours")}
          error={told().hours}
          action={draft.changed("hours") ? { label: "Reset", onClick: () => draft.set("hours", "12") } : undefined}
        >
          <Input type="number" value={draft.value().hours} onInput={(value) => draft.set("hours", value)} end="h" />
        </Setting>
        <Setting label="Address" hint={t.hint} was={was("address")}>
          <Input value={draft.value().address} onInput={(value) => draft.set("address", value)} />
        </Setting>
        <Setting label="Start" hint={t.hint} was={was("day")}>
          <DateInput value={draft.value().day || undefined} onInput={(value) => draft.set("day", value)} />
        </Setting>
        <Setting label="About" hint={t.hint} was={was("about")}>
          <Input multiline value={draft.value().about} onInput={(value) => draft.set("about", value)} />
        </Setting>
        <Setting label="Alerts" hint={t.hint} was={was("alerts")} compact>
          <Check label="Alerts" labelHidden switch checked={draft.value().alerts} onChange={(on) => draft.set("alerts", on)} />
        </Setting>
      </SettingsCategory>
      <SettingsCategory title="Second" warning="Applies to everybody.">
        {/* neither a hint nor an error: its deed comes and goes with the name, the first thing that changes */}
        <Setting
          label="Language"
          was={undefined}
          action={draft.changed("name") ? { label: "Use mine", onClick: () => draft.set("name", "North") } : undefined}
        >
          {/* its choice makes a folded setting wrong */}
          <Select options={["English", "Deutsch"]} value="English" onChange={() => setTold((now) => ({ ...now, devices: t.refused }))} />
        </Setting>
        <Setting label="Motto" was={was("motto")}>
          <Input multiline rows={1} value={draft.value().motto} onInput={(value) => draft.set("motto", value)} />
        </Setting>
      </SettingsCategory>
    </>
  );
  const save = async (value: typeof stored) => {
    await new Promise<void>((resolve) => {
      if (!told().hold) return resolve();
      const answer = (event: CustomEvent<Told>) => {
        if (event.detail.hold !== false) return;
        window.removeEventListener("tell", answer);
        resolve();
      };
      window.addEventListener("tell", answer);
    });
    if (Number(value.devices) <= 20 && value.name) return value;
    setTold({ name: value.name ? undefined : t.nameless, devices: Number(value.devices) > 20 ? t.refused : undefined });
    throw new Error(t.refused);
  };
  const settings = createSettings();
  const [open, setOpen] = createSignal(false);
  if (state === "dialog") {
    settings.add({
      changes: () => describeChanges(draft, { name: "Name", devices: "Devices" }),
      discard: draft.discard,
      save: async () => draft.saved(await save(draft.value())),
    });
    // a window is made in the browser only
    onMount(() => setOpen(true));
    return (
      <Show when={open()}>
        <SettingsDialog
          title="Workspace settings"
          settings={settings}
          tabs={[{ id: "general", label: "General", icon: "adjustments", content: rows }]}
          onClose={() => setOpen(false)}
        />
      </Show>
    );
  }
  return (
    <Workspace
      sidebar={
        <Nav title="Administration" icon="adjustments" groups={[{ items: [{ label: "Sign-in", icon: "login-2", current: true }] }]} />
      }
    >
      <Pane label="Sign-in">
        {state === "side" ? (
          <Pane.Split>
            <Pane label="Status">Status</Pane>
            <Pane side label="Settings" width={{ min: 380, default: 420 }}>
              {rows()}
            </Pane>
          </Pane.Split>
        ) : (
          rows()
        )}
        <UnsavedBar draft={draft} onSave={save} />
      </Pane>
    </Workspace>
  );
};
