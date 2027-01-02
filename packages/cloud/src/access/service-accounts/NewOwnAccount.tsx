import { Dialog, Inline, Row, Section, useLocale, usePhone } from "@k2b/ui/v2";
import { createMemo, onCleanup, onMount, Show } from "solid-js";
import { readShellData } from "../../ssr/shell-data";
import type { OwnAccount } from "../own-accounts";
import type { AccountHome } from "./account-home";
import { personHome } from "./person-home";
import { personAccountWords } from "./person-messages";
import { createServiceAccountForm, type ServiceAccountForm } from "./ServiceAccountDialog";

export type NewOwnAccountProps = {
  /** The level that the new account is proposed with, in words. */
  level: () => string;
  /** The account exists. It has no access yet, and nobody but the person can find it. */
  onCreated: (account: OwnAccount) => void;
  close: () => void;
};

/** Signs in again beside the page, so the changes that wait here stay. */
const signInBeside = (): boolean => {
  const back = new URL(window.location.href);
  back.searchParams.set("reauthenticate", "1");
  return window.open(`/auth/login?${new URLSearchParams({ redirectTo: back.pathname + back.search })}`, "_blank") !== null;
};

/**
 * The form for a new service account of the signed-in person, for the access dialog that proposes it afterwards. It reaches
 * only what the person shares with it, and nothing else can be chosen. Call it while a component renders.
 */
export const createNewOwnAccount = (props: NewOwnAccountProps): ServiceAccountForm => {
  const locale = useLocale();
  const t = createMemo(() => personAccountWords(locale()));
  const viewer = readShellData()?.profile;
  const person = personHome({
    person: { id: viewer?.userId ?? "", name: viewer?.name ?? "" },
    get t() {
      return t();
    },
    get locale() {
      return locale();
    },
    timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    now: () => new Date(),
    makesKeys: true,
    signInAgain: () => false,
  });
  const home: AccountHome = {
    ...person,
    get t() {
      return t();
    },
    get locale() {
      return locale();
    },
    AccessField: () => <Row icon="user-plus" lines={[t().onlyWhereYouAdd, t().accessStays]} />,
    Ready: () => <Row icon="device-floppy" lines={[t().nowSave, t().nowSaveMeta({ level: props.level() })]} />,
    signInAgain: {
      question: () => ({ title: t().signInTitle, description: t().signInTabText, confirm: t().signIn, cancel: t().cancel }),
      leave: () => (signInBeside() ? { words: t().signInTabNext, failed: false } : { words: t().signInTabBlocked, failed: true }),
    },
  };
  return createServiceAccountForm({
    home,
    account: null,
    // No list stands behind the form. What it asks about its account, it asks the server.
    list: { listed: () => undefined, read: () => Promise.resolve(true) },
    onCreated: ({ id, name }) => props.onCreated({ id, name }),
    close: props.close,
  });
};

/** The same form in a window of its own, for an editor that stands in a page. */
export const NewOwnAccountDialog = (props: NewOwnAccountProps) => <Dialog open {...createNewOwnAccount(props)} />;

/** The same form as a detail of a settings dialog, whose window it stays in. */
export function NewOwnAccountDetail(props: NewOwnAccountProps) {
  const form = createNewOwnAccount(props);
  const phone = usePhone();
  // The detail takes the focus itself. On a phone it keeps it, because the keyboard would cover the form.
  onMount(() => queueMicrotask(() => !phone() && form.firstFocus?.()?.focus()));
  // The settings dialog leaves Escape to its detail. A question or a list above the form takes the key for itself, and may
  // be gone before the key arrives here, so what covers the form is read first.
  let covered = false;
  const arrives = () => {
    covered = document.querySelector("[role='alertdialog'], [role='listbox'], [role='menu']") !== null;
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || covered || form.busy) return;
    event.preventDefault();
    form.onOpenChange(false);
  };
  document.addEventListener("keydown", arrives, true);
  document.addEventListener("keydown", escape);
  onCleanup(() => {
    document.removeEventListener("keydown", arrives, true);
    document.removeEventListener("keydown", escape);
  });
  return (
    <div data-service-account-form>
      <Section title={form.title} summary={form.meta}>
        {form.children}
        <Show when={form.status}>{(status) => status()}</Show>
        <div data-slot="foot">
          <Inline wrap>{form.foot}</Inline>
        </div>
      </Section>
    </div>
  );
}
