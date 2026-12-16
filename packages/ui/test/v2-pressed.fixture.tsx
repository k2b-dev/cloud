import { createSignal } from "solid-js";
import { Bar, Button, Menu, Pane, Section, Text, Tools, Workspace } from "../src/v2";
import { ActionButton } from "../src/v2/button";

export const PressedFixture = () => {
  const [pressed, setPressed] = createSignal(true);
  return (
    <Workspace>
      <Pane
        label="Project settings"
        head={
          <Bar
            start="Aurora"
            end={
              <>
                <Menu pressed={pressed()} icon="bell" items={[{ label: "Stop following", onClick: () => setPressed(false) }]}>
                  Delivery
                </Menu>
                <Menu label="Unavailable settings" pressed disabled items={[]} />
                <Menu label="More actions" items={[]} />
              </>
            }
          />
        }
      >
        <Section
          title="Notifications"
          actions={[
            { label: "Follow", icon: "bell", pressed: pressed(), onClick: () => setPressed(!pressed()) },
            { label: "Pin", icon: "pin", pressed: false, disabled: true },
          ]}
        >
          <Text>Follow updates for the fictional Aurora project.</Text>
        </Section>
        <Section title="Project tools">
          <Tools>
            <ActionButton
              variant="ghost"
              action={{ label: "Favourite", icon: "star", pressed: pressed(), onClick: () => setPressed(!pressed()) }}
              iconOnly
            />
            <ActionButton variant="text" action={{ label: "Options", pressed: pressed(), items: [{ label: "Daily" }] }} />
            <ActionButton variant="text" action={{ label: "Project page", href: "#project", pressed: true }} />
            <Button variant="text">Ordinary action</Button>
          </Tools>
        </Section>
        <Section title="Overflow states">
          <Bar
            start="Delivery preferences"
            end={<ActionButton action={{ label: "Channels", pressed: pressed(), items: [{ label: "Email" }] }} variant="text" />}
          />
        </Section>
      </Pane>
    </Workspace>
  );
};
