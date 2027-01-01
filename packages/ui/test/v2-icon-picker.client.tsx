import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Field, IconInput, IconPicker, Input, Popover, Setting } from "../src/v2";

// The icon picker where it stands: at a field of a page, at a field inside a panel, and in a panel of an application's own.
// What a page stores stays as it was given, also an icon that the font does not have. Only made-up data.

declare global {
  interface Window {
    __k2Picked?: string[];
    __k2Value?: (value: string) => void;
  }
}

const params = new URLSearchParams(location.search);
const german = document.documentElement.lang.startsWith("de");
const word = (en: string, de: string) => (german ? de : en);
window.__k2Picked = [];

const Page = () => {
  const [icon, setIcon] = createSignal<string | null>(params.get("value") ?? "ti ti-book");
  const [recent, setRecent] = createSignal([
    "ti ti-truck",
    "ti ti-alien",
    "ti ti-zodiac-leo",
    "ti ti-gone-icon",
    "ti ti-mail",
    "ti ti-sun",
  ]);
  const [name, setName] = createSignal(word("Field trips", "Ausflüge"));
  window.__k2Value = setIcon;
  return (
    <LocaleProvider locale={document.documentElement.lang}>
      <form onSubmit={(event) => event.preventDefault()}>
        <Show when={params.get("show") !== "own"}>
          <Setting label={word("Name", "Name")}>
            <Input value={name()} onInput={setName} />
          </Setting>
          <Setting label="Symbol" hint={word("Stands in the sidebar", "Steht in der Seitenleiste")} name="symbol">
            <IconInput value={icon()} onChange={setIcon} recent={recent()} />
          </Setting>
          <Popover
            label={word("Look", "Aussehen")}
            title={word("Look", "Aussehen")}
            content={
              <Field label={word("Head", "Kopf")}>
                <IconInput value={icon()} onChange={setIcon} />
              </Field>
            }
          />
          <For each={["truck", "ti ti-gone-icon", "ti:truck"]}>
            {(stored, index) => (
              <Field label={`Stored ${index() + 1}`} name={`stored${index() + 1}`}>
                <IconInput value={stored} />
              </Field>
            )}
          </For>
        </Show>
        <Show when={params.get("show") === "own"}>
          <div data-own style={{ width: params.get("width") ?? "328px", "max-width": "100%" }}>
            <IconPicker
              value={icon()}
              recent={recent()}
              onPick={(value) => {
                window.__k2Picked?.push(value);
                setIcon(value);
                setRecent([value, ...recent().filter((each) => each !== value)]);
              }}
            />
          </div>
        </Show>
      </form>
    </LocaleProvider>
  );
};

render(() => <Page />, document.getElementById("root")!);
