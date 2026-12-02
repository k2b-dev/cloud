import { signOutBrowserSession } from "@k2b/cloud/browser/session";
import { apiClient } from "@k2b/cloud/clients/core";
import { mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import { Button, Check, Notice } from "@k2b/ui/v2";
import { createSignal, createUniqueId, Show } from "solid-js";
import { leavePage } from "../leave-page";
import { VisitAction, VisitChangedDocs, VisitDocs, VisitGap, VisitMark, VisitQuiet, VisitTask } from "../visitor.port";
import { authMessages } from "./messages";

/**
 * A document to agree to: which one, where it opens, and its quiet line (when it was last changed, how long it reads,
 * or where it lives). After a change since the visitor agreed, `change` says when and what is new, and an unchanged
 * document reads `unchanged`.
 */
export type ConsentDocument = {
  kind: "terms" | "privacy";
  href: string;
  meta: string;
  unchanged: string;
  change?: { when: string; meta: string; points: readonly string[] };
};

// the documents' colours of the mockup: the blue and the teal ink
const documentMark = {
  terms: { icon: "file-text", color: "var(--k2-blue-ink)" },
  privacy: { icon: "shield-lock", color: "#0f766e" },
} as const;

/**
 * The consent: the documents to read, one box to agree, and the way out that signs out. At first use it asks for
 * both documents; once they changed since the visitor agreed (`changedSince`, the day they did), it shows what is new
 * and asks only for the changed ones.
 */
export default function ConsentForm(props: {
  userId: string;
  version: string;
  redirectTo: string;
  documents: readonly ConsentDocument[];
  changedSince?: string;
}) {
  const locale = useLocale();
  const t = () => authMessages.resolve([locale()]).t;
  const [accepted, setAccepted] = createSignal(false);
  const busy = () => submitMutation.loading();
  const [error, setError] = createSignal<string>();
  const [stale, setStale] = createSignal(false);
  const submitMutation = mutation.create({
    onBefore: () => ({ intent: { accepted: accepted(), stale: stale() } }),
    mutation: async ([accept]: [accept: boolean], { abortSignal, intent }) => {
      if (accept && (!intent.accepted || intent.stale)) return;

      setError(undefined);
      try {
        if (!accept) {
          await signOutBrowserSession(props.userId, t().consentFailed);
          return leavePage(() => window.location.assign("/auth/login?signedOut=1"));
        }
        // Authentication and consent middleware also return 401/409 before the handler.
        const response: Pick<Response, "ok" | "status"> = await apiClient.auth["legal-consent"].$post(
          {
            json: { accepted: true, version: props.version },
          },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) {
          if (response.status === 409) {
            setStale(true);
            throw new Error(t().consentChanged);
          }
          if (response.status === 401) {
            return leavePage(() => window.location.assign(`/auth/login?${new URLSearchParams({ redirectTo: props.redirectTo })}`));
          }
          throw new Error(t().consentFailed);
        }
        return leavePage(() => window.location.assign(accept ? props.redirectTo : "/auth/login"));
      } catch (cause) {
        if (abortSignal.aborted) throw cause;
        setError(cause instanceof Error ? cause.message : t().consentFailed);
        throw cause;
      }
    },
  });
  const submit = async (accept: boolean) => submitMutation.mutate([accept]);
  // the form stands apart and hidden; its fields and buttons name it, so no form box stands in the column
  const formId = createUniqueId();
  const changed = () => (props.changedSince ? props.documents.filter((document) => document.change) : []);
  // which of the documents changed, for the words of the title, the sentence and the box
  const which = () => (changed().length > 1 ? "both" : (changed()[0]?.kind ?? "terms"));
  const name = (kind: ConsentDocument["kind"]) => (kind === "terms" ? t().terms : t().privacy);
  const mark = (kind: ConsentDocument["kind"]) => <VisitMark icon={documentMark[kind].icon} color={documentMark[kind].color} />;
  return (
    <VisitTask
      title={changed().length ? t().consentChangedTitle({ which: which() }) : t().consentTitle}
      lede={changed().length ? t().consentChangedLede({ which: which(), date: props.changedSince ?? "" }) : t().consentDescription}
    >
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
      <Show
        when={changed().length}
        fallback={
          <VisitDocs
            docs={props.documents.map((document) => ({
              mark: mark(document.kind),
              name: name(document.kind),
              meta: document.meta,
              href: document.href,
            }))}
          />
        }
      >
        <VisitChangedDocs
          changed={changed().map((document) => ({
            icon: documentMark[document.kind].icon,
            color: documentMark[document.kind].color,
            name: name(document.kind),
            when: document.change?.when ?? "",
            meta: document.change?.meta ?? "",
            intro: t().consentNew,
            points: document.change?.points ?? [],
            read: { label: document.kind === "terms" ? t().consentReadTerms : t().consentReadPrivacy, href: document.href },
          }))}
          unchanged={props.documents
            .filter((document) => !document.change)
            .map((document) => ({ mark: mark(document.kind), name: name(document.kind), meta: document.unchanged, href: document.href }))}
        />
      </Show>
      <VisitGap small>
        <Check
          checked={accepted()}
          onChange={setAccepted}
          disabled={busy() || stale()}
          label={
            changed().length
              ? t().consentChangedCheck({ which: which() })
              : `${t().termsPrefix} ${t().terms} ${t().consentPrivacyJoin} ${t().privacy}${t().consentPrivacyEnd}`
          }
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
        <Button variant="primary" type="submit" form={formId} mutation={submitMutation} failed={false} disabled={!accepted() || stale()}>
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
