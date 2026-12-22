import { swapPage } from "@k2b/ssr/nav";
import { Button, ButtonLink } from "@k2b/ui";
import type { CloudThemePreference } from "../shared/theme";
import { createProfileActions } from "./profile-actions";
import { SharedWorkstationCheck } from "./SharedWorkstationCheck";
import { ThemeCycleButton } from "./ThemeCycleButton";

export function MobileProfileActions(props: {
  profile: { userId?: string; name: string; theme: CloudThemePreference; appHref?: string };
  beforeSelect: () => Promise<boolean>;
}) {
  const { preferences, signingOut, signOut, sharedWorkstation } = createProfileActions(
    props.profile.theme,
    props.profile.appHref,
    props.profile.userId,
  );
  return (
    <section class="cloud-mobile-profile" aria-label={preferences.messages().menuLabel}>
      <ThemeCycleButton preferences={preferences} variant="ghost" />
      <ButtonLink
        href="/me"
        variant="ghost"
        navigation="enhanced"
        beforeNavigate={props.beforeSelect}
        onNavigate={({ href }) => swapPage(href)}
      >
        <i class="ti ti-user-circle" aria-hidden="true" />
        {preferences.messages().profileSettings}
      </ButtonLink>
      {props.profile.appHref && (
        <ButtonLink
          href={props.profile.appHref}
          variant="ghost"
          navigation="enhanced"
          beforeNavigate={props.beforeSelect}
          onNavigate={({ href }) => swapPage(href)}
        >
          <i class="ti ti-device-mobile" aria-hidden="true" />
          {preferences.messages().app}
        </ButtonLink>
      )}
      <Button
        variant="ghost"
        onClick={async () => {
          if (await props.beforeSelect()) preferences.toggleLanguage();
        }}
      >
        <i class="ti ti-language" aria-hidden="true" />
        {preferences.languageLabel()}
      </Button>
      {props.profile.userId && (
        <Button
          variant="ghost"
          role="switch"
          aria-checked={sharedWorkstation.shared()}
          disabled={sharedWorkstation.pending()}
          onClick={() => void sharedWorkstation.toggle()}
        >
          <SharedWorkstationCheck checked={sharedWorkstation.shared()} />
          {sharedWorkstation.messages().label}
        </Button>
      )}
      <Button
        variant="ghost"
        disabled={signingOut()}
        onClick={async () => {
          if (await props.beforeSelect()) await signOut();
        }}
      >
        <i class="ti ti-logout" aria-hidden="true" />
        {preferences.messages().signOut}
      </Button>
    </section>
  );
}
