import { LocaleProvider } from "../src/intl/locale";
import { Button, Dialog, Field, Input, Pane, Text, Workspace } from "../src/v2";

// "Secret anlegen" of a Code project, with the fields of the v1 dialog (packages/cloud/src/ssr/code-page/CodeSecrets.tsx):
// the name, the binding and the value are code, in the monospace font; the value is a password with an eye that shows
// it. `SecretPage` holds them in a form that asks for autocorrect (`autocorrect="on"`, which the fields inherit), beside a
// disabled secret in the text font, as the server renders it; `SecretDialog` shows them in the real dialog (a layer of
// the page, a sheet on the phone), which opens in the browser only.

/** The secret's value; it must stand nowhere in the page but in its field. */
export const secret = "sk-live-4f9a2c71e0b84d3e";

const SecretFields = () => (
  <>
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
      <Input type="password" reveal mono value={secret} autocomplete="new-password" />
    </Field>
  </>
);

export const SecretPage = () => (
  <LocaleProvider locale="de">
    <Workspace>
      <Pane label="Secret anlegen">
        <form autocorrect="on">
          <SecretFields />
          <Field name="old" label="Alter Wert">
            <Input type="password" reveal value="sk-old" disabled />
          </Field>
        </form>
      </Pane>
    </Workspace>
  </LocaleProvider>
);

export const SecretDialog = () => (
  <LocaleProvider locale="de">
    <Workspace>
      <Pane label="Geheimnisse">
        <Text>Rechnungen sortieren · Geheimnisse</Text>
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
        <SecretFields />
      </Dialog>
    </Workspace>
  </LocaleProvider>
);
