import { registerContextAwareCommand } from "@k2b/cloud/browser/commands";
import type { GeoAvailabilityData } from "@k2b/cloud/contracts/geo";
import { mutation } from "@k2b/stdlib/solid";
import {
  Button,
  Chip,
  confirm,
  Dialog,
  type Fact,
  Facts,
  Failed,
  Field,
  Inline,
  Loading,
  Menu,
  Notice,
  Pane,
  RecordHead,
  Section,
  Select,
  Text,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { Contact } from "../../service";
import type { DirectoryContact, Navigation } from "../../service/directory";
import { resolveContactName, safeWebsiteHref } from "../../shared";
import { readErrorMessage } from "./api";
import ContactAddressMap from "./ContactAddressMap";
import ContactNotesSection from "./ContactNotesSection";
import { contactFormMessages } from "./contact-form-messages";
import { saveContactFavorite } from "./contacts-favorites";
import { detailMessages } from "./detail-messages";
import { bankDetails } from "./directory-bank";
import { directoryMessages } from "./directory-messages";

type Portrait = Pick<Contact, "id" | "bookId" | "firstName" | "lastName" | "companyName" | "hasPhoto"> & {
  version?: string;
  updatedAt?: string;
};
export const photoUrl = (c: Portrait) =>
  c.hasPhoto ? `/api/contacts/books/${c.bookId}/contacts/${c.id}/photo?v=${encodeURIComponent(c.version ?? c.updatedAt ?? "")}` : undefined;
const colors = ["#5440a7", "#38567c", "#924736", "#21605b", "#834378", "#945b29"];
export function face(c: Portrait, name: string) {
  return !c.firstName && !c.lastName && c.companyName && !c.hasPhoto
    ? { mark: { icon: "building", color: "#5866a0" } }
    : { avatar: { name, image: photoUrl(c), color: colors[c.id.charCodeAt(c.id.length - 1) % colors.length] } };
}

export default function DirectoryDetail(props: {
  contact: DirectoryContact;
  error?: string;
  onRetry: () => void;
  navigation: Navigation;
  canWrite: boolean;
  onEdit: () => void;
  onClose: () => void;
  onChanged: (contact: Contact | null) => void;
  refresh: () => Promise<void>;
  onAddress: (id: string) => void;
  userId: string;
  availability?: GeoAvailabilityData;
  timeZone: string;
}) {
  const locale = useLocale(),
    toast = useToast();
  const t = () => directoryMessages.resolve([locale()]).t,
    d = () => detailMessages.resolve([locale()]).t,
    f = () => contactFormMessages.resolve([locale()]).t;
  const c = () => props.contact;
  const name = () => resolveContactName(c(), d().unnamedContact);
  const param = () => ({ bookId: c().bookId, contactId: c().id });
  const targetBooks = () =>
    props.navigation.books.filter((b) => b.id !== c().bookId && (b.permission === "write" || b.permission === "admin"));
  const [target, setTarget] = createSignal<string>();
  const [notes, setNotes] = createSignal(true),
    [maps, setMaps] = createSignal(false),
    [comments, setComments] = createSignal(false);
  const [accountIndex, setAccountIndex] = createSignal<number>();
  const accounts = bankDetails(
    props.contact,
    () => accountIndex() !== undefined,
    () => t().bankError,
  );
  createEffect(() => {
    if (!props.canWrite || !targetBooks().length) return;
    onCleanup(
      registerContextAwareCommand({
        scope: "selection",
        id: `contacts.${c().id}.move`,
        title: d().moveToAnotherBook,
        description: d().moveContactDescription({ name: name() }),
        icon: "ti ti-folder",
        action: () => {
          setTarget(targetBooks()[0]!.id);
        },
      }),
    );
  });
  const favorite = mutation.create<void, ReturnType<typeof param> & { favorite: boolean }>({
    mutation: (change, { abortSignal }) => saveContactFavorite(change, abortSignal, d().couldNotUpdateFavorite),
    onSuccess: () => void props.refresh(),
  });
  const remove = mutation.create<void, ReturnType<typeof param>>({
    mutation: async (param, { abortSignal }) => {
      const res = await apiClient.books[":bookId"].contacts[":contactId"].$delete({ param }, { init: { signal: abortSignal } });
      if (!res.ok) throw new Error(await readErrorMessage(res, f().deleteFailed));
    },
    onSuccess: () => props.onChanged(null),
    onError: (error) => {
      toast(error.message, { status: "bad" });
    },
  });
  const duplicate = mutation.create<Contact, ReturnType<typeof param>>({
    mutation: async (param, { abortSignal }) => {
      const response = await apiClient.books[":bookId"].contacts[":contactId"].duplicate.$post(
        { param },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readErrorMessage(response, t().copyFailed));
      return response.json();
    },
    onSuccess: (copy) => {
      toast(t().copyCreated, { status: "ok" });
      props.onChanged(copy);
    },
    onError: (error) => toast(error.message, { status: "bad" }),
  });
  const move = mutation.create<Contact, { param: ReturnType<typeof param>; targetBookId: string }>({
    mutation: async ({ param, targetBookId }, { abortSignal }) => {
      const res = await apiClient.books[":bookId"].contacts[":contactId"].move.$post(
        { param, json: { targetBookId } },
        { init: { signal: abortSignal } },
      );
      if (!res.ok) throw new Error(await readErrorMessage(res, d().moveContactFailed));
      return res.json();
    },
    onSuccess: (contact) => {
      setTarget(undefined);
      props.onChanged(contact);
    },
  });
  const askDelete = async () => {
    const item = param();
    if (
      await confirm({ title: f().deleteContactTitle, description: f().deleteConfirm({ name: name() }), confirm: f().delete, danger: true })
    )
      await remove.mutate(item);
  };
  const menu = () => [
    { label: d().downloadVCard, icon: "download", href: `/api/contacts/books/${c().bookId}/contacts/${c().id}/export.vcf` },
    ...(props.canWrite
      ? [{ label: t().copyContact, icon: "copy", disabled: duplicate.loading(), onClick: () => void duplicate.mutate(param()) }]
      : []),
    ...(props.canWrite && targetBooks().length
      ? [{ label: d().moveToAnotherBook, icon: "folder", onClick: () => setTarget(targetBooks()[0]!.id) }]
      : []),
    ...(props.canWrite
      ? [{ label: f().deleteContactAria, icon: "trash", danger: true, disabled: remove.loading(), onClick: () => void askDelete() }]
      : []),
  ];
  const reach = (): Fact[] => [
    ...c().emails.map(({ email, label }) => ({ label: (c().emails.length > 1 && label) || d().email, value: email, copy: email })),
    ...c().phones.map(({ phone, label }) => ({ label: (c().phones.length > 1 && label) || t().phone, value: phone, copy: phone })),
    ...c().websites.map(({ url, label }) => ({
      label: (c().websites.length > 1 && label) || t().website,
      value: safeWebsiteHref(url) ? <a href={url}>{url.replace(/^https?:\/\//, "")}</a> : url,
      copy: url,
    })),
    ...c().addresses.map((a) => {
      const value = [a.recipientName, a.companyName, a.line1, a.line2, [a.postalCode, a.city].join(" "), a.stateRegion, a.countryCode]
        .filter(Boolean)
        .join(", ");
      return { label: (c().addresses.length > 1 && a.label) || t().address, value, copy: value };
    }),
  ];
  const extra = () =>
    [
      { label: f().department, value: c().department },
      { label: f().vatId, value: c().vatId },
      { label: f().pronouns, value: c().pronouns },
      { label: f().salutation, value: c().salutation },
      { label: f().preferredLanguage, value: c().preferredLanguage },
    ].filter((a) => a.value);
  return (
    <Pane
      detail
      label={name()}
      back={{ label: t().contacts, onClick: props.onClose }}
      head={
        <RecordHead
          name={name()}
          {...face(c(), name())}
          meta={[c().jobTitle, (c().firstName || c().lastName) && c().companyName].filter(Boolean).join(" · ")}
          actions={
            <>
              <Button
                danger={false /* the star goes off, the contact stays */}
                label={c().favorite ? d().removeFromFavorites : d().addToFavorites}
                icon="star"
                variant="ghost"
                pressed={c().favorite}
                mutation={favorite}
                action={() => favorite.mutate({ ...param(), favorite: !c().favorite })}
              />
              <Show when={props.canWrite}>
                <Button icon="pencil" onClick={props.onEdit}>
                  {t().edit}
                </Button>
              </Show>
              <Menu items={menu()} />
              <Button label={t().close} icon="x" closes variant="ghost" onClick={props.onClose} />
            </>
          }
          deeds={
            <>
              <Show when={c().emails[0]}>
                {(e) => (
                  <Button icon="mail" href={`mailto:${e().email}`}>
                    {d().email}
                  </Button>
                )}
              </Show>
              <Show when={c().phones[0]}>
                {(p) => (
                  <Button icon="phone" href={`tel:${p().phone}`}>
                    {d().call}
                  </Button>
                )}
              </Show>
            </>
          }
        />
      }
    >
      <Show when={props.error}>{(message) => <Failed text={message()} onRetry={props.onRetry} />}</Show>
      <Show when={reach().length}>
        <Section title={t().details}>
          <Facts items={reach()} />
        </Section>
      </Show>
      <Section title={t().classification} icon="book-2">
        <Facts
          items={[
            { label: t().book, value: props.navigation.books.find((b) => b.id === c().bookId)?.name },
            ...(c().tags.length
              ? [
                  {
                    label: t().tags,
                    value: (
                      <Inline>
                        <For each={c().tags}>{(tag) => <Chip icon="tag">{tag.name}</Chip>}</For>
                      </Inline>
                    ),
                  },
                ]
              : []),
            ...(c().birthday
              ? [
                  {
                    label: f().birthday,
                    value: new Intl.DateTimeFormat(locale(), { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" }).format(
                      new Date(c().birthday!),
                    ),
                  },
                ]
              : []),
            ...extra(),
          ]}
        />
      </Section>
      <For each={c().bankEndings}>
        {(ending, index) => {
          const open = () => accountIndex() === index();
          return (
            <Section
              title={t().bank}
              icon="building-bank"
              open={open()}
              onOpenChange={(v) => setAccountIndex(v ? index() : undefined)}
              meta={open() ? undefined : "•••• " + ending}
            >
              <Show when={open()}>
                <Show
                  when={accounts.data()?.[index()]}
                  keyed
                  fallback={
                    <Show when={accounts.error()} fallback={<Loading rows={2} />}>
                      {(error) => <Failed text={error().message} onRetry={() => void accounts.refresh()} />}
                    </Show>
                  }
                >
                  {(account) => (
                    <Facts
                      items={[
                        { label: f().accountHolder, value: account.accountHolderName },
                        { label: f().iban, value: account.iban, copy: account.iban, mono: true },
                        ...(account.bankName ? [{ label: t().bankName, value: account.bankName }] : []),
                        ...(account.bic ? [{ label: f().bic, value: account.bic, copy: account.bic }] : []),
                        ...(account.label ? [{ label: f().label, value: account.label }] : []),
                        ...(account.note ? [{ label: f().note, value: account.note }] : []),
                      ]}
                    />
                  )}
                </Show>
              </Show>
            </Section>
          );
        }}
      </For>
      <Show when={c().memo}>
        <Section title={t().notes} icon="notes" open={notes()} onOpenChange={setNotes}>
          <Text>{c().memo}</Text>
        </Section>
      </Show>
      <Show when={c().addresses.length}>
        <Section title={t().map} icon="map" open={maps()} onOpenChange={setMaps}>
          <Show when={maps()}>
            <For each={c().addresses}>
              {(address) => (
                <ContactAddressMap
                  address={address}
                  bookId={c().bookId}
                  contactId={c().id}
                  contactName={name()}
                  availability={props.availability}
                  timeZone={props.timeZone}
                  canEdit={props.canWrite}
                  onEdit={() => props.onAddress(address.id)}
                />
              )}
            </For>
          </Show>
        </Section>
      </Show>
      <Section title={t().comments} icon="messages" open={comments()} onOpenChange={setComments}>
        <Show when={comments()}>
          <ContactNotesSection bookId={c().bookId} contactId={c().id} currentUserId={props.userId} canWrite={props.canWrite} />
        </Show>
      </Section>
      <Show when={target()}>
        {(id) => (
          <Dialog
            open
            title={d().moveToAnotherBook}
            onOpenChange={(open) => {
              if (!open) setTarget(undefined);
            }}
            busy={move.loading()}
            foot={
              <>
                <Button onClick={() => setTarget(undefined)}>{f().cancel}</Button>
                <Button variant="primary" mutation={move} action={() => move.mutate({ param: param(), targetBookId: id() })}>
                  {d().move}
                </Button>
              </>
            }
          >
            <Notice tone="warn">{t().moveWarning}</Notice>
            <Field name="book" label={t().book}>
              <Select options={targetBooks().map((b) => ({ label: b.name, value: b.id }))} value={id()} onChange={setTarget} />
            </Field>
          </Dialog>
        )}
      </Show>
    </Pane>
  );
}
