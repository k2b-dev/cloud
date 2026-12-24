import "./MailComposerEditor.browser-harness";
import type { MailDraft } from "../../contracts";
import type { MailDraftPanelDelivery } from "./MailDraftPanel.island";

const draft: MailDraft = await fetch("/fixture-draft").then((response) => response.json());
// A sent draft's page brings its send and the server's clock along, as the panel page renders them on the server.
const sent: { delivery: MailDraftPanelDelivery | null; now: number } = await fetch("/fixture-delivery").then((response) => response.json());
// The provider page speaks the language its document declares, as PanelLayout renders it for the request.
const locale = document.documentElement.lang === "de" ? "de" : "en";
window.mountComposer({
  locale,
  intent: "new",
  signatureTemplateId: null,
  serverDraft: draft,
  serverTransport: true,
  panel: true,
  delivery: sent.delivery,
  now: sent.now,
  // every tool of the bar (Formatting, Attach, Signature, Calendar), as the narrowest panel must hold them beside Send
  calendar: true,
});
