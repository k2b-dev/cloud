import type { DateContext } from "@k2b/stdlib";
import type { PanesLayout } from "@k2b/ui";
import type { MailContactDirectory } from "../../contact-directory-settings";
import type { SenderIdentity } from "../../contracts";
import type { MailComposerSignatures } from "./mail-composer-signature";

export type MailSeedComposeProps = {
  mailboxId: string;
  mailboxRecipientSuggestions?: boolean;
  currentActor: { kind: "user" | "service_account"; id: string };
  seedId: string;
  identities: SenderIdentity[];
  signatures: MailComposerSignatures;
  initialPanes: PanesLayout;
  returnHref: string;
  popout?: boolean;
  dateConfig: DateContext;
  canShareAttachments: boolean;
  canManageMailbox: boolean;
  currentUserEmail: string | null;
  calendarIntegrationAvailable: boolean;
  /** Live dictation is set up and allowed for this person. */
  liveDictation?: boolean;
  contactDirectory: MailContactDirectory;
};
