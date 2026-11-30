import { defineHelp } from "@k2b/cloud/server";
import adminDe from "./documents/de/core-admin.help.md" with { type: "text" };
import decisionsDe from "./documents/de/core-ai-decisions.help.md" with { type: "text" };
import notificationsDe from "./documents/de/core-notifications.help.md" with { type: "text" };
import profileDe from "./documents/de/core-profile.help.md" with { type: "text" };
import securityDe from "./documents/de/core-security.help.md" with { type: "text" };
import sharingDe from "./documents/de/core-sharing.help.md" with { type: "text" };
import startDe from "./documents/de/core-start.help.md" with { type: "text" };
import admin from "./documents/en/core-admin.help.md" with { type: "text" };
import decisions from "./documents/en/core-ai-decisions.help.md" with { type: "text" };
import notifications from "./documents/en/core-notifications.help.md" with { type: "text" };
import profile from "./documents/en/core-profile.help.md" with { type: "text" };
import security from "./documents/en/core-security.help.md" with { type: "text" };
import sharing from "./documents/en/core-sharing.help.md" with { type: "text" };
import start from "./documents/en/core-start.help.md" with { type: "text" };

export const coreHelp = defineHelp({
  baseLocale: "en",
  documents: {
    en: [start, profile, security, sharing, notifications, admin, decisions],
    de: [startDe, profileDe, securityDe, sharingDe, notificationsDe, adminDe, decisionsDe],
  },
});
