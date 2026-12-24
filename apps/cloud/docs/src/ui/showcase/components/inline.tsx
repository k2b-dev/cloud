import { Button, Chip, Inline, Text } from "@k2b/ui/v2";
import { createSignal, For } from "solid-js";
import { showcase } from "../showcase";

const tags = ["Kitchen", "Oak", "Delivery in January", "Discount agreed", "Second floor"];

export default showcase(Inline, {
  lead: "Puts small things on one line with an even gap.",
  start: { content: "tags", flow: "", wrap: true, loose: false },
  options: [
    { name: "content", values: { tags: "Tags", kinds: "Icons with words", facts: "Facts", heading: "Heading" } },
    { name: "flow", values: { "": "none", facts: "facts", between: "between" } },
    "wrap",
    "loose",
  ],
  variants: {
    "Tags with a button": {},
    "Icons with words": { content: "kinds", loose: true },
    Facts: { content: "facts", flow: "facts", wrap: false },
    "Heading and action": { content: "heading", flow: "between", wrap: false },
  },
  place: "field",
  height: 220,
  example: (p) => {
    const [chosen, setChosen] = createSignal(tags.slice(0, 4));
    const next = () => tags.find((tag) => !chosen().includes(tag));
    const add = () => setChosen([...chosen(), next()!]);
    const remove = (tag: string) => setChosen(chosen().filter((each) => each !== tag));
    return (
      <Inline flow={p.flow || undefined} wrap={p.wrap} loose={p.loose}>
        {p.content === "tags" && (
          <>
            <For each={chosen()}>
              {(tag) => (
                <Chip tag remove={{ name: tag, onClick: () => remove(tag) }}>
                  {tag}
                </Chip>
              )}
            </For>
            <Button icon="plus" disabled={!next()} onClick={add}>
              Add
            </Button>
          </>
        )}
        {p.content === "kinds" && (
          <>
            <Text icon="table">3 tables</Text>
            <Text icon="forms">1 form</Text>
            <Text icon="chart-bar">2 charts</Text>
          </>
        )}
        {p.content === "facts" && (
          <>
            <Text type="meta">12 December</Text>
            <Text type="meta">Falk & Sons</Text>
            <Text type="meta">4 items</Text>
            <Text type="meta">1,240.00 €</Text>
          </>
        )}
        {p.content === "heading" && (
          <>
            <Text type="lead">Delivery address</Text>
            <Button variant="ghost" icon="pencil">
              Edit
            </Button>
          </>
        )}
      </Inline>
    );
  },
});
