import { Bar, Kbd, List, Menu, menuKeys, Pane, Row, Text, Workspace } from "../src/v2";

// Shortcuts as keycaps: one for each keyboard, one that follows the page's keyboard (<html data-k2-keyboard>), one
// that is the same on every keyboard, and a menu entry with `keys`.
export const Demo = () => (
  <Workspace>
    <Pane
      label="Kürzel"
      head={
        <Bar
          start={<Text weight="strong">Kürzel</Text>}
          end={<Menu label="Aktionen" icon="dots" items={[{ label: "Duplizieren", icon: "copy", keys: menuKeys("mod+d") }]} />}
        />
      }
    >
      <List label="Kürzel">
        <Row icon="search" lines={["Suchen"]} end={<Kbd keys="mod+k" platform="apple" />} />
        <Row icon="send" lines={["Senden"]} end={<Kbd keys="mod+enter" platform="other" />} />
        <Row icon="command" lines={["Befehle"]} end={<Kbd keys="mod+shift+p" />} />
        <Row icon="x" lines={["Abbrechen"]} end={<Kbd keys="escape" />} />
      </List>
    </Pane>
  </Workspace>
);
