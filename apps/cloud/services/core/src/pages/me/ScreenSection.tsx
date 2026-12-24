import type { PrivacyTimerSeconds } from "@k2b/cloud/contracts/privacy-timer";
import type { CloudThemePreference } from "@k2b/cloud/shared";
import { createPrivacyTimerChoice, PRIVACY_SHORTCUT, parsePrivacyTimer, requestPrivacyScreen } from "@k2b/cloud/ssr/privacy-timer-choice";
import { createProfileActions } from "@k2b/cloud/ssr/profile-actions";
import { formatShortcut, type KeyboardPlatform } from "@k2b/ui";
import { Check, Section, SegmentedControl, Select, Setting, useLocale, useToast } from "@k2b/ui/v2";
import { createEffect, on, Show } from "solid-js";
import { useAccountMessages } from "./AccountWorkspace";

export type ScreenSettings = {
  timerSeconds: PrivacyTimerSeconds;
  theme: CloudThemePreference;
  platform: KeyboardPlatform;
  sharedWorkstation?: { userId: string; minutes: number };
};

export default function ScreenSection(props: ScreenSettings) {
  const t = useAccountMessages();
  const locale = useLocale();
  const toast = useToast();
  const privacy = createPrivacyTimerChoice(props.timerSeconds, locale);
  // One controller keeps the browser menu, the device preference and the profile in sync.
  const { preferences, sharedWorkstation: shared } = createProfileActions(props.theme, undefined, props.sharedWorkstation?.userId);
  createEffect(
    on(privacy.failed, (failed) => {
      if (failed !== null) toast(t().privacyNotSaved, { status: "bad", retry: privacy.retry });
    }),
  );
  const shortcut = () => formatShortcut(PRIVACY_SHORTCUT, { platform: props.platform, locale: locale() }).label;
  return (
    <Section id="screen" title={t().screenTitle} actions={[{ label: t().privacyTry, icon: "eye-off", onClick: requestPrivacyScreen }]}>
      <Setting name="theme" label={t().appearance} hint={t().appearanceHint}>
        <SegmentedControl
          compact
          wide
          value={preferences.theme()}
          options={[
            { label: preferences.themeOption("light").label, value: "light", icon: "sun" },
            { label: preferences.themeOption("dark").label, value: "dark", icon: "moon" },
            { label: t().automatic, value: "system", icon: "device-desktop" },
          ]}
          onChange={(v) => {
            if (v === "light" || v === "dark" || v === "system") preferences.setTheme(v);
          }}
        />
      </Setting>
      <Setting
        name="privacy"
        compact
        label={t().hideScreen}
        hint={
          privacy.failed() !== null ? t().privacyNotSaved : privacy.saved() ? t().privacySaved : `${t().privacyTimerHint} ${shortcut()}`
        }
      >
        <Select
          options={privacy.options()}
          value={String(privacy.value())}
          onChange={(value) => {
            const seconds = parsePrivacyTimer(value);
            if (seconds !== undefined) privacy.choose(seconds);
          }}
        />
      </Setting>
      <Show when={props.sharedWorkstation}>
        {(workstation) => (
          <Setting name="shared" compact label={t().sharedPC} hint={t().sharedWorkstationHint({ minutes: workstation().minutes })}>
            <Check
              switch
              labelHidden
              label={t().sharedPC}
              checked={shared.shared()}
              disabled={shared.pending()}
              onChange={() => void shared.toggle()}
            />
          </Setting>
        )}
      </Show>
    </Section>
  );
}
