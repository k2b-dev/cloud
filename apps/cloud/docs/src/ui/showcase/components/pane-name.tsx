import { Bar, Button, Facts, Pane, PaneName, Row, Section, Workspace } from "@k2b/ui/v2";
import { showcase } from "../showcase";

const comments = [
  { name: "Lea Brandt", text: "The new lamps arrive on Thursday.", time: "2 Dec" },
  { name: "Jonas Roth", text: "I ordered two more for the stairs.", time: "3 Dec" },
  { name: "Clara Brandt", text: "The ladder is in room 14.", time: "3 Dec" },
  { name: "Henrik Vogel", text: "Please switch off the power first.", time: "4 Dec" },
  { name: "Lea Brandt", text: "Friday morning is free for this.", time: "4 Dec" },
  { name: "Lena Weber", text: "I let the front desk know.", time: "5 Dec" },
];

export default showcase(PaneName, {
  lead: "Keeps the name of the open item in sight once its title has scrolled away.",
  start: { name: "Replace the lobby lights", children: "4 of 12" },
  options: ["name", { name: "children", label: "Before scrolling" }],
  variants: {
    Position: {},
    "Empty at first": { children: "" },
    "Long name": {
      name: "Replace the lobby lights, the lights on the stairs and the emergency signs before the inspection in January",
    },
  },
  place: "screen",
  height: 340,
  example: (p) => {
    let last: HTMLDivElement | undefined;
    return (
      <Workspace>
        <Pane
          label={p.name}
          head={
            <Bar
              start={<PaneName name={p.name}>{p.children}</PaneName>}
              end={
                <Button icon="arrow-down" onClick={() => last?.scrollIntoView({ block: "end" })}>
                  Latest comment
                </Button>
              }
            />
          }
        >
          <Section title={p.name}>
            <Facts
              items={[
                { label: "Assigned to", value: "Jonas Roth" },
                { label: "Due", value: "18 Dec 2026" },
              ]}
            />
          </Section>
          <Section title="Comments" count={comments.length}>
            {comments.map((comment) => (
              <Row avatar={{ name: comment.name }} lines={[comment.name, comment.text]} time={comment.time} />
            ))}
            <div ref={last} />
          </Section>
        </Pane>
      </Workspace>
    );
  },
});
