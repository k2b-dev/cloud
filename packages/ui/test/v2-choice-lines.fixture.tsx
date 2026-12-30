import { createSignal } from "solid-js";
import { Button, Choice, type ChoiceDetailedOption, Dialog, Field, Workspace } from "../src/v2";

export type Scene = {
  /** `chips` and `several` (chips of which several may be chosen) show the words alone. */
  kind: "points" | "boxes" | "cards" | "chips" | "several";
  lang: "de" | "en";
  /**
   * `invoices`: the example of the issue. `plain`: words alone. `short`: short words with short amounts. `amounts`:
   * amounts of five digits, one of them on an option with a mark. `amounts3`: three of them.
   */
  options?: "invoices" | "plain" | "short" | "amounts" | "amounts3";
  /** The chosen ones at the start. */
  value?: string[];
  /** The ones that cannot be chosen at the start. */
  locked?: string[];
  /** The page holds no value: the choice keeps its own. */
  own?: boolean;
  /** The page hears of a change and takes the value only with `answer`, as one that saves first. */
  late?: boolean;
  /** `lock` changes the options in place, as a store does, and not with new objects. */
  kept?: boolean;
  required?: boolean;
  dialog?: "usual" | "wide";
  error?: string;
  /** The whole choice is disabled, by itself or by the form around it. */
  disabled?: "choice" | "form";
};

type Item = ChoiceDetailedOption;
declare global {
  interface Window {
    __choice: {
      calls: (string | string[])[];
      setOptions: (change: (options: Item[]) => Item[]) => void;
      lock: (values: string[]) => void;
      setValue: (value: string[]) => void;
      /** The page answers every change it has heard of, in their order, or refuses them all and stays at its value. */
      answer: (refuses?: boolean) => void;
    };
  }
}

const words = {
  de: {
    title: "In eine andere Rechnung verschieben",
    question: "Rechnung",
    move: "Verschieben",
    cancel: "Abbrechen",
    hint: "Der Artikel verschwindet aus dieser Rechnung.",
    reason: "Außerhalb der Anwendung erstellt. Ihr kann nichts hinzugefügt werden, auch nicht von einer Verwalterin.",
    invoices: [
      ["a", "Rechnung 2026-118", "64,90 € → 84,90 €", "2 → 3 Artikel", "Lindenweg 14, 12345 Musterstadt"],
      [
        "b",
        "Rechnung 2026-121 für die Sammelbestellung der Fahrradwerkstatt mit Ersatzteilen",
        "1.234,50 € → 1.254,50 €",
        "12 → 13 Artikel",
        { icon: "map-pin", strong: "Andere Adresse:", text: "Am Hafen 3, 54321 Beispielstadt" },
      ],
      ["c", "Rechnung 7", "12 € → 32 €", "1 → 2 Artikel", { icon: "building-store", strong: "Abholung" }],
      ["d", "Rechnung 2026-130", "−44,00 €", "1 Artikel", "Lindenweg 14, 12345 Musterstadt"],
    ],
  },
  en: {
    title: "Move to another invoice",
    question: "Invoice",
    move: "Move",
    cancel: "Cancel",
    hint: "The article leaves this invoice.",
    reason: "Created outside the application. Nothing can be added to it, not even by an administrator.",
    invoices: [
      ["a", "Invoice 2026-118", "€64.90 → €84.90", "2 → 3 articles", "14 Linden Road, 12345 Sampletown"],
      [
        "b",
        "Invoice 2026-121 for the collective order of the bicycle workshop with spare parts",
        "€1,234.50 → €1,254.50",
        "12 → 13 articles",
        { icon: "map-pin", strong: "Different address:", text: "3 Harbour Street, 54321 Exampleton" },
      ],
      ["c", "Invoice 7", "€12 → €32", "1 → 2 articles", { icon: "building-store", strong: "Pickup" }],
      ["d", "Invoice 2026-130", "−€44.00", "1 article", "14 Linden Road, 12345 Sampletown"],
    ],
  },
} as const;

const optionsOf = (scene: Scene): Item[] => {
  const t = words[scene.lang];
  const locked = scene.locked ?? ["d"];
  const reason = (value: string) => (locked.includes(value) ? { unavailable: t.reason } : {});
  if (scene.options === "plain") return ["a", "b", "c", "d"].map((value) => ({ value, label: `Option ${value}`, ...reason(value) }));
  if (scene.options === "short")
    return [
      { value: "a", label: "Small", end: { text: "12 €" } },
      { value: "b", label: "Large", end: { text: "−1.234,50 €" }, person: { name: "Lea Brandt" }, mark: { icon: "box" } },
      { value: "c", label: "None", ...reason("c") },
      { value: "d", label: "Other", meta: "On request", mark: { icon: "phone" }, ...reason("d") },
    ];
  if (scene.options === "amounts" || scene.options === "amounts3")
    return ["a", "b", "c", "d"].slice(0, scene.options === "amounts3" ? 3 : 4).map((value, index) => ({
      value,
      label: `${t.question} ${118 + index}`,
      end: { text: scene.lang === "de" ? "10.064,90 € → 10.084,90 €" : "€10,064.90 → €10,084.90", meta: t.invoices[0][3] },
      ...(value === "b" ? { mark: { icon: "file-invoice" } } : {}),
      ...reason(value),
    }));
  return t.invoices.map(([value, label, text, meta, line]) => ({ value, label, end: { text, meta }, meta: line, ...reason(value) }));
};

/** Options with an end, a quiet line and a locked one, as points, boxes and cards (src/v2/choice-lines.browser.test.ts). */
export const Fixture = (props: { scene: Scene }) => {
  const { scene } = props;
  const t = words[scene.lang];
  const [kept, setKept] = createSignal(scene.locked ?? []);
  const inPlace = (option: Item): Item => ({
    ...option,
    get unavailable() {
      return kept().includes(option.value) ? t.reason : undefined;
    },
  });
  const [options, setOptions] = createSignal(scene.kept ? optionsOf(scene).map(inPlace) : optionsOf(scene));
  const [value, setValue] = createSignal<string[]>(scene.value ?? ["a"]);
  const calls: (string | string[])[] = [];
  const waiting: string[][] = [];
  if (typeof window !== "undefined")
    window.__choice = {
      calls,
      setOptions,
      lock: (values) => {
        if (scene.kept) setKept(values);
        else
          setOptions((all) =>
            all.map((option): Item => ({ ...option, unavailable: values.includes(option.value) ? t.reason : undefined })),
          );
      },
      setValue,
      answer: (refuses) => {
        for (const next of waiting.splice(0)) setValue(refuses ? [...value()] : next);
      },
    };
  const change = (next: string | string[]) => {
    calls.push(next);
    const values = typeof next === "string" ? [next] : next;
    if (scene.late) waiting.push(values);
    else setValue(values);
  };
  const bare = () => options().map(({ value, label }) => ({ value, label }));
  const choice = () => (
    <Field label={t.question} hint={t.hint} required={scene.required} error={scene.error}>
      {scene.kind === "chips" ? (
        <Choice name="invoice" inline options={bare()} value={value()[0]} onChange={change} />
      ) : scene.kind === "several" ? (
        <Choice name="invoice" inline multiple options={bare()} value={value()} onChange={change} />
      ) : scene.kind === "boxes" ? (
        <Choice
          name="invoice"
          multiple
          disabled={scene.disabled === "choice"}
          options={options()}
          value={value()}
          onChange={scene.own ? undefined : change}
        />
      ) : (
        <Choice
          name="invoice"
          cards={scene.kind === "cards"}
          disabled={scene.disabled === "choice"}
          options={options()}
          value={value()[0]}
          onChange={scene.own ? undefined : change}
        />
      )}
    </Field>
  );
  if (scene.dialog)
    return (
      <Workspace>
        <Dialog
          title={t.title}
          open
          wide={scene.dialog === "wide"}
          onOpenChange={() => undefined}
          foot={
            <>
              <Button>{t.cancel}</Button>
              <Button variant="primary">{t.move}</Button>
            </>
          }
        >
          {choice()}
        </Dialog>
      </Workspace>
    );
  return (
    <form onSubmit={(event) => event.preventDefault()}>
      <button type="button">before</button>
      <fieldset disabled={scene.disabled === "form"} style={{ border: "0", margin: "0", padding: "0", "min-width": "0" }}>
        {choice()}
      </fieldset>
      <button type="submit">after</button>
      <button type="reset">reset</button>
    </form>
  );
};
