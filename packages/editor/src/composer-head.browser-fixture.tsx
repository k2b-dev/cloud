import { Button, Icon, Text } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import { Composer } from "./Composer";

// The composer's head as Mail fills it on a phone: the reply's symbol, the quiet word "An", a long recipient, and the
// sender, Cc and Bcc at its end.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("composer-head: #root is missing");
render(
  () => (
    <Composer
      label="Antwort an Holzwerk Brandt"
      head={
        <>
          <Icon name="arrow-back-up" tone="muted" />
          <Text type="meta">An</Text>
          <Text>Holzwerk Brandt GmbH &amp; Co. KG, Plattenzuschnitt und Kantenbearbeitung</Text>
        </>
      }
      headEnd={
        <>
          <Button variant="text">Cc</Button>
          <Button variant="text">Bcc</Button>
        </>
      }
      placeholder="Antwort schreiben"
    />
  ),
  root,
);
window.__k2Mounted = true;
