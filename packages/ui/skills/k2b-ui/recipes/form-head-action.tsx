// Recipe: a form whose main action stands in the page's head on a wide screen and in the fixed foot on the phone. On a
// wide screen "Speichern" stays at the top right whatever scrolls (`Button wideOnly`); on the phone the head has no
// room for it, so the pane's foot holds it at the bottom of the window (`Pane footPhoneOnly footFixed`). Each width shows the
// action once, and the stylesheet chooses, so nothing moves when the page comes alive or the window crosses 1024 px.
import { Band, Bar, Button, Field, Input, Pane, Select, Text, Workspace } from "@k2b/ui/v2";

type Props = { saving?: boolean };

export default function ArticleEdit(props: Props) {
  const actions = (
    <>
      <Button href="#">Abbrechen</Button>
      <Button variant="primary" type="submit" busy={props.saving}>
        Speichern
      </Button>
    </>
  );
  return (
    <Workspace
      head={
        <Bar
          start={<Text type="body">Artikel bearbeiten</Text>}
          end={
            <>
              <Button href="#" wideOnly>
                Abbrechen
              </Button>
              <Button variant="primary" type="submit" busy={props.saving} wideOnly>
                Speichern
              </Button>
            </>
          }
        />
      }
    >
      <Pane label="Artikel bearbeiten" foot={actions} footPhoneOnly footFixed>
        <Band>
          <Field name="title" label="Titel" required>
            <Input value="Biedermeier-Kommode, Kirsche" />
          </Field>
          <Field.Row>
            <Field name="category" label="Kategorie">
              <Select options={["Möbel", "Uhren", "Porzellan"]} value="Möbel" />
            </Field>
            <Field name="price" label="Preis">
              <Input type="number" value="1450" min={0} align="end" end="€" />
            </Field>
          </Field.Row>
          <Field name="location" label="Lagerort" hint="Halle, Reihe und Fach, wie auf dem Etikett.">
            <Input value="H2-R04-F3" />
          </Field>
          <Field name="note" label="Notiz">
            <Input multiline value="Furnier an der linken Seite ausgebessert; Schlüssel liegt in der obersten Schublade." />
          </Field>
        </Band>
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  // the save runs: the head's button on a wide screen and the foot's on the phone turn alike
  saving: () => <ArticleEdit saving />,
};
