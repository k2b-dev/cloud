import { Band, Figures, Pane, Section, Text, Workspace } from "../src/v2";

export const HeadSizesFixture = () => (
  <Workspace>
    <Pane.Split>
      <Pane label="Work">
        <Figures value={18} label="Open invoices" meta="Four need a reply today" />
        <Band hero>
          <Text>Four invoices need your reply</Text>
        </Band>
        <Band>
          <Text>A message keeps the ordinary band rhythm.</Text>
        </Band>
        <Section title="Due this week">
          <Text>Review the outstanding invoices.</Text>
        </Section>
      </Pane>
      <Pane side label="Context">
        <Section title="Last changed">
          <Text>Alex Turner · 1 December</Text>
        </Section>
      </Pane>
    </Pane.Split>
  </Workspace>
);
