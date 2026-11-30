import { MinimalLayout, type MinimalLayoutProps } from "@k2b/cloud/ssr";
import { Bar, Button, Canvas, Field, Inline, Input, Mark, Pane, Workspace } from "@k2b/ui/v2";
import { publicAttachmentMessages } from "./public-attachment-messages";

type PublicAttachmentUnlockPageProps = {
  byteLength: number;
  c: MinimalLayoutProps["c"];
  error?: string;
  filename: string | null;
  locale: string;
};

const formatBytes = (value: number, locale: string): string => {
  if (value < 1024) return `${new Intl.NumberFormat(locale).format(value)} B`;
  if (value < 1024 * 1024) return `${new Intl.NumberFormat(locale).format(Math.ceil(value / 1024))} KB`;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value / (1024 * 1024))} MB`;
};

/** The installation that shares the link: its configured name from the request's settings snapshot, "Cloud" without one. */
const installationName = (settings: unknown): string => {
  const app = settings && typeof settings === "object" && "app" in settings ? settings.app : undefined;
  const name = app && typeof app === "object" && "name" in app && typeof app.name === "string" ? app.name.trim() : "";
  return name || "Cloud";
};

/**
 * The page a visitor sees before a password-protected attachment downloads (ported from the visitor frame of
 * cloud-dev/w4-grids-home v3, `p-pubform`, in `styles/public-unlock.port.css`): who shares it at the top, then the
 * attachment with its sign and one sentence, the password and the one action across the column, in the measure of
 * one task. It is a plain form: it unlocks
 * without JavaScript, and a wrong password comes back at the field. A protected link never names its file here.
 */
export default function PublicAttachmentUnlockPage(props: PublicAttachmentUnlockPageProps) {
  const t = publicAttachmentMessages.resolve([props.locale]).t;
  const title = props.filename || t.attachment;
  const org = installationName(props.c.get("settings"));

  return (
    <MinimalLayout c={props.c} ui="v2" measure="task">
      <Workspace
        head={
          <Bar
            start={
              <Inline>
                <Mark icon="cloud" image="/branding/logo" />
                <span class="mp-pub-org">{org}</span>
                <span class="mp-pub-via">{t.sharedThrough}</span>
              </Inline>
            }
          />
        }
      >
        <Pane label={title}>
          <Canvas label={title}>
            <div class="mp-pub">
              <section class="mp-pub-col" aria-labelledby="attachment-unlock-title">
                <header class="mp-pub-head">
                  <span class="mp-pub-mark" aria-hidden="true">
                    <i class="ti ti-lock" />
                  </span>
                  <div>
                    <h1 id="attachment-unlock-title">{title}</h1>
                    <p>
                      {props.byteLength > 0 ? `${formatBytes(props.byteLength, props.locale)} · ` : ""}
                      {t.instructions}
                    </p>
                  </div>
                </header>
                <form method="post" class="mp-pub-form">
                  <Field label={t.password} name="password" error={props.error} required>
                    {/* k2b-ui gap: v2 Input has no autofocus; the field is the first stop after the top bar. */}
                    <Input type="password" autocomplete="current-password" maxLength={256} spellcheck={false} autocapitalize="off" />
                  </Field>
                  <div class="mp-pub-foot">
                    <Button type="submit" variant="primary" icon="lock-open">
                      {t.unlock}
                    </Button>
                    <span class="mp-pub-note">{t.afterUnlock}</span>
                  </div>
                </form>
              </section>
            </div>
          </Canvas>
        </Pane>
      </Workspace>
    </MinimalLayout>
  );
}
