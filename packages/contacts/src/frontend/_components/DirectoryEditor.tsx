import type { GeoAvailabilityData } from "@k2b/cloud/contracts/geo";
import { img } from "@k2b/stdlib/browser";
import { mutation } from "@k2b/stdlib/solid";
import {
  Band,
  Bar,
  Button,
  DateInput,
  Disclosure,
  Failed,
  Field,
  ImageInput,
  Input,
  Loading,
  Notice,
  Pane,
  Select,
  Text,
  useLocale,
} from "@k2b/ui/v2";
import { createEffect, createSignal, Index, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { apiClient } from "@/api/client";
import type { Contact, CreateContactInput } from "../../service";
import type { DirectoryContact, Navigation } from "../../service/directory";
import { safeTagColor } from "../../shared";
import { readErrorMessage } from "./api";
import { AddressStreetField } from "./ContactUpsertForm.fields";
import {
  buildContactPayload,
  contactToUpsertDraft,
  createContactUpsertDraft,
  editAddressField,
  emptyAddressRow,
  emptyBankAccountRow,
  emptyEmailRow,
  emptyPhoneRow,
  emptyWebsiteRow,
  initialBankAccountRows,
} from "./ContactUpsertForm.model";
import { contactFormErrorMessage, contactFormMessages, contactRowLabels } from "./contact-form-messages";
import { photoUrl } from "./DirectoryDetail";
import { bankDetails } from "./directory-bank";
import { directoryMessages } from "./directory-messages";

export default function DirectoryEditor(props: {
  contact?: DirectoryContact;
  bookId: string;
  navigation: Navigation;
  tag?: string;
  seed: { name?: string; email: string } | null;
  onCancel: () => void;
  onSaved: (contact: Contact) => void;
  availability?: GeoAvailabilityData;
  timeZone: string;
}) {
  const locale = useLocale(),
    t = () => directoryMessages.resolve([locale()]).t,
    f = () => contactFormMessages.resolve([locale()]).t;
  const labels = contactRowLabels(f());
  const contact = props.contact;
  const initial = contact
    ? contactToUpsertDraft(contact, labels)
    : createContactUpsertDraft({ label: props.seed?.name, email: props.seed?.email }, labels);
  if (!contact && props.tag && props.navigation.tags.some((tag) => tag.id === props.tag && tag.bookId === props.bookId))
    initial.tagIds = [props.tag];
  if (contact)
    for (const key of ["addresses", "emails", "phones", "websites"] as const) {
      contact[key].forEach((row, i) => {
        initial[key][i]!.label = row.label ?? "";
      });
    }
  // The legacy draft builder seeds an empty input for each collection. Here a row means actual data
  // or an explicit request to add a value. Keep the email passed through a compose link.
  if (!contact?.emails.length && !props.seed?.email) initial.emails = [];
  if (!contact?.phones.length) initial.phones = [];
  if (!contact?.addresses.length) initial.addresses = [];
  if (!contact?.websites.length) initial.websites = [];
  initial.bankAccounts = [];
  const original = structuredClone(initial);
  const [draft, setDraft] = createStore(initial);
  const [book, setBook] = createSignal(props.bookId);
  const tagChoices = () =>
    props.navigation.tags
      .filter((tag) => tag.bookId === book())
      .map((tag) => ({ label: tag.name, value: tag.id, color: safeTagColor(tag.color) }));
  const [photo, setPhoto] = createSignal<string | null>();
  const [reading, setReading] = createSignal(false);
  const [memo, setMemo] = createSignal(contact?.memo ?? "");
  const [more, setMore] = createSignal(!!props.seed?.name);
  const [bank, setBank] = createSignal(false);
  const [requested, setRequested] = createSignal(false);
  const accounts = bankDetails(contact, requested, () => t().bankError);
  createEffect(() => {
    const rows = accounts.data();
    if (!contact || !rows) return;
    original.bankAccounts = initialBankAccountRows({ ...contact, bankAccounts: rows }, { ...labels, bank: "" });
    setDraft("bankAccounts", structuredClone(original.bankAccounts));
  });
  const [error, setError] = createSignal("");
  const save = mutation.create<Contact, { bookId: string; payload: CreateContactInput }>({
    mutation: async ({ bookId, payload }, { abortSignal }) => {
      const options = { init: { signal: abortSignal } };
      const response = contact
        ? await apiClient.books[":bookId"].contacts[":contactId"].$patch(
            { param: { bookId, contactId: contact.id }, json: { ...payload, expectedUpdatedAt: contact.updatedAt } },
            options,
          )
        : await apiClient.books[":bookId"].contacts.$post({ param: { bookId }, json: payload }, options);
      if (!response.ok) throw new Error(await readErrorMessage(response, contact ? f().updateFailed : f().createFailed));
      return response.json();
    },
    onSuccess: props.onSaved,
  });
  let form: HTMLFormElement | undefined;
  const submit = () => {
    // DateInput retains the last valid value until the typed date is valid.
    if (!form?.reportValidity()) return;
    setError("");
    if (![draft.firstName, draft.lastName, draft.companyName, draft.label].some((s) => s.trim()) && !contact) {
      setError(t().missing);
      return;
    }
    try {
      const payload = buildContactPayload(draft);
      // No implicit reparenting. Untouched collections retain their child IDs, labels, geocodes and timestamps.
      delete payload.parentContactId;
      if (contact) {
        for (const key of [
          "firstName",
          "lastName",
          "jobTitle",
          "companyName",
          "label",
          "birthday",
          "department",
          "vatId",
          "salutation",
          "pronouns",
          "preferredLanguage",
          "tagIds",
          "addresses",
          "bankAccounts",
          "phones",
          "emails",
          "websites",
        ] as const) {
          if (JSON.stringify(original[key]) === JSON.stringify(draft[key])) delete payload[key];
        }
      }
      if (photo() !== undefined) payload.photo = photo();
      if (memo() !== (contact?.memo ?? "")) payload.memo = memo().trim() || null;
      void save.mutate({ bookId: book(), payload });
    } catch (e) {
      setError(contactFormErrorMessage(e, f(), f().prepareFailed));
    }
  };
  const title = () => (contact ? t().editTitle : f().newContactTitle);
  const field = (name: string, label: string, value: () => string, set: (v: string) => void) => (
    <Field name={name} label={label}>
      <Input value={value()} onInput={set} disabled={save.loading()} autofocus={name === "firstName"} />
    </Field>
  );
  const text = (
    key:
      | "firstName"
      | "lastName"
      | "companyName"
      | "jobTitle"
      | "label"
      | "department"
      | "vatId"
      | "preferredLanguage"
      | "pronouns"
      | "salutation",
    label: string,
  ) =>
    field(
      key,
      label,
      () => draft[key],
      (v) => setDraft(key, v),
    );
  const website = (i: number) =>
    field(
      "websites" + i,
      t().website,
      () => draft.websites[i]!.url,
      (v) => setDraft("websites", i, "url", v),
    );
  const point = (key: "emails" | "phones" | "websites", label: string, add: string, remove: string) => (
    <>
      <Index each={draft[key]}>
        {(row, i) => (
          <Field.Row
            end={
              <Button
                danger
                label={remove}
                icon="trash"
                variant="ghost"
                onClick={() => {
                  if (key === "emails") setDraft("emails", (rows) => rows.filter((_, index) => index !== i));
                  else if (key === "phones") setDraft("phones", (rows) => rows.filter((_, index) => index !== i));
                  else setDraft("websites", (rows) => rows.filter((_, index) => index !== i));
                }}
              />
            }
          >
            {key === "emails"
              ? field(
                  key + i,
                  label,
                  () => draft.emails[i]!.email,
                  (v) => setDraft("emails", i, "email", v),
                )
              : key === "phones"
                ? field(
                    key + i,
                    label,
                    () => draft.phones[i]!.phone,
                    (v) => setDraft("phones", i, "phone", v),
                  )
                : website(i)}
            <Show when={more() || i > 0 || !!row().label}>
              {field(
                key + "-label-" + i,
                f().label,
                () => row().label,
                (v) => setDraft(key, i, "label", v),
              )}
            </Show>
          </Field.Row>
        )}
      </Index>

      <Button
        icon="plus"
        variant="ghost"
        onClick={() => {
          if (key === "emails") setDraft("emails", (rows) => [...rows, emptyEmailRow(labels)]);
          if (key === "phones") setDraft("phones", (rows) => [...rows, emptyPhoneRow(labels)]);
          if (key === "websites") setDraft("websites", (rows) => [...rows, emptyWebsiteRow(labels)]);
        }}
      >
        {add}
      </Button>
    </>
  );
  const addresses = () => (
    <Index each={draft.addresses}>
      {(row, i) => {
        const [expanded, setExpanded] = createSignal(false);
        const address = (
          key: "line2" | "label" | "recipientName" | "companyName" | "postalCode" | "city" | "countryCode" | "stateRegion",
          label: string,
        ) =>
          field(
            "address-" + i + key,
            label,
            () => row()[key],
            (v) => setDraft("addresses", i, editAddressField(row(), key, v)),
          );
        return (
          <>
            <Show
              when={expanded() || more()}
              fallback={
                <Field name={"address-" + i} label={t().address}>
                  <Input
                    value={row().line1}
                    onInput={(v) => setDraft("addresses", i, editAddressField(row(), "line1", v))}
                    end={<Button icon="pencil" label={f().addressLine1} variant="ghost" onClick={() => setExpanded(true)} />}
                  />
                </Field>
              }
            >
              <Field.Row>
                <AddressStreetField row={row()} setRow={(value) => setDraft("addresses", i, value)} geoAvailability={props.availability} />
              </Field.Row>
            </Show>
            <Show when={expanded() || more() || row().line1 !== original.addresses[i]?.line1}>
              <Field.Row>
                {address("postalCode", f().postalCode)}
                {address("city", f().city)}
                {address("countryCode", f().countryCode)}
              </Field.Row>
            </Show>
            <Show when={more()}>
              <Field.Row>
                {address("line2", f().addressLine2)}
                {address("stateRegion", f().stateRegion)}
              </Field.Row>
              <Field.Row>
                {address("label", f().label)}
                {address("recipientName", f().recipient)}
                {address("companyName", f().company)}
              </Field.Row>
              <Button
                danger
                icon="trash"
                variant="ghost"
                onClick={() => setDraft("addresses", (rows) => rows.filter((_, index) => index !== i))}
              >
                {f().removeAddress}
              </Button>
            </Show>
          </>
        );
      }}
    </Index>
  );
  return (
    <Pane
      detail
      label={title()}
      back={{
        label: f().cancel,
        onClick: () => {
          if (!save.loading()) props.onCancel();
        },
      }}
      head={<Bar start={<Text type="lead">{title()}</Text>} />}
      footFixed
      foot={
        <>
          <Button disabled={save.loading()} onClick={props.onCancel}>
            {f().cancel}
          </Button>
          <Button variant="primary" icon="check" disabled={reading()} mutation={save} action={submit}>
            {f().save}
          </Button>
        </>
      }
    >
      <form ref={form} onSubmit={(event) => event.preventDefault()}>
        <Band>
          <Show when={error()}>{(message) => <Notice tone="warn">{message()}</Notice>}</Show>
          <Field name="photo" label={t().photo} hint={t().photoHint}>
            <ImageInput
              round
              value={photo() === undefined && contact ? photoUrl(contact) : photo()}
              onChange={setPhoto}
              disabled={save.loading() || reading()}
              accept="image/png,image/jpeg,image/webp"
              transform={async (file) => {
                setReading(true);
                try {
                  return await img.presets.avatar(file);
                } finally {
                  setReading(false);
                }
              }}
            />
          </Field>
          <Field.Row>
            {text("firstName", f().firstName)}
            {text("lastName", f().lastName)}
          </Field.Row>
          <Field.Row>
            {text("companyName", t().company)}
            {text("jobTitle", t().job)}
          </Field.Row>
          {point("emails", labels.email, f().addEmail, f().removeEmail)}
          {point("phones", t().phone, f().addPhone, f().removePhone)}
          {addresses()}
          <Show when={more() || !draft.addresses.length}>
            <Button variant="ghost" icon="plus" onClick={() => setDraft("addresses", (rows) => [...rows, emptyAddressRow(labels)])}>
              {f().addAddress}
            </Button>
          </Show>
          {point("websites", t().website, f().addWebsite, f().removeWebsite)}
          <Field.Row>
            <Field name="birthday" label={f().birthday}>
              <DateInput timeZone={props.timeZone} value={draft.birthday} onInput={(v) => setDraft("birthday", v)} />
            </Field>
          </Field.Row>
          <Field.Row>
            <Field name="book" label={t().book}>
              <Select
                disabled={!!contact || save.loading()}
                options={props.navigation.books
                  .filter((b) => b.permission === "write" || b.permission === "admin")
                  .map((b) => ({ label: b.name, value: b.id }))}
                value={book()}
                onChange={(id) => {
                  setBook(id);
                  setDraft("tagIds", []);
                }}
              />
            </Field>
            <Field name="tags" label={t().tags}>
              <Select
                multiple
                search
                placeholder={t().findTag}
                noResults={tagChoices().length ? t().noTagFound : t().noTagsInBook}
                options={tagChoices()}
                value={draft.tagIds}
                onChange={(v) => setDraft("tagIds", v)}
              />
            </Field>
          </Field.Row>
          <Field name="memo" label={t().notes}>
            <Input multiline maxLength={4000} rows={2} value={memo()} onInput={setMemo} />
          </Field>
        </Band>
      </form>
      <Disclosure
        inline
        title={t().bank}
        open={bank()}
        onOpenChange={(open) => {
          if (open) setRequested(true);
          setBank(open);
        }}
      >
        <Band>
          <Show
            when={!contact?.bankEndings.length || accounts.data()}
            fallback={
              <Show when={accounts.error()} fallback={<Loading rows={2} />}>
                {(error) => <Failed text={error().message} onRetry={() => void accounts.refresh()} />}
              </Show>
            }
          >
            <Index each={draft.bankAccounts}>
              {(row, i) => {
                const account = (key: keyof ReturnType<typeof emptyBankAccountRow>, label: string) =>
                  field(
                    "bank-" + i + key,
                    label,
                    () => row()[key],
                    (v) => setDraft("bankAccounts", i, key, v),
                  );
                return (
                  <>
                    {account("accountHolderName", f().accountHolder)}
                    {account("iban", f().iban)}
                    <Field.Row>
                      {account("bankName", t().bankName)}
                      {account("bic", f().bic)}
                    </Field.Row>
                    <Field.Row>
                      {account("label", f().label)}
                      {account("note", f().note)}
                    </Field.Row>
                    <Button
                      danger
                      variant="ghost"
                      icon="trash"
                      onClick={() => setDraft("bankAccounts", (rows) => rows.filter((_, index) => index !== i))}
                    >
                      {f().removeBankDetails}
                    </Button>
                  </>
                );
              }}
            </Index>
            <Button variant="ghost" icon="plus" onClick={() => setDraft("bankAccounts", (rows) => [...rows, emptyBankAccountRow(labels)])}>
              {f().addBankDetails}
            </Button>
          </Show>
        </Band>
      </Disclosure>
      <Disclosure inline title={t().other} open={more()} onOpenChange={setMore}>
        <Band>
          <Field.Row>
            {text("label", f().nickname)}
            {text("department", f().department)}
          </Field.Row>
          <Field.Row>
            {text("vatId", f().vatId)}
            {text("preferredLanguage", f().preferredLanguage)}
          </Field.Row>
          <Field.Row>
            {text("pronouns", f().pronouns)}
            {text("salutation", f().salutation)}
          </Field.Row>
        </Band>
      </Disclosure>
    </Pane>
  );
}
