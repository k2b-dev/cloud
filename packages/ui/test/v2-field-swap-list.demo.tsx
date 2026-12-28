import { Bar, Button, Field, Input, List, Pane, Row, Section, Text, Workspace } from "../src/v2";

// Field.Swap whose shown version is a list with a bar below it, under a field of the same form.
export function Demo() {
  return (
    <Workspace>
      <Pane label="Shift">
        <Section title="Shift">
          <Field label="Name">
            <Input />
          </Field>
          <Field.Swap
            shown="plan"
            versions={{
              plan: (
                <>
                  <List label="Shifts">
                    <Row lines={["Breakfast", "8:00 to 11:00"]} action={{ label: "Take", onClick: () => {} }} />
                  </List>
                  <Bar start={<Text type="meta">One shift</Text>} end={<Button>Load more</Button>} />
                </>
              ),
              own: (
                <Field label="Time">
                  <Input />
                </Field>
              ),
            }}
          />
        </Section>
      </Pane>
    </Workspace>
  );
}
