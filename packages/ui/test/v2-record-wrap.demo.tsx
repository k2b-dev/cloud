import { Bar, Button, Pane, RecordHead, Text, Workspace } from "../src/v2";

export const name =
  "Sankt Johann im Pongau an der Salzach im Salzburger Land – Kulturhaus Donaudampfschifffahrtsgesellschaftskapitänswitwenrentenversicherung und Begegnungszentrum";
export function Demo() {
  return (
    <Workspace
      head={
        <Bar
          start={<RecordHead name={name} mark={{ icon: "building" }} kinds={["Ort", "Favorit"]} wrap />}
          end={<Button icon="share" label="Teilen" keep />}
        />
      }
    >
      <Pane label="Wetter">
        <Text>Heute sonnig.</Text>
      </Pane>
    </Workspace>
  );
}
