import "./MailComposerEditor.browser-harness";
import type { MailDraft } from "../../contracts";

const draft: MailDraft = await fetch("/fixture-draft").then((response) => response.json());
window.mountComposer({ locale: "en", intent: "new", signatureTemplateId: null, serverDraft: draft, serverTransport: true, panel: true });
