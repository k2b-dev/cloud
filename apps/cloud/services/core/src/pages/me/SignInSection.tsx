import { apiClient } from "@k2b/cloud/clients/core";
import type { IpCountryResult } from "@k2b/cloud/contracts/geoip";
import { documentNavigate } from "@k2b/ssr/nav";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Chip, confirm, Dialog, Field, Inline, Notice, Row, Section, Text, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import { useAccountMessages } from "./AccountWorkspace";
import { signOutCurrentSession } from "./account-session";
import type { BrowserRow } from "./browser-sign-ins";
import { PasswordInput, PasswordSetupFields } from "./PasswordFields";
import type { PasswordChanged, SignOutOthers } from "./SignOutOthers";
import { useSecurityMessages } from "./security-messages";

/**
 * The list as the server wrote it. Only a sign-in in this browser gets more than this browser and may end the others.
 * `attribution` names the source of the places where its licence asks for it.
 */
export type BrowsersProps = { rows: BrowserRow[]; listed: boolean; attribution: IpCountryResult["attribution"] };

/** As many browsers as most people use; the others follow on request, but never one with the mark "New". */
const FIRST_BROWSERS = 5;

export function BrowsersSection(props: { userId: string; browsers: BrowsersProps; signOutOthers: SignOutOthers }) {
  const words = useSecurityMessages();
  const t = useAccountMessages();
  const toast = useToast();
  const [all, setAll] = createSignal(false);
  const first = () => Math.max(FIRST_BROWSERS, props.browsers.rows.findLastIndex((row) => row.isNew) + 1);
  const rows = () => (all() ? props.browsers.rows : props.browsers.rows.slice(0, first()));

  const signOut = mutation.create({
    mutation: async (_: void) => signOutCurrentSession(props.userId, t().signOutFailed),
  });
  const confirmSignOut = async () => {
    if (!(await confirm({ title: words().signOutTitle, description: words().signOutHint, confirm: t().signOut, cancel: t().cancel })))
      return;
    if ((await signOut.mutate()) === "error") toast(t().signOutFailedToast, { status: "bad" });
  };

  return (
    <Section id="session" title={words().browsers} summary={props.browsers.listed ? words().browsersSummary : undefined}>
      <For each={rows()}>
        {(row) => (
          <Row
            icon={row.phone ? "device-mobile" : "device-laptop"}
            lines={row.details ? [row.name, row.details] : [row.name]}
            end={
              row.current ? (
                <Chip status="ok">{words().active}</Chip>
              ) : row.isNew ? (
                <Chip status="warn">{words().newBrowser}</Chip>
              ) : undefined
            }
          />
        )}
      </For>
      <Show when={props.browsers.rows.length > first()}>
        <Row
          icon={all() ? "chevron-up" : "chevron-down"}
          lines={[all() ? words().fewerBrowsers : words().allBrowsers({ count: props.browsers.rows.length })]}
          onOpen={() => setAll(!all())}
        />
      </Show>
      <Inline>
        <Button icon="logout" mutation={signOut} failed={false} action={confirmSignOut}>
          {t().signOutHere}
        </Button>
        <Show when={props.browsers.listed}>
          <Button busy={props.signOutOthers.busy()} onClick={props.signOutOthers.ask}>
            {words().signOutOthers}
          </Button>
        </Show>
        <Show when={props.browsers.attribution}>
          {(source) => (
            <Text type="meta" muted href={source().url}>
              {source().text}
            </Text>
          )}
        </Show>
      </Inline>
    </Section>
  );
}

export function DeleteAccountSection() {
  const t = useAccountMessages();
  const toast = useToast();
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
    <Section id="delete-account" title={t().account}>
      <Row
        icon="trash"
        lines={[t().deleteAccount, t().deleteAccountDescription]}
        action={{ label: t().delete, danger: true, onClick: () => void remove() }}
      />
    </Section>
  );
}

export function FreeIpaSection(props: {
  password: { value: string; soon: boolean; expired?: boolean } | null;
  sshKeyCount: number;
  signOutOthers: SignOutOthers;
}) {
  const t = useAccountMessages();
  const words = useSecurityMessages();
  const locale = useLocale();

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
        let outcome: PasswordChanged;
        if (res.ok) outcome = (await res.json()).signInAgain ? "sign-in-again" : "signed-out";
        else {
          const body = (await res.json().catch(() => null)) as { code?: unknown } | null;
          if (body?.code !== "SIGN_OUT_OTHERS_FAILED")
            throw new Error(res.status === 401 ? t().currentPasswordIncorrect : t().changePasswordFailed);
          outcome = "sign-out-failed";
        }
        setPasswordOpen(false);
        props.signOutOthers.passwordChanged(outcome);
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
    </>
  );
}
