import { render } from "solid-js/web";
import { Band, Button, Field, Input, Pane, Workspace } from "../src/v2";

// A page whose one field takes the focus, rendered anew in the browser as an island does after the server's markup:
// `window.__k2Mount(place)` renders the code field far down the page (`low`) or right at the top (`top`), with a
// button the person may have focused first. The test reads the focus and the scroll.

declare global {
  interface Window {
    __k2Mount?: (place: "top" | "low") => void;
  }
}

window.__k2Mount = (place) => {
  const root = document.getElementById("root")!;
  root.replaceChildren();
  render(
    () => (
      <Workspace>
        <Pane label="Code">
          <Band>
            <Button>Vorher</Button>
          </Band>
          {place === "low" ? <Band label="Platz">{"Zeile. ".repeat(600)}</Band> : null}
          <Band>
            <Field label="Code vom anderen Gerät">
              <Input autofocus value="" />
            </Field>
          </Band>
        </Pane>
      </Workspace>
    ),
    root,
  );
};
