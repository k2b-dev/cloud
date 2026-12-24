import { Bar, Button, Empty, HeadSearch, Illustration, List, Menu, Pane, Row, Text } from "@k2b/ui/v2";
import { createSignal } from "solid-js";
import { showcase } from "../showcase";

const people = [
  { name: "Clara Roth", team: "Marketing" },
  { name: "Felix Thal", team: "Design" },
  { name: "Jonas Kern", team: "Engineering" },
  { name: "Lea Brandt", team: "Engineering" },
  { name: "Mira Solberg", team: "Design" },
];

export default showcase(HeadSearch, {
  lead: "Finds something on the page from its head, and takes no room until someone needs it.",
  start: { value: "", filter: false, action: true },
  options: [
    { name: "value", label: "Words" },
    { name: "filter", label: "Filter at its end" },
    { name: "action", label: "Action beside it" },
  ],
  variants: {
    Closed: {},
    "With words": { value: "th" },
    "With a filter": { filter: true },
    "No match": { value: "Berlin" },
  },
  place: "pane",
  height: 340,
  example: (p) => {
    const [words, setWords] = createSignal(p.value);
    const [design, setDesign] = createSignal(false);
    const found = () =>
      people.filter((person) => person.name.toLowerCase().includes(words().toLowerCase()) && (!design() || person.team === "Design"));
    return (
      <Pane
        label="People"
        head={
          <Bar
            start={<Text type="lead">People</Text>}
            end={
              <>
                <HeadSearch
                  label="Search people"
                  value={words()}
                  onInput={setWords}
                  end={
                    p.filter ? (
                      <Menu
                        icon="filter"
                        label="Filter"
                        items={[{ label: "Only Design", checked: design(), onClick: () => setDesign(!design()) }]}
                      />
                    ) : undefined
                  }
                />
                {p.action && <Button icon="user-plus">Invite</Button>}
              </>
            }
          />
        }
      >
        {found().length ? (
          <List label="People">
            {found().map((person) => (
              <Row avatar={{ name: person.name }} lines={[person.name, person.team]} href={`#${person.name}`} />
            ))}
          </List>
        ) : (
          <Empty illustration={<Illustration name="search" />} text="Nobody by that name." />
        )}
      </Pane>
    );
  },
});
