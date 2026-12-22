import type { AppAppearance } from "../contracts/app";
import type { CloudResourceRef } from "../contracts/capabilities";
import type { PanelConsentSnapshot } from "../contracts/panel-context";
import type { RailSnapshot } from "../contracts/rail-preferences";
import type { ScreenPreferences } from "../contracts/screen-preferences";
import type { User } from "../contracts/shared";
import type { AuthContext } from "../server/middleware/auth";
import type { LayoutAnnouncementsState } from "../server/middleware/settings";
import type { RuntimeContext } from "./runtime";

export type LayoutContext = {
  get(key: "actor"): AuthContext["Variables"]["actor"] | undefined;
  get(key: "user"): User | undefined;
  get(key: "panelConsent"): PanelConsentSnapshot | undefined;
  get(key: "railPreferences"): RailSnapshot | undefined;
  get(key: "page"): {
    theme?: "light" | "dark";
    title?: string;
    pwa?: { name: string };
    pwaAddress?: string;
    pwaOwner?: string;
    openResource?: CloudResourceRef;
    /** The current app's accent, which colours the page's body as that app's scope. */
    appAccent?: string;
    /** The document hosts a v2 column now or can receive one on a page swap. */
    appUi?: "v2" | "swap";
    /** A v2 page without the Cloud shell: the page links Core's `v2.css` in place of `global.css`. */
    stylesheets?: "v2";
    appPrimary?: AppAppearance["primary"];
    /** Signed-in pages: the person's screen preferences, read with the page. */
    screen?: ScreenPreferences;
  };
  get(key: "runtime"): RuntimeContext;
  get(key: "sessionIdle"): AuthContext["Variables"]["sessionIdle"];
  get(key: "credentialProof"): AuthContext["Variables"]["credentialProof"];
  get(key: "announcements"): LayoutAnnouncementsState | undefined;
  /** Every application settings snapshot includes Core's app metadata. */
  get(key: "settings"): Record<string, any>;
  req: { raw: { headers: Headers; url: string } };
};

export type MinimalLayoutContext = Pick<LayoutContext, "get" | "req">;
