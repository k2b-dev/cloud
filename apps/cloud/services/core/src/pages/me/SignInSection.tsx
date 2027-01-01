import { apiClient } from "@k2b/cloud/clients/core";
import type { UserProfile } from "@k2b/cloud/contracts";
import type { BrowserCode, OsCode } from "@k2b/cloud/server/request-context";
import { normalizeRedirectTo } from "@k2b/cloud/shared";
import { documentNavigate, replaceUrl } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Chip, confirm, Dialog, Field, Inline, Notice, Row, Section, Text, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, onMount, Show } from "solid-js";
import {
  isSignOutOthersRetry,
  retrySignOutOthers,
  signInAgainHref,
  signOutOthersRetryPath,
  withoutSignOutOthersRetry,
} from "../sign-out-others";
import { useAccountMessages } from "./AccountWorkspace";
import { canDeleteAccount } from "./account-conditions";
import { signOutCurrentSession } from "./account-session";
import { PasswordInput, PasswordSetupFields } from "./PasswordFields";
import { useSecurityMessages } from "./security-messages";

type Outcome = "signed-out" | "sign-in-again" | "sign-out-failed";

/** The browser and OS families are resolved once on the server. No raw user-agent reaches the island. */
export type CurrentBrowser = { browser: BrowserCode; os: OsCode };

export default function SignInSection(props: { userId: string; profile: UserProfile; browser?: CurrentBrowser }) {
  const words = useSecurityMessages();
  const t = useAccountMessages();
  const toast = useToast();
  const browserLabel = () => {
    if (!props.browser) return t().thisBrowser;
    const name = {
      firefox: "Firefox",
      chrome: "Chrome",
      safari: "Safari",
      edge: "Edge",
      samsung: "Samsung Internet",
      opera: "Opera",
      other: t().thisBrowser,
    }[props.browser.browser];
    const os = {
      windows: "Windows",
      macos: "macOS",
      "mac-or-ipad": words().macOrIpad,
      ios: "iOS",
      android: "Android",
      linux: "Linux",
      chromeos: "ChromeOS",
      other: "",
    }[props.browser.os];
    return os ? words().browser({ name, os }) : name;
  };
  // ── Sign out, delete ──
  const signOut = mutation.create({
    mutation: async (_: void) => signOutCurrentSession(props.userId, t().signOutFailed),
  });
  const confirmSignOut = async () => {
    if (!(await confirm({ title: words().signOutTitle, description: words().signOutHint, confirm: t().signOut, cancel: t().cancel })))
      return;
    if ((await signOut.mutate()) === "error") toast(t().signOutFailedToast, { status: "bad" });
  };
  const remove = async () => {
    if (
      !(await confirm({
        title: t().deleteAccountTitle,
        description: t().deleteAccountConfirm,
        confirm: t().delete,
        danger: true,
        cancel: t().cancel,
      }))
    )
      return;
    const res = await apiClient.me.$delete({}).catch(() => null);
    if (!res?.ok) return toast(t().deleteAccountFailed, { status: "bad" });
    documentNavigate("/auth/login");
  };

  return (
    <>
      <Section id="session" title={words().session}>
        <Row
          icon="device-laptop"
          lines={browserLabel() === t().thisBrowser ? [t().thisBrowser] : [browserLabel(), t().thisBrowser]}
          end={<Chip status="ok">{words().active}</Chip>}
        />
        <Inline>
          <Button icon="logout" mutation={signOut} failed={false} action={confirmSignOut}>
            {t().signOutHere}
          </Button>
        </Inline>
      </Section>
      <Show when={canDeleteAccount(props)}>
        <Section id="delete-account" title={t().account}>
          <Row
            icon="trash"
            lines={[t().deleteAccount, t().deleteAccountDescription]}
            action={{ label: t().delete, danger: true, onClick: () => void remove() }}
          />
        </Section>
      </Show>
    </>
  );
}

/** Keep an unfinished sign-out retry reachable even if FreeIPA is disabled after the password change. */
export function FreeIpaSection(props: {
  enabled: boolean;
  password: { value: string; soon: boolean; expired?: boolean } | null;
  sshKeyCount: number;
}) {
  const t = useAccountMessages();
  const words = useSecurityMessages();
  const locale = useLocale();
  const toast = useToast();

  // ── What happens after the password changed ──
  /** A message the person must read before the page goes on, with the deed that follows. */
  const [notice, setNotice] = createSignal<{ text: string; confirm: string; next: () => void } | null>(null);
  const signedOutElsewhere = () => toast(t().passwordChangedToast, { status: "ok" });
  // Every sign-in ended, this browser's too: sign in again and come back to this page.
  const signInAgain = () =>
    setNotice({
      text: t().passwordChangedSignInAgain,
      confirm: t().signInAgain,
      next: () => {
        documentNavigate(signInAgainHref(normalizeRedirectTo(`${window.location.pathname}${window.location.search}`)));
      },
    });
  // The address keeps the unfinished retry until it succeeds or the person closes it, so a reload asks again.
  const keepRetryInAddress = (keep: boolean): void => {
    const url = new URL(window.location.href);
    if (isSignOutOthersRetry(url.searchParams) === keep) return;
    replaceUrl(keep ? signOutOthersRetryPath(url.href) : withoutSignOutOthersRetry(url));
  };
  // The password is already changed here; only signing out the other sign-ins is retried.
  const retryUntilSignedOut = async (): Promise<void> => {
    keepRetryInAddress(true);
    for (;;) {
      const retry = await confirm({
        title: t().changePasswordTitle,
        description: t().passwordChangedSignOutFailed,
        confirm: t().tryAgain,
        cancel: t().close,
      });
      if (!retry) return keepRetryInAddress(false);
      const outcome = await retrySignOutOthers();
      if (outcome === "sign-in-again") {
        signInToFinish();
        return;
      }
      if (outcome === "signed-out") {
        keepRetryInAddress(false);
        signedOutElsewhere();
        return;
      }
    }
  };
  // A retry found no browser sign-in here, so the other sign-ins may still be there: sign in, then this page retries.
  const signInToFinish = () =>
    setNotice({
      text: t().signInToFinishSignOut,
      confirm: t().signInAgain,
      next: () => {
        documentNavigate(signInAgainHref(signOutOthersRetryPath(window.location.href)));
      },
    });
  // After a reload or that sign-in, the address asks for the retry again.
  onMount(() => {
    if (isSignOutOthersRetry(new URL(window.location.href).searchParams)) void retryUntilSignedOut();
  });

  // ── Change password ──
  const [passwordOpen, setPasswordOpen] = createSignal(false);
  const [currentPassword, setCurrentPassword] = createSignal("");
  const [newPassword, setNewPassword] = createSignal("");
  const [confirmPassword, setConfirmPassword] = createSignal("");
  const [passwordError, setPasswordError] = createSignal<string | null>(null);
  const passwordBusy = () => changePasswordMutation.loading();
  const openPassword = () => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    setPasswordError(null);
    setPasswordOpen(true);
  };
  const changePasswordMutation = mutation.create({
    onBefore: () => ({ intent: { currentPassword: currentPassword(), newPassword: newPassword(), confirmPassword: confirmPassword() } }),
    mutation: async (_: void, { abortSignal, intent }) => {
      setPasswordError(null);
      if (!intent.currentPassword.trim() || !intent.newPassword || !intent.confirmPassword)
        return setPasswordError(t().changePasswordFieldsRequired);
      if (intent.newPassword !== intent.confirmPassword) return setPasswordError(t().passwordsDoNotMatch);

      try {
        const res = await apiClient.me.password.$post(
          {
            json: { currentPassword: intent.currentPassword, newPassword: intent.newPassword, confirmPassword: intent.confirmPassword },
          },
          { init: { signal: abortSignal } },
        );
        let outcome: Outcome;
        if (res.ok) outcome = (await res.json()).signInAgain ? "sign-in-again" : "signed-out";
        else {
          const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
          if (body?.code !== "SIGN_OUT_OTHERS_FAILED")
            throw new Error(res.status === 401 ? t().currentPasswordIncorrect : t().changePasswordFailed);
          outcome = "sign-out-failed";
        }
        setPasswordOpen(false);
        if (outcome === "signed-out") signedOutElsewhere();
        else if (outcome === "sign-in-again") signInAgain();
        else void retryUntilSignedOut();
      } catch (error) {
        if (abortSignal.aborted) throw error;
        setPasswordError(error instanceof Error ? error.message : t().changePasswordFailed);
        throw error;
      }
    },
  });
  const changePassword = async () => changePasswordMutation.mutate();

  return (
    <>
      <Show when={props.enabled}>
        <Section id="freeipa" title="FreeIPA">
          <Row
            icon="lock"
            lines={[t().password, props.password ? `${t().passwordValidUntil} ${props.password.value}` : words().passwordHint]}
            states={
              props.password?.expired ? (
                <Chip status="bad">{t().expired}</Chip>
              ) : props.password?.soon ? (
                <Chip status="warn">{t().expiresSoon}</Chip>
              ) : undefined
            }
            end={
              <Button variant="text" label={`${t().change} ${t().password}`} onClick={openPassword}>
                {t().change}
              </Button>
            }
          />
          <Row
            icon="terminal"
            lines={[t().sshKeys, t().configuredKeys({ count: props.sshKeyCount })]}
            end={
              <Button variant="text" label={`${words().manage} ${t().sshKeys}`} href="/me?edit=details">
                {words().manage}
              </Button>
            }
          />
        </Section>
      </Show>
      <Dialog
        title={t().changePasswordTitle}
        open={passwordOpen()}
        onOpenChange={(open) => !passwordBusy() && setPasswordOpen(open)}
        foot={
          <>
            <Button disabled={passwordBusy()} onClick={() => setPasswordOpen(false)}>
              {t().cancel}
            </Button>
            <Button
              variant="primary"
              icon="lock-check"
              mutation={changePasswordMutation}
              failed={false}
              action={() => void changePassword()}
            >
              {t().change}
            </Button>
          </>
        }
      >
        <Field name="currentPassword" label={t().currentPassword} required>
          <PasswordInput
            value={currentPassword()}
            onInput={setCurrentPassword}
            autocomplete="current-password"
            placeholder={t().currentPasswordPlaceholder}
            label={t().showPassword}
          />
        </Field>
        <PasswordSetupFields
          newPassword={newPassword}
          confirmPassword={confirmPassword}
          onNewPasswordChange={setNewPassword}
          onConfirmPasswordChange={setConfirmPassword}
          locale={locale()}
        />
        <Show when={passwordError()}>{(message) => <Notice tone="bad">{message()}</Notice>}</Show>
        <Text muted>{t().changePasswordSignsOutHint}</Text>
      </Dialog>
      <Dialog
        title={t().changePasswordTitle}
        open={notice() !== null}
        dismissible={false}
        onOpenChange={(open) => {
          if (!open) notice()?.next();
        }}
        foot={
          <Button variant="primary" onClick={() => notice()?.next()}>
            {notice()?.confirm}
          </Button>
        }
      >
        <Text>{notice()?.text}</Text>
      </Dialog>
    </>
  );
}
