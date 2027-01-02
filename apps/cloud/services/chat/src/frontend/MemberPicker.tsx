import { PrincipalPicker, principalKey } from "@k2b/cloud/access/ui";
import { CloudAvatar } from "@k2b/cloud/account/ui";
import { Combobox, IconButton, StatusBadge } from "@k2b/ui";
import { For, type JSX, Show } from "solid-js";
import { MEMBER_PAGE_SIZE, type MemberPrincipal, type MemberSchema } from "../service/contracts";
import { type ChatDialogStore, useChatMessages } from "./chat-dialog";

export type ChosenMember = {
  principal: MemberPrincipal;
  displayName: string;
  serviceAccountKind?: import("zod").z.infer<typeof MemberSchema>["serviceAccountKind"];
  /** What the account is, when Cloud has a word for it, such as "Agent". */
  serviceAccountDescription?: string;
};

/** A person's avatar, or the quiet round tile the permission editor shows for a group. */
export function MemberAvatar(props: { principal: MemberPrincipal; displayName: string; avatarHash?: string | null }): JSX.Element {
  return (
    <Show
      when={props.principal.type !== "group"}
      fallback={
        <span
          class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-secondary dark:bg-zinc-700"
          aria-hidden="true"
        >
          <i class="ti ti-users-group text-sm" />
        </span>
      }
    >
      <CloudAvatar
        username={props.displayName}
        userId={props.principal.type === "user" ? props.principal.userId : undefined}
        kind={props.principal.type === "service_account" ? "service_account" : "user"}
        avatarHash={props.avatarHash}
        size="xs"
        class="h-7 w-7 shrink-0"
      />
    </Show>
  );
}

export type MemberPickerProps = {
  guest: boolean;
  chosen: readonly ChosenMember[];
  /** Already in the chat, or the viewer: never offered. */
  excluded: readonly MemberPrincipal[];
  people: ChatDialogStore["people"];
  /** The chat that gains the members; only accounts bound to it, besides standalone and agent accounts, can join. */
  conversationId?: string;
  disabled?: boolean;
  onChange: (chosen: ChosenMember[]) => void;
};

/** What kind of account a chosen service account is, in words: those of Cloud, such as "Agent", or else the chat's own. */
export const accountKindLabel = (
  t: ReturnType<typeof useChatMessages>,
  kind: NonNullable<ChosenMember["serviceAccountKind"]>,
  description?: string,
) => {
  const words = t();
  return kind === "code"
    ? words.codeAccount
    : (description ??
        (kind === "agent" || kind === "standalone"
          ? words.agentAccount
          : kind === "resource_bound"
            ? words.resourceAccount
            : words.delegatedAccount));
};

/**
 * The service accounts a chat may take: active standalone, agent and Code accounts, and an account bound to this
 * very chat. The v1 and the v2 picker offer the same ones.
 */
export const chatAccountFilter =
  (conversationId: string | undefined) =>
  (account: { status: string; kind: string; appId?: string | null; resourceType?: string | null; resourceId?: string | null }) =>
    account.status === "active" &&
    (account.kind === "standalone" ||
      account.kind === "agent" ||
      account.kind === "code" ||
      (account.kind === "resource_bound" &&
        account.appId === "chat" &&
        account.resourceType === "conversation" &&
        conversationId !== undefined &&
        account.resourceId === conversationId));

/** Takes a chosen entry out again; the search gets the focus back, so the next person can be found at once. */
export const removeChosen = (props: MemberPickerProps, member: ChosenMember, field: HTMLElement | undefined) => {
  props.onChange(props.chosen.filter((other) => principalKey(other.principal) !== principalKey(member.principal)));
  field?.querySelector("input")?.focus();
};

/**
 * The search of the people, and for full accounts the directory groups, of a new chat or of an addition. Full accounts
 * search the Cloud directory through the platform picker. Guests cannot search it and cannot add groups, so they
 * choose from the people they already share a chat with, rendered the way the platform picker renders people.
 */
export function MemberSearch(props: MemberPickerProps & { ref?: (element: HTMLDivElement) => void }): JSX.Element {
  const t = useChatMessages();
  const taken = () => [...props.excluded, ...props.chosen.map((member) => member.principal)];
  // A chat takes at most one page of new entries per request.
  const full = () => props.chosen.length >= MEMBER_PAGE_SIZE;
  const choose = (
    principal: MemberPrincipal,
    displayName: string,
    serviceAccountKind?: ChosenMember["serviceAccountKind"],
    serviceAccountDescription?: string,
  ) => {
    if (taken().some((known) => principalKey(known) === principalKey(principal))) return;
    props.onChange([
      ...props.chosen,
      { principal, displayName, ...(serviceAccountKind ? { serviceAccountKind, serviceAccountDescription } : {}) },
    ]);
  };
  return (
    <div ref={props.ref} role="group" aria-label={t().people}>
      <Show
        when={props.guest}
        fallback={
          <PrincipalPicker
            existing={taken()}
            allowServiceAccounts
            serviceAccountFilter={chatAccountFilter(props.conversationId)}
            allowAuthenticated={false}
            disabled={props.disabled || full()}
            onSelect={(principal, display) => {
              if (principal.type === "user" || principal.type === "group" || principal.type === "service_account")
                choose(principal, display.displayName, display.serviceAccountKind, display.serviceAccountDescription);
            }}
          />
        }
      >
        <Combobox
          aria-label={t().addPerson}
          placeholder={t().addPerson}
          description={t().guestPickerDescription}
          disabled={props.disabled || full()}
          fetchData={async (search, signal) => {
            const page = await props.people(search.trim().slice(0, 100), signal);
            const known = new Set(taken().map(principalKey));
            return page.items
              .filter((person) => !known.has(principalKey({ type: "user", userId: person.id })))
              .map((person) => ({ id: person.id, label: person.displayName, icon: "ti-user" }));
          }}
          onSelect={(person) => choose({ type: "user", userId: person.id }, person.label)}
        />
      </Show>
    </div>
  );
}

/** The search and the chosen entries of a new chat or of an addition. */
export default function MemberPicker(props: MemberPickerProps): JSX.Element {
  const t = useChatMessages();
  let field: HTMLDivElement | undefined;
  return (
    <div class="flex flex-col gap-2">
      <MemberSearch {...props} ref={(element) => (field = element)} />
      <Show when={props.chosen.length > 0}>
        <ul class="flex flex-col" aria-label={t().chosenPeople}>
          <For each={props.chosen}>
            {(member) => (
              <li class="chat-member-row">
                <MemberAvatar principal={member.principal} displayName={member.displayName} />
                <span class="min-w-0 flex-1 truncate text-sm">{member.displayName}</span>
                <Show when={member.serviceAccountKind}>
                  {(kind) => (
                    <StatusBadge tone="neutral" variant="text" label={accountKindLabel(t, kind(), member.serviceAccountDescription)} />
                  )}
                </Show>
                <IconButton
                  label={t().removeName({ name: member.displayName })}
                  size="xs"
                  variant="ghost"
                  disabled={props.disabled}
                  onClick={() => removeChosen(props, member, field)}
                >
                  <i class="ti ti-x" aria-hidden="true" />
                </IconButton>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
