import { createResource, createSignal, Suspense } from "solid-js";
import { render } from "solid-js/web";
import { Combobox, Field, Pane, Text, Workspace } from "../src/v2";
import type { LookupItem } from "../src/v2/list-query";

// A brand typed with suggestions (Combobox): the app filters the usual spellings of a marketplace after a short wait;
// any text is a value. A supplier beside it takes only a suggestion (`allowCustom={false}`). `__k2ComboChanges` holds every
// `onChange` as "text|item value"; `__k2Loads` every search the app was asked for; `__k2LoadFails` makes the next
// loads fail and `__k2LoadMs` sets how long a load takes; with `__k2Hold` a load answers only when the test calls `__k2Answer`; `__k2Aborted` holds every search whose signal aborted.
// `__k2SetSupplier` sets the supplier as the app would, such as after it loaded a record; with `__k2UpperSupplier` the app
// answers each change of the supplier with its text in capitals, as an app that normalises what it is given. A carrier
// ("Spediteur", `allowCustom={false}`) stands under Suspense until its record loads; the app answers each change at once
// with the text (in capitals with `__k2UpperCarrier`) and, with `__k2LateUpper`, 40 ms later again in capitals, as a
// server check would; `__k2SetCarrier` sets it as the app would.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2ComboChanges?: string[];
    __k2Loads?: string[];
    __k2LoadFails?: boolean;
    __k2LoadMs?: number;
    __k2Hold?: boolean;
    __k2Answer?: () => void;
    __k2Aborted?: string[];
    __k2SetSupplier?: (text: string) => void;
    __k2UpperSupplier?: boolean;
    __k2UpperCarrier?: boolean;
    __k2LateUpper?: boolean;
    __k2SetCarrier?: (text: string) => void;
  }
}

const brands: LookupItem[] = [
  { value: "holzwerk-brandt", label: "Holzwerk Brandt", meta: "Möbel" },
  { value: "holzland", label: "Holzland", meta: "Baumarkt" },
  { value: "hollandia", label: "Hollandia" },
  { value: "kraus", label: "Kraus & Söhne" },
  { value: "ikea", label: "IKEA", unavailable: "gesperrt" },
];
const suppliers: LookupItem[] = [
  { value: "spedition-kraus", label: "Spedition Kraus" },
  { value: "spedition-haas", label: "Spedition Haas" },
];
window.__k2ComboChanges = [];
window.__k2Loads = [];
window.__k2Aborted = [];
const load =
  (list: LookupItem[]) =>
  (query: string, { signal, limit }: { signal: AbortSignal; limit: number }) =>
    new Promise<{ items: LookupItem[] }>((done, fail) => {
      window.__k2Loads!.push(query);
      const answer = () => {
        if (window.__k2LoadFails) return fail(new Error("offline"));
        const words = query.toLowerCase();
        done({ items: list.filter((item) => item.label.toLowerCase().includes(words)).slice(0, limit) });
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (window.__k2Hold) window.__k2Answer = answer;
      else timer = setTimeout(answer, window.__k2LoadMs ?? 20);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        window.__k2Aborted!.push(query);
      });
    });

const [brand, setBrand] = createSignal("");
const [supplier, setSupplier] = createSignal("Spedition Kraus");
window.__k2SetSupplier = setSupplier;
const [carrier, setCarrier] = createSignal<string>();
window.__k2SetCarrier = setCarrier;
const [record] = createResource(() => new Promise<string>((done) => setTimeout(() => done("Spedition Kraus"), 30)));

const root = document.getElementById("root");
if (!root) throw new Error("combobox: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Artikel anlegen">
        <Field name="brand" label="Marke" hint="Wie sie auf dem Etikett steht">
          <Combobox
            value={brand()}
            onChange={(text, item) => {
              window.__k2ComboChanges!.push(`${text}|${item?.value ?? ""}`);
              setBrand(text);
            }}
            load={load(brands)}
            placeholder="Marke"
          />
        </Field>
        <Field name="supplier" label="Lieferant">
          <Combobox
            value={supplier()}
            variant="plain"
            allowCustom={false}
            onChange={(text, item) => {
              window.__k2ComboChanges!.push(`${text}|${item?.value ?? ""}`);
              setSupplier(window.__k2UpperSupplier ? text.toUpperCase() : text);
            }}
            load={load(suppliers)}
          />
        </Field>
        <Suspense fallback={<Text>Lädt den Spediteur</Text>}>
          <Field name="carrier" label="Spediteur">
            <Combobox
              value={carrier() ?? record() ?? ""}
              allowCustom={false}
              onChange={(text, item) => {
                window.__k2ComboChanges!.push(`${text}|${item?.value ?? ""}`);
                setCarrier(window.__k2UpperCarrier ? text.toUpperCase() : text);
                setTimeout(() => {
                  if (window.__k2LateUpper) setCarrier(text.toUpperCase());
                }, 40);
              }}
              load={load(suppliers)}
            />
          </Field>
        </Suspense>
        <Text>Die Marke steht im Etikett und in der Suche.</Text>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
