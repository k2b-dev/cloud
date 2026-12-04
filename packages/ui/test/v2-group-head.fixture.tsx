import { Chip, Group, Pane, Section, Text, Workspace } from "../src/v2";

// Every head of a Group: with and without a sign, with and without meta, open and folded.
export const GroupHeadFixture = () => (
  <Workspace>
    <Pane label="Group heads">
      <Section title="Heads">
        <Group title="Plain" state={<Chip yours>Your turn</Chip>} actions={[{ label: "Open" }]}>
          <Text>Body</Text>
        </Group>
        <Group title="Plain with meta" count={18} meta="arrived on 3 Nov · pickup" state={<Text weight="medium">Paid</Text>}>
          <Text>Body</Text>
        </Group>
        <Group title="Plain folded" folded state={<Text weight="medium">512.30 €</Text>} />
        <Group icon="package" title="Signed" state={<Chip yours>Your turn</Chip>} actions={[{ label: "Open" }]}>
          <Text>Body</Text>
        </Group>
        <Group icon="package" title="Signed with meta" meta="arrived on 3 Nov · post" state={<Text weight="medium">180.00 €</Text>}>
          <Text>Body</Text>
        </Group>
        <Group icon="package" title="Signed folded" folded state={<Text weight="medium">1,028.30 €</Text>} />
      </Section>
    </Pane>
  </Workspace>
);
