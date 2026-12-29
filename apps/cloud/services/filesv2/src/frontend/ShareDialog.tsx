import { mutation } from "@k2b/stdlib/solid";
import { toast } from "@k2b/ui";
import { Button, Check, Choice, Dialog, Facts, Field, Input, openDialog, Picture, Select, Text } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { apiClient } from "../api/client";
import type { FileEntry, ShareView } from "../contracts";
import { apiFailure, FilesApiError } from "./file-preview";
import { useShareMessages } from "./share-messages";

const VALIDITIES = ["1d", "7d", "30d", "90d", "unlimited"] as const;
type Validity = (typeof VALIDITIES)[number];
type Kind = "download" | "inbox";
type Problem = { at: "password" | "file" | "total" | "foot"; text: string };

const MIB = 1024 * 1024;
const PASSWORD_MIN = 8;
/** A limit in whole bytes, as the server takes it: 1.1 MiB is no whole number of them. */
const bytes = (mib: string) => Math.max(1, Math.round(Number(mib) * MIB));

type ShareRequest = {
  baseId: string;
  /** What the link is for; one folder offers both directions, anything else is only downloaded. */
  entries: readonly Pick<FileEntry, "path" | "directory" | "actions">[];
  defaultTitle: string;
};

/** Makes a public link for entries of one storage and shows it once. Answers with the new share, or null without one. */
export const openShareDialog = (request: ShareRequest) =>
  openDialog<ShareView | null>((close) => <ShareDialog {...request} close={close} />);

function ShareDialog(props: ShareRequest & { close: (value: ShareView | null) => void }) {
  const t = useShareMessages();
  // the entries of the call, which stay the same while the dialog is open
  const only = props.entries.length === 1 ? props.entries[0] : undefined;
  const folder = only?.directory ? only : undefined;
  const uploads = folder !== undefined && folder.actions?.write !== false;
  const [kind, setKind] = createSignal<Kind>("download");
  const [title, setTitle] = createSignal(props.defaultTitle);
  const [note, setNote] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [validity, setValidity] = createSignal<Validity>("30d");
  const [fileLimit, setFileLimit] = createSignal("100");
  const [totalLimit, setTotalLimit] = createSignal("1024");
  const [showNames, setShowNames] = createSignal(false);
  const [problem, setProblem] = createSignal<Problem>();
  const [created, setCreated] = createSignal<ShareView>();
  const fields: Partial<Record<Problem["at"] | "title", HTMLElement>> = {};
  const problemAt = (at: Problem["at"]) => {
    const current = problem();
    return current?.at === at ? current.text : undefined;
  };
  /** A changed field takes its error away, and an answer of the server that no longer fits. */
  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      setProblem(undefined);
      set(value);
    };
  const refuse = (next: Problem) => {
    setProblem(next);
    fields[next.at]?.focus();
  };
  const heading = () => {
    if (created()) return t().created;
    if (folder) return t().folderTitle;
    return only ? t().fileTitle : t().entriesTitle({ count: props.entries.length });
  };
  const limitError = (value: string) => {
    if (!(Number(value) > 0)) return t().numberMissing;
    return Number.isSafeInteger(bytes(value)) ? undefined : t().numberTooLarge;
  };
  /** The first thing the server would refuse, at its field. */
  const mistake = (): Problem | undefined => {
    if (password() && password().length < PASSWORD_MIN) return { at: "password", text: t().passwordShort };
    if (kind() === "download") return undefined;
    const file = limitError(fileLimit());
    if (file) return { at: "file", text: file };
    const total = limitError(totalLimit()) ?? (bytes(totalLimit()) < bytes(fileLimit()) ? t().totalTooSmall : undefined);
    return total ? { at: "total", text: total } : undefined;
  };
  const refusal = (error: unknown): Problem => {
    if (!(error instanceof FilesApiError)) return { at: "foot", text: t().failed };
    if (error.code === "inbox_invalid_limits") return { at: "total", text: t().totalTooSmall };
    if (error.code === "forbidden") return { at: "foot", text: t().forbidden };
    return { at: "foot", text: t().failedBecause(error.message) };
  };
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      return true;
    } catch {
      return false;
    }
  };
  const creation = mutation.create({
    mutation: async () => {
      const inbox = kind() === "inbox";
      const response = await apiClient.bases[":baseId"].shares.$post({
        param: { baseId: props.baseId },
        json: {
          kind: kind(),
          paths: inbox ? [] : props.entries.map((entry) => entry.path),
          folder: inbox && folder ? folder.path : "",
          title: title().trim(),
          publicNote: note().trim() || undefined,
          expiresIn: validity(),
          // the limits and the names belong to uploads; what was set for them does not travel with a download
          maxFileSize: inbox ? bytes(fileLimit()) : 100 * MIB,
          maxTotalSize: inbox ? bytes(totalLimit()) : 1024 * MIB,
          showUploadNames: inbox && showNames(),
          password: password() || undefined,
        },
      });
      if (!response.ok) await apiFailure(response, t().failed);
      return response.json();
    },
    onSuccess: async (share) => {
      const dialog = fields.title?.closest('[role="dialog"]');
      setCreated(share);
      setPassword("");
      // what had the focus is gone with the form: the last button copies the link, or closes when there is none
      queueMicrotask(() => [...(dialog?.querySelectorAll<HTMLElement>('[data-slot="foot"] button') ?? [])].at(-1)?.focus());
      // without the clipboard the dialog says enough: a toast would cover the button that copies on a phone
      if (share.url && (await copy(share.url))) toast.success(t().copied);
    },
    onError: (error) => refuse(refusal(error)),
  });
  const busy = creation.loading;
  const submit = () => {
    if (!title().trim() || busy() || created()) return;
    const wrong = mistake();
    if (wrong) return refuse(wrong);
    setProblem(undefined);
    void creation.mutate(undefined);
  };
  const copyAgain = async (url: string) => {
    if (await copy(url)) toast.success(t().copied);
    else toast.error(t().copyFailed, { title: t().copyFailedTitle });
  };
  const close = () => {
    if (!busy()) props.close(created() ?? null);
  };
  const status = () => {
    if (created()) return undefined;
    const failed = problemAt("foot");
    if (failed) return <Text tone="bad">{failed}</Text>;
    return kind() === "inbox" ? t().neverReplaces : undefined;
  };
  const validities = () => [
    { value: "1d", label: t().oneDay },
    { value: "7d", label: t().sevenDays },
    { value: "30d", label: t().thirtyDays },
    { value: "90d", label: t().ninetyDays },
    { value: "unlimited", label: t().noExpiry },
  ];
  const next = () => (
    <Text>
      <Text weight="strong">{t().next}</Text>
      <br />
      {folder ? t().nextFolder : only ? t().nextFile : t().nextEntries}
    </Text>
  );
  const form = () => (
    <form
      id="filesv2-share"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        // Enter on a card goes on to the form; in a field it creates the link, as it did before
        if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement) || event.target.type !== "radio") return;
        event.preventDefault();
        fields.title?.focus();
      }}
    >
      <Show when={uploads}>
        {/* the title says it already, so the question is only heard */}
        <Field>
          <Choice
            name="share-kind"
            label={t().question}
            cards
            value={kind()}
            onChange={edit((value: string) => setKind(value === "inbox" ? "inbox" : "download"))}
            options={[
              {
                value: "download",
                label: t().download,
                meta: t().downloadMeta,
                picture: (
                  <>
                    <Picture.Sign icon="folder" color="var(--k2-app)" />
                    <Picture.Arrow from="left">
                      <Picture.Sheet />
                    </Picture.Arrow>
                    <Picture.Faces />
                  </>
                ),
              },
              {
                value: "inbox",
                label: t().upload,
                meta: showNames() ? t().uploadNamesMeta : t().uploadMeta,
                reserve: showNames() ? t().uploadMeta : t().uploadNamesMeta,
                picture: (
                  <>
                    <Picture.Sign icon="folder" color="var(--k2-app)" />
                    <Picture.Arrow from="right">
                      <Picture.Sheet />
                    </Picture.Arrow>
                    <Picture.Faces />
                  </>
                ),
              },
            ]}
          />
        </Field>
      </Show>
      <Field.Row>
        <Field label={t().name} hint={t().seenByAll} required>
          <Input
            ref={(element) => {
              fields.title = element;
            }}
            value={title()}
            onInput={edit(setTitle)}
            maxLength={200}
          />
        </Field>
        <Field label={t().validity}>
          <Select
            options={validities()}
            value={validity()}
            onChange={edit((value: string) => setValidity(VALIDITIES.find((each) => each === value) ?? "30d"))}
          />
        </Field>
      </Field.Row>
      <Field.Row>
        <Field label={t().password} optional={t().optional} hint={t().passwordHint} error={problemAt("password")}>
          <Input
            type="password"
            ref={(element) => {
              fields.password = element;
            }}
            value={password()}
            onInput={edit(setPassword)}
            maxLength={256}
            autocomplete="new-password"
          />
        </Field>
        <Field label={t().note} optional={t().optional} hint={t().seenByAll}>
          <Input multiline rows={1} still value={note()} onInput={edit(setNote)} maxLength={500} />
        </Field>
      </Field.Row>
      <Show when={uploads} fallback={next()}>
        <Field.Swap
          shown={kind()}
          versions={{
            download: next(),
            inbox: (
              <>
                <Field.Row pair>
                  <Field label={t().fileLimit} optional="MiB" error={problemAt("file")}>
                    <Input
                      type="number"
                      min={1}
                      ref={(element) => {
                        fields.file = element;
                      }}
                      value={fileLimit()}
                      onInput={edit(setFileLimit)}
                    />
                  </Field>
                  <Field label={t().totalLimit} optional="MiB" hint={t().totalHint} error={problemAt("total")}>
                    <Input
                      type="number"
                      min={1}
                      ref={(element) => {
                        fields.total = element;
                      }}
                      value={totalLimit()}
                      onInput={edit(setTotalLimit)}
                    />
                  </Field>
                </Field.Row>
                <Check label={t().showNames} checked={showNames()} onChange={edit(setShowNames)} />
              </>
            ),
          }}
        />
      </Show>
    </form>
  );
  return (
    <Dialog
      title={heading()}
      wide={!created()}
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      // the answer carries the link once: until it is here, nothing closes the dialog
      busy={busy()}
      firstFocus={() => fields.title}
      status={status()}
      foot={
        <Show
          when={created()}
          fallback={
            <>
              <Button disabled={busy()} onClick={close}>
                {t().cancel}
              </Button>
              <Button variant="primary" icon="link" type="submit" form="filesv2-share" busy={busy()} disabled={!title().trim()}>
                {t().create}
              </Button>
            </>
          }
        >
          {(share) => (
            <>
              <Button onClick={close}>{t().close}</Button>
              <Show when={share().url}>
                {(url) => (
                  <>
                    <Button icon="external-link" onClick={() => window.open(url(), "_blank", "noopener")}>
                      {t().open}
                    </Button>
                    <Button variant="primary" icon="copy" onClick={() => void copyAgain(url())}>
                      {t().copy}
                    </Button>
                  </>
                )}
              </Show>
            </>
          )}
        </Show>
      }
    >
      <Show when={created()} fallback={form()}>
        {(share) => (
          <Show when={share().url} fallback={<Text tone="warn">{t().missing}</Text>}>
            {(url) => (
              <>
                <Text>{t().once}</Text>
                <Facts items={[{ label: t().link, value: url(), mono: true }]} />
                <Show when={share().passwordProtected}>
                  <Text icon="lock">{t().protected}</Text>
                </Show>
                <Text muted>{t().manage}</Text>
              </>
            )}
          </Show>
        )}
      </Show>
    </Dialog>
  );
}
