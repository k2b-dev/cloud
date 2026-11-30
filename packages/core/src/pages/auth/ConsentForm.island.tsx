import { signOutBrowserSession } from "@k2b/cloud/browser/session";
import { apiClient } from "@k2b/cloud/clients/core";
import { useLocale } from "@k2b/ui";
import { Button, Check, Mark, Notice } from "@k2b/ui/v2";
import { createSignal, createUniqueId, Show } from "solid-js";
import { VisitAction, VisitDocs, VisitGap, VisitQuiet, VisitTask } from "../visitor.port";
import { authMessages } from "./messages";

/** A document to agree to: which one, where it opens, and its quiet line (how long it reads, or where it lives). */
export type ConsentDocument = { kind: "terms" | "privacy"; href: string; meta: string };

const documentMark = { terms: { icon: "file-text", color: "#2563eb" }, privacy: { icon: "shield-lock", color: "#0d9488" } } as const;

/** The first-use consent: the documents to read, one box to agree, and the way out that signs out. */
export default function ConsentForm(props: { userId: string; version: string; redirectTo: string; documents: readonly ConsentDocument[] }) {
  const locale = useLocale();
  const t = () => authMessages.resolve([locale()]).t;
  const [accepted, setAccepted] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [stale, setStale] = createSignal(false);
  const submit = async (accept: boolean) => {
    if (busy() || (accept && (!accepted() || stale()))) return;
    setBusy(true);
    setError(undefined);
    try {
      if (!accept) {
        await signOutBrowserSession(props.userId, t().consentFailed);
        window.location.assign("/auth/login?signedOut=1");
        return;
      }
      // Authentication and consent middleware also return 401/409 before the handler.
      const response: Pick<Response, "ok" | "status"> = await apiClient.auth["legal-consent"].$post({
        json: { accepted: true, version: props.version },
      });
      if (!response.ok) {
        if (response.status === 409) {
          setStale(true);
          throw new Error(t().consentChanged);
        }
        if (response.status === 401) {
          window.location.assign(`/auth/login?${new URLSearchParams({ redirectTo: props.redirectTo })}`);
          return;
        }
        throw new Error(t().consentFailed);
      }
      window.location.assign(accept ? props.redirectTo : "/auth/login");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t().consentFailed);
      setBusy(false);
    }
  };
  // the form stands apart and hidden; its fields and buttons name it, so no form box stands in the column
  const formId = createUniqueId();
  return (
    <VisitTask title={t().consentTitle} lede={t().consentDescription}>
      {/* The nightly, release and Chat smokes read the pending version from this attribute. */}
      <form
        id={formId}
        hidden
        data-legal-version={props.version}
        onSubmit={(event) => {
          event.preventDefault();
          void submit(true);
        }}
      />
      <VisitDocs
        docs={props.documents.map((document) => ({
          mark: <Mark icon={documentMark[document.kind].icon} color={documentMark[document.kind].color} />,
          name: document.kind === "terms" ? t().terms : t().privacy,
          meta: document.meta,
          href: document.href,
        }))}
      />
      <VisitGap small>
        <Check
          checked={accepted()}
          onChange={setAccepted}
          disabled={busy() || stale()}
          label={`${t().termsPrefix} ${t().terms} ${t().consentPrivacyJoin} ${t().privacy}${t().consentPrivacyEnd}`}
        />
      </VisitGap>
      <Show when={error()}>
        {(message) => (
          <VisitGap small>
            <Notice
              tone="bad"
              inset
              actions={stale() ? [{ label: t().consentReload, icon: "refresh", onClick: () => window.location.reload() }] : undefined}
            >
              {message()}
            </Notice>
          </VisitGap>
        )}
      </Show>
      <VisitAction>
        <Button variant="primary" type="submit" form={formId} busy={busy()} disabled={!accepted() || stale()}>
          {t().consentContinue}
        </Button>
      </VisitAction>
      <VisitQuiet
        href="/auth/login"
        onClick={(event) => {
          event.preventDefault();
          if (!busy()) void submit(false);
        }}
      >
        {t().consentCancel}
      </VisitQuiet>
    </VisitTask>
  );
}
