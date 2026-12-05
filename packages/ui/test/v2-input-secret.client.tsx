import { render } from "solid-js/web";
import { Button, Dialog, Field, Input, Pane, Text, Workspace } from "../src/v2";

// "Secret anlegen" of a Code project, with the fields of the v1 dialog (packages/cloud/src/ssr/code-page/CodeSecrets.tsx):
// the name and the binding are code, in the monospace font; the value is a password with an eye that shows it, in the
// text font. A disabled secret behind the dialog keeps its eye, disabled.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

/** The secret's value; it must stand nowhere in the page but in its field. */
export const secret = "sk-live-4f9a2c71e0b84d3e";

export const SecretDialog = () => (
  <Workspace>
    <Pane label="Geheimnisse">
      <Text>Rechnungen sortieren · Geheimnisse</Text>
      <Field name="old" label="OPENAI_API_KEY">
        <Input type="password" reveal value="sk-old" disabled />
      </Field>
    </Pane>
    <Dialog
      title="Secret anlegen"
      open
      onOpenChange={() => undefined}
      foot={
        <>
          <Button>Abbrechen</Button>
          <Button variant="primary">Anlegen</Button>
        </>
      }
    >
      <Field name="name" label="Name" hint="so heißt es im Code: secrets.NAME">
        <Input mono value="OPENAI_API_KEY" spellcheck={false} autocapitalize="off" />
      </Field>
      <Field name="origin" label="Nur senden an URL">
        <Input type="url" mono value="https://api.openai.com" spellcheck={false} />
      </Field>
      <Field name="path" label="Pfad beginnt mit">
        <Input mono value="/v1/" spellcheck={false} />
      </Field>
      <Field name="header" label="Header">
        <Input mono value="Authorization" spellcheck={false} />
      </Field>
      <Field name="value" label="Wert" hint="wird verschlüsselt, danach nie wieder angezeigt">
        <Input type="password" reveal value={secret} autocomplete="new-password" />
      </Field>
    </Dialog>
  </Workspace>
);

const root = document.getElementById("root");
if (root) {
  render(() => <SecretDialog />, root);
  window.__k2Mounted = true;
}
