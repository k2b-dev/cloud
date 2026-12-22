import { Disclosure, Facts, Field, Input, Text } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

export default showcase(Disclosure, {
  lead: "Hides an answer or a few details until someone opens them.",
  start: { title: "Can I change my order?", content: "text", opened: true, inline: false },
  options: [
    "title",
    { name: "content", values: { text: "Text", facts: "Facts", field: "Field", questions: "Several" } },
    { name: "opened", label: "Open" },
    "inline",
  ],
  variants: {
    Open: {},
    Closed: { opened: false },
    "In a form": { title: "More fields", content: "field", inline: true },
    "Several questions": { content: "questions" },
  },
  place: "field",
  height: 300,
  example: (p) => {
    const [open, setOpen] = createSignal(p.opened);
    return (
      <>
        <Disclosure title={p.title} inline={p.inline} open={open()} onOpenChange={setOpen}>
          {p.content === "facts" ? (
            <Facts
              items={[
                { label: "Version", value: "4.12.0" },
                { label: "Last start", value: "06:00" },
              ]}
            />
          ) : p.content === "field" ? (
            <Field label="Purchase order number">
              <Input placeholder="Optional" />
            </Field>
          ) : (
            <Text>You can change it until we pack it. Open the order and choose Edit.</Text>
          )}
        </Disclosure>
        {p.content === "questions" && (
          <>
            <Disclosure title="When does it arrive?">
              <Text>Two working days after we hand it over.</Text>
            </Disclosure>
            <Disclosure title="How do I return something?">
              <Text>Print the label from the order and send the parcel within 30 days.</Text>
            </Disclosure>
          </>
        )}
      </>
    );
  },
});
