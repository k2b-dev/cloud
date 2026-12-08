import { appApproval } from "@k2b/cloud/browser/app-approval";
import { AppPairingConfirmResultSchema, AppPairingInspectionSchema, AppPairingPayloadSchema } from "@k2b/cloud/contracts";
import { qr } from "@k2b/stdlib/qr";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Notice, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { z } from "zod";
import {
  VisitAction,
  VisitCode,
  VisitEmphasis,
  VisitGap,
  VisitInfo,
  VisitNote,
  VisitQr,
  VisitQuiet,
  VisitSteps,
  VisitTask,
} from "../visitor.port";
import { ApprovalError, approvalApi, approvalRequestOptions, checked, parsed, pollApproval } from "./client";
import ApprovalFeedback from "./FeedbackV2";
import { appApprovalMessages } from "./messages";

const ResumeSchema = z.object({
  pairingId: z.string().uuid(),
  expiresAt: z.string().datetime(),
});
/**
 * Pairing a device with the sign-in app, as its own page in the Empfang frame (cloud-dev/core-besucherseiten-v2,
 * motifs 15 and 16): installing the app, the QR code and link for it, then comparing the code. Leaving it cancels a
 * pairing under way; a reload resumes it.
 */
export default function Pairing(props: {
  userId: string;
  actorId: string;
  name: string;
  appOrigin: string;
  /** The pairing's own page: identity confirmation comes back here. */
  returnTo: string;
  /** Where leaving the pairing leads, such as the security page. */
  leaveTo: string;
  /** Show how to install the sign-in app before a new pairing starts. */
  install?: boolean;
  onClose: () => void;
}) {
  const locale = useLocale();
  const t = () => appApprovalMessages.resolve([locale()]).t;
  const toast = useToast();
  const [reference, setReference] = createSignal<z.infer<typeof ResumeSchema>>();
  const [link, setLink] = createSignal("");
  const [inspection, setInspection] = createSignal<z.infer<typeof AppPairingInspectionSchema>>();
  const [state, setState] = createSignal<"idle" | "waiting" | "done" | "denied" | "expired" | "cancelled">("idle");

  const [checkingIdentity, setCheckingIdentity] = createSignal(true);
  // Unset when the dialog has no install step. A new pairing starts only after it,
  // so installing the app does not use up the pairing link's five minutes.
  const [step, setStep] = createSignal<"install" | "pair">();
  const [error, setError] = createSignal<unknown>();
  const needsAuthentication = () => {
    const cause = error();
    return cause instanceof ApprovalError && (cause.code === "REAUTHENTICATE" || cause.status === 401);
  };
  const [retrying, setRetrying] = createSignal(false);
  // The code was confirmed while the account already had a paired device: one of them approves the pairing.
  const awaitingApproval = () => state() === "waiting" && !needsAuthentication() && inspection()?.approval?.state === "pending";
  const canRestart = () => !needsAuthentication() && (state() === "expired" || state() === "denied" || (state() === "idle" && !!error()));
  const canConfirm = () =>
    state() === "waiting" &&
    !needsAuthentication() &&
    inspection()?.state === "claimed" &&
    !!inspection()?.comparison &&
    !inspection()?.approval;
  const storageKey = `cloud.app-pairing:${props.actorId}:${props.userId}`;
  const returnTo = props.returnTo;
  let stop = () => {};
  let disposed = false;
  /** With a pairing ID, only that pairing's saved reference goes; a newer one stays for a reload. */
  const forget = (pairingId?: string) => {
    try {
      if (pairingId !== undefined) {
        const saved = ResumeSchema.safeParse(JSON.parse(window.sessionStorage.getItem(storageKey) || "null"));
        if (!saved.success || saved.data.pairingId !== pairingId) return;
      }
      window.sessionStorage.removeItem(storageKey);
    } catch {}
  };
  const finish = (next: "done" | "denied" | "expired" | "cancelled") => {
    stop();
    forget();
    setLink("");
    setInspection(undefined);
    setReference(undefined);
    setRetrying(false);
    setError(undefined);
    setState(next);
    if (next === "cancelled") close();
  };
  /** `stale`: the saved reference is past its deadline, which Cloud may have extended; ask at once, else start over. */
  const wait = (started: z.infer<typeof ResumeSchema>, stale = false) => {
    let ref = started;
    stop();
    setReference(ref);
    setState("waiting");
    stop = pollApproval(
      async (signal) => {
        // Cloud says when a pairing ended: a lost confirmation answer may have extended it for a paired device, and a
        // decided request still answers approved or denied for a minute. A gone pairing answers 404, read as expired.
        const data = await parsed(
          await approvalApi.manage.pairings.status.$post({ json: { pairingId: ref.pairingId } }, approvalRequestOptions(signal)),
          AppPairingInspectionSchema,
        );
        if (signal.aborted) return false;
        if (data.userId !== props.userId) throw new ApprovalError("FORBIDDEN", 403);
        setRetrying(false);
        if (data.state === "confirmed") {
          finish("done");
          return false;
        }
        if (data.state === "cancelled") {
          finish(data.approval?.state === "denied" ? "denied" : "cancelled");
          return false;
        }
        if (data.approval?.state === "expired") {
          finish("expired");
          return false;
        }
        // Also a status read can be the first to learn of the approval request, after a lost confirmation answer:
        // the saved reference follows its deadline, so a reload resumes the pairing.
        const approvalUntil = data.approval?.state === "pending" ? Date.parse(data.approval.expiresAt) : 0;
        if (approvalUntil > Date.parse(ref.expiresAt)) {
          ref = { ...ref, expiresAt: new Date(approvalUntil).toISOString() };
          setReference(ref);
          try {
            window.sessionStorage.setItem(storageKey, JSON.stringify(ref));
          } catch {}
        }
        setInspection(data);
        if (data.state === "claimed") setLink("");
        return true;
      },
      (cause) => {
        if (cause instanceof ApprovalError && cause.status < 500 && cause.status !== 429) {
          if (cause.status === 404 && stale && !inspection()) {
            stop();
            forget();
            setReference(undefined);
            setState("idle");
            begin();
          } else if (cause.status === 404) finish("expired");
          else {
            setInspection(undefined);
            setLink("");
            setError(cause);
          }
          return false;
        }
        setRetrying(true);
        return true;
      },
      5,
      { immediate: stale },
    );
  };
  // client-only: resumes a pairing this tab started, from its session storage
  onMount(() => {
    try {
      const saved = ResumeSchema.safeParse(JSON.parse(window.sessionStorage.getItem(storageKey) || "null"));
      if (saved.success) {
        setCheckingIdentity(false);
        wait(saved.data, Date.parse(saved.data.expiresAt) <= Date.now());
      } else {
        forget();
        begin();
      }
    } catch {
      forget();
      begin();
    }
  });
  const begin = () => {
    if (props.install) setStep("install");
    else void start();
  };
  const next = () => {
    setStep("pair");
    void start();
  };
  onCleanup(() => {
    disposed = true;
    stop();
  });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    // The pairing is settled before the dialog closes, so a failing close never leaves it claimable.
    if (disposed) return;
    stop();
    const pending = reference();
    // The saved reference stays until Cloud confirms the cancellation, so reopening the dialog can retry it.
    if (pending) void cancelPending(pending.pairingId, true);
    else forget();
    props.onClose();
  };
  const startMutation = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      setCheckingIdentity(true);
      const startedAt = performance.now();
      setError(undefined);
      try {
        const payload = await parsed(
          await approvalApi.manage.pairings.start.$post({ json: { userId: props.userId } }, approvalRequestOptions(abortSignal)),
          AppPairingPayloadSchema,
        );
        if (disposed) {
          void cancelPending(payload.pairingId);
          return;
        }
        const ref = {
          pairingId: payload.pairingId,
          expiresAt: payload.expiresAt,
        };
        setLink(appApproval.createPairingLink(props.appOrigin, payload));
        try {
          window.sessionStorage.setItem(storageKey, JSON.stringify(ref));
        } catch {}
        wait(ref);
      } catch (cause) {
        if (abortSignal.aborted) throw cause;
        if (!disposed) setError(cause);
        throw cause;
      } finally {
        await new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, 150 - (performance.now() - startedAt))));
        if (!disposed) {
          setCheckingIdentity(false);
        }
      }
    },
  });
  const start = async () => startMutation.mutate();
  const changeMutation = mutation.create({
    onBefore: () => ({ intent: { reference: reference(), inspection: inspection() } }),
    mutation: async ([confirm]: [confirm: boolean], { abortSignal, intent }) => {
      const ref = intent.reference;
      const code = intent.inspection?.comparison;
      if (!ref || (confirm && !code)) return;
      if (Date.parse(ref.expiresAt) <= Date.now()) {
        finish("expired");
        return;
      }

      setError(undefined);
      stop();
      try {
        if (confirm && code) {
          const result = await parsed(
            await approvalApi.manage.pairings.confirm.$post(
              { json: { pairingId: ref.pairingId, comparison: code } },
              approvalRequestOptions(abortSignal),
            ),
            AppPairingConfirmResultSchema,
          );
          if (disposed) return;
          const approval = result.approval;
          if (approval) {
            // Nothing is paired yet: follow the request until a paired device decides it, also after a reload.
            const next = { ...ref, expiresAt: new Date(Math.max(Date.parse(ref.expiresAt), Date.parse(approval.expiresAt))).toISOString() };
            try {
              window.sessionStorage.setItem(storageKey, JSON.stringify(next));
            } catch {}
            setInspection((previous) => (previous ? { ...previous, approval } : previous));
            wait(next);
            return;
          }
          finish("done");
          toast(t().paired, { status: "ok" });
          return;
        }
        await checked(
          await approvalApi.manage.pairings.cancel.$post({ json: { pairingId: ref.pairingId } }, approvalRequestOptions(abortSignal)),
        );
        if (!disposed) finish("cancelled");
      } catch (cause) {
        if (abortSignal.aborted) throw cause;
        if (!disposed) {
          setError(cause);
          setInspection(undefined);
          setLink("");
          wait(ref);
        }
        throw cause;
      }
    },
  });
  const change = async (confirm: boolean) => changeMutation.mutate([confirm]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link());
      toast(t().copied, { status: "ok" });
    } catch {
      setError(new Error());
    }
  };
  const cancelPending = async (pairingId: string, saved = false) => {
    try {
      await checked(await approvalApi.manage.pairings.cancel.$post({ json: { pairingId } }, approvalRequestOptions()));
      if (saved) forget(pairingId);
    } catch (cause) {
      // A pairing that Cloud already finished or no longer knows has nothing left to cancel.
      const settled = cause instanceof ApprovalError && cause.status < 500 && cause.status !== 429;
      if (saved && settled) forget(pairingId);
      toast(saved && !settled ? t().pairCancelToast : t().actionFailedToast, { status: "bad" });
    }
  };
  const confirmIdentity = () => {
    forget();
    const target = new URL(returnTo, window.location.origin);
    target.searchParams.set("pairDevice", props.userId);
    target.searchParams.set("reauthenticate", "1");
    window.location.assign(`/auth/login?${new URLSearchParams({ redirectTo: target.pathname + target.search })}`);
  };
  const copyInstall = async () => {
    try {
      await navigator.clipboard.writeText(props.appOrigin);
      toast(t().installLinkCopied, { status: "ok" });
    } catch {
      toast(t().copyFailedToast, { status: "bad" });
    }
  };
  const forOther = () => props.actorId !== props.userId;
  return (
    <VisitTask
      title={forOther() ? t().pairFor({ name: props.name }) : t().pair}
      lede={
        // the person's name in the strong colour, the short name after it quiet
        <VisitEmphasis
          text={forOther() ? t().pairLedeOther({ name: props.name }) : t().pairLede({ name: props.name })}
          part={props.name.replace(/ \([^)]*\)$/, "")}
        />
      }
    >
      <Show
        when={step() !== "install"}
        fallback={
          <>
            <VisitSteps total={2} done={1} label={`${t().step({ number: 1 })} · ${t().installStep}`} />
            <VisitQr label={t().installQr} svg={qr.toSvg(props.appOrigin)}>
              <p>{t().installStepHint}</p>
              <VisitGap small>
                <Button icon="copy" onClick={() => void copyInstall()}>
                  {t().copyInstallLink}
                </Button>
              </VisitGap>
            </VisitQr>
            <VisitAction>
              <Button variant="primary" onClick={next}>
                {t().next}
              </Button>
              <Button onClick={next}>{t().alreadyInstalled}</Button>
            </VisitAction>
          </>
        }
      >
        {/* the steps show where the install step came first */}
        <Show when={step() === "pair"}>
          <VisitSteps total={2} done={2} label={`${t().step({ number: 2 })} · ${t().pairStep}`} />
        </Show>
        <Show when={!checkingIdentity()} fallback={<VisitGap>{t().checkingIdentity}</VisitGap>}>
          <Show when={forOther() && !needsAuthentication()}>
            <VisitGap>
              <Notice tone="warn" inset>
                {t().assistedWarning}
              </Notice>
            </VisitGap>
          </Show>
          <Show
            when={needsAuthentication()}
            fallback={
              <ApprovalFeedback
                error={error()}
                beforeReauthenticate={forget}
                returnTo={`${returnTo}${returnTo.includes("?") ? "&" : "?"}pairDevice=${props.userId}`}
              />
            }
          >
            <VisitGap>
              <Notice tone="warn" icon="shield-lock" inset>
                {forOther() ? t().confirmAdminIdentity : t().confirmPairingIdentity}
              </Notice>
            </VisitGap>
            <VisitAction>
              <Button variant="primary" onClick={confirmIdentity}>
                {t().reauthenticate}
              </Button>
            </VisitAction>
          </Show>
          <Show when={retrying()}>
            <VisitGap>{t().retrying}</VisitGap>
          </Show>
          <Show when={state() === "expired"}>
            <VisitGap>{t().expired}</VisitGap>
          </Show>
          <Show when={state() === "done"}>
            <VisitInfo icon="circle-check">{t().done}</VisitInfo>
          </Show>
          <Show when={state() === "denied"}>
            <VisitGap>
              <Notice tone="warn" inset>
                {t().pairDenied}
              </Notice>
            </VisitGap>
          </Show>
          <Show when={state() === "waiting" && !needsAuthentication()}>
            <Show
              when={link()}
              fallback={
                <Show when={!inspection()?.comparison}>
                  <VisitGap>{t().resumed}</VisitGap>
                </Show>
              }
            >
              {(value) => (
                <VisitQr label={t().qr} svg={qr.toSvg(value())}>
                  <p>{t().scanHint}</p>
                  <VisitNote>{t().linkValidity}</VisitNote>
                  <VisitGap small>
                    <Button icon="copy" onClick={copy}>
                      {t().copy}
                    </Button>
                  </VisitGap>
                </VisitQr>
              )}
            </Show>
            <Show when={canConfirm()}>
              <VisitGap>{t().confirmHint({ name: inspection()?.name ?? "" })}</VisitGap>
              <VisitCode label={t().comparison} code={inspection()?.comparison ?? ""} xl />
              <VisitAction>
                <Button variant="primary" icon="check" mutation={changeMutation} failed={false} action={() => void change(true)}>
                  {t().confirm}
                </Button>
              </VisitAction>
            </Show>
            <Show when={awaitingApproval()}>
              <VisitGap>
                <b>{t().approvalTitle}</b>
              </VisitGap>
              <VisitGap small>{t().pairApprovalHint({ name: inspection()?.name ?? "" })}</VisitGap>
              <VisitNote>{t().pairApprovalHelp}</VisitNote>
            </Show>
          </Show>
          <Show when={canRestart()}>
            <VisitAction>
              <Button variant="primary" mutation={startMutation} failed={false} action={() => void start()}>
                {t().tryAgain}
              </Button>
            </VisitAction>
          </Show>
        </Show>
      </Show>
      <Show when={state() !== "done"}>
        <VisitQuiet
          href={props.leaveTo}
          onClick={(event) => {
            event.preventDefault();
            close();
          }}
        >
          {t().cancel}
        </VisitQuiet>
      </Show>
      <Show when={state() === "done"}>
        <VisitQuiet href={props.leaveTo} back>
          {t().back}
        </VisitQuiet>
      </Show>
    </VisitTask>
  );
}
