import { createSignal } from "solid-js";
import { DateInput, Field, type FieldSuggestion, Input, Pane, Section, Select, SuggestionGroup, Workspace } from "../src/v2";

// A receipt AI is reading: three certain values for empty fields, one unsure, one beside the person's own note, one
// still being read, one taken over before, and a field without a suggestion. Taking a value over sets it and marks it.
const read: Record<string, { value: string; set: string; low?: string }> = {
  amount: { value: "128,40", set: "128,40" },
  date: { value: "26.11.2026", set: "2026-11-26" },
  supplier: { value: "Bürobedarf Nord", set: "Bürobedarf Nord" },
  number: { value: "2026-4471", set: "2026-4471", low: "Die vorletzte Ziffer ist schwer zu lesen: 7 oder 1." },
  note: { value: "Büromaterial", set: "Büromaterial" },
  method: { value: "Überweisung", set: "Überweisung" },
};

export function Demo() {
  const [values, setValues] = createSignal<Record<string, string>>({ note: "Für das Lager", method: "Überweisung" });
  const [taken, setTaken] = createSignal<ReadonlySet<string>>(new Set(["method"]));
  const take = (ids: readonly string[]) => {
    setValues((now) => ({ ...now, ...Object.fromEntries(ids.map((id) => [id, read[id]!.set])) }));
    setTaken((now) => new Set([...now, ...ids]));
  };
  const offer = (id: string): FieldSuggestion => {
    const found = read[id]!;
    return found.low
      ? { id, state: "ready", value: found.value, confidence: "low", reason: found.low, accepted: taken().has(id) }
      : { id, state: "ready", value: found.value, confidence: "high", accepted: taken().has(id) };
  };
  const value = (id: string) => values()[id] ?? "";
  const set = (id: string) => (next: string) => setValues((now) => ({ ...now, [id]: next }));
  return (
    <Workspace>
      <Pane label="Beleg">
        <SuggestionGroup title="KI hat 6 Felder gelesen" source="KI" onAcceptAll={take}>
          <Section title="Beleg">
            <Field label="Betrag" optional="EUR" suggestion={offer("amount")} onSuggestionAccept={(id) => take([id])}>
              <Input value={value("amount")} onInput={set("amount")} placeholder="0,00" />
            </Field>
            <Field label="Rechnungsdatum" suggestion={offer("date")} onSuggestionAccept={(id) => take([id])}>
              <DateInput value={value("date")} onInput={set("date")} placeholder="TT.MM.JJJJ" />
            </Field>
            <Field label="Lieferant" suggestion={offer("supplier")} onSuggestionAccept={(id) => take([id])}>
              <Select
                options={["Bürobedarf Nord", "Druckerei Süd"]}
                value={value("supplier") || undefined}
                onChange={set("supplier")}
                placeholder="Lieferant wählen"
              />
            </Field>
            <Field label="Belegnummer" suggestion={offer("number")} onSuggestionAccept={(id) => take([id])}>
              <Input value={value("number")} onInput={set("number")} />
            </Field>
            <Field label="Notiz" suggestion={offer("note")} onSuggestionAccept={(id) => take([id])}>
              <Input value={value("note")} onInput={set("note")} />
            </Field>
            <Field label="Fällig am" suggestion={{ id: "due", state: "loading" }}>
              <DateInput value={value("due")} onInput={set("due")} placeholder="TT.MM.JJJJ" />
            </Field>
            <Field label="Zahlungsart" suggestion={offer("method")} onSuggestionAccept={(id) => take([id])}>
              <Input value={value("method")} onInput={set("method")} />
            </Field>
            <Field label="Verwendungszweck" optional="optional">
              <Input value={value("purpose")} onInput={set("purpose")} />
            </Field>
          </Section>
        </SuggestionGroup>
      </Pane>
    </Workspace>
  );
}
