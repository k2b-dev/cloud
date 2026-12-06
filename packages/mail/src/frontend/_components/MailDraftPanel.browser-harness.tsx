import "./MailComposerEditor.browser-harness";
import type { MailDraft } from "../../contracts";

const draft: MailDraft = await fetch("/fixture-draft").then((response) => response.json());
// The provider page speaks the language its document declares, as PanelLayout renders it for the request.
const locale = document.documentElement.lang === "de" ? "de" : "en";
window.mountComposer({ locale, intent: "new", signatureTemplateId: null, serverDraft: draft, serverTransport: true, panel: true });
