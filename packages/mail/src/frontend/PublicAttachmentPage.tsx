import { MinimalLayout, type MinimalLayoutProps } from "@k2b/cloud/ssr";
import { Bar, Button, Canvas, Field, Input, Mark, Pane, Text, Workspace } from "@k2b/ui/v2";
import { type AttachmentFile, AttachmentReady, AttachmentStop, AttachmentUnlock } from "./public-attachment.port";
import { publicAttachmentMessages } from "./public-attachment-messages";

/** What the visitor of an attachment link sees: the password, the unlocked download, or why the link cannot be used. */
export type PublicAttachmentState =
  | { kind: "unlock"; error?: string }
  | { kind: "ready"; filename: string | null; byteLength: number; downloadHref: string }
  | { kind: "gone" }
  | { kind: "limited" };

type PublicAttachmentPageProps = {
  c: MinimalLayoutProps["c"];
  locale: string;
  state: PublicAttachmentState;
};

const formatBytes = (value: number, locale: string): string => {
  if (value < 1024) return `${new Intl.NumberFormat(locale).format(value)} B`;
  if (value < 1024 * 1024) return `${new Intl.NumberFormat(locale).format(Math.ceil(value / 1024))} KB`;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value / (1024 * 1024))} MB`;
};

/** The sign of an attachment's kind in its colour, as the mockup draws it (a PDF red, a picture green). */
const signOf = (filename: string): { icon: string; color: string } => {
  const name = filename.toLowerCase();
  if (name.endsWith(".pdf")) return { icon: "file-type-pdf", color: "#dc2626" };
  if (/\.(png|jpe?g|gif|webp|heic|avif)$/.test(name)) return { icon: "photo", color: "#059669" };
  if (/\.(zip|7z|rar|tar|gz)$/.test(name)) return { icon: "file-zip", color: "#a16207" };
  return { icon: "file", color: "#71717a" };
};

/** The installation that shares the link: its configured name from the request's settings snapshot, "Cloud" without one. */
const installationName = (settings: unknown): string => {
  const app = settings && typeof settings === "object" && "app" in settings ? settings.app : undefined;
  const name = app && typeof app === "object" && "name" in app && typeof app.name === "string" ? app.name.trim() : "";
  return name || "Cloud";
};

/**
 * The visitor page of a mail attachment link (Empfang, cloud-dev/core-besucherseiten-v2 motifs 24 and 25): before a
 * protected attachment downloads, the password as a plain form that works without JavaScript (a wrong one comes back at
 * the field; a protected link never names its file before it is unlocked); once unlocked, the file with its download,
 * which starts by itself; and a page of its own when the link no longer works or was tried too often.
 *
 * The frame around the task is today's visitor frame; it gives way to the shared Empfang frame of `@k2b/cloud` once
 * that lands, and the task (`public-attachment.port.tsx`) stays as it is.
 */
export default function PublicAttachmentPage(props: PublicAttachmentPageProps) {
  const t = publicAttachmentMessages.resolve([props.locale]).t;
  const org = installationName(props.c.get("settings"));
  const state = props.state;
  const title =
    state.kind === "ready"
      ? (state.filename ?? t.attachment)
      : state.kind === "gone"
        ? t.goneTitle
        : state.kind === "limited"
          ? t.limitedTitle
          : t.attachment;
  const locked: AttachmentFile = { icon: "lock", name: t.attachment, meta: t.fromMail };
  const task = () => {
    if (state.kind === "gone") return <AttachmentStop icon="link-off" title={t.goneTitle} text={t.goneText} />;
    if (state.kind === "limited") return <AttachmentStop icon="clock-pause" title={t.limitedTitle} text={t.limitedText} />;
    if (state.kind === "ready") {
      const name = state.filename ?? t.attachment;
      const file: AttachmentFile = {
        ...signOf(name),
        name,
        meta: state.byteLength > 0 ? `${formatBytes(state.byteLength, props.locale)} · ${t.fromMail}` : t.fromMail,
      };
      return (
        <AttachmentReady
          file={file}
          done={t.ready}
          download={
            <Button variant="primary" icon="download" href={state.downloadHref}>
              {t.download}
            </Button>
          }
          hint={t.readyHint}
        />
      );
    }
    return (
      <AttachmentUnlock
        file={locked}
        lede={t.instructions}
        field={
          <Field label={t.password} name="password" error={state.error} required>
            {/* k2b-ui gap: v2 Input has no autofocus; the field is the first stop after the top bar. */}
            <Input type="password" icon="lock" autocomplete="current-password" maxLength={256} spellcheck={false} autocapitalize="off" />
          </Field>
        }
        submit={
          <Button type="submit" variant="primary" icon="lock-open">
            {t.unlock}
          </Button>
        }
      />
    );
  };

  return (
    <MinimalLayout c={props.c} ui="v2" measure="task">
      <Workspace
        head={
          <Bar
            start={
              <>
                <Mark icon="cloud" image="/branding/logo" />
                <Text weight="medium">{org}</Text>
              </>
            }
          />
        }
      >
        <Pane label={title}>
          <Canvas label={title}>
            <div class="mp-col">{task()}</div>
          </Canvas>
        </Pane>
      </Workspace>
    </MinimalLayout>
  );
}
