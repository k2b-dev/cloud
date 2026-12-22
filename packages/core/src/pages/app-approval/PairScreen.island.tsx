import { documentNavigate, replaceUrl } from "@k2b/ssr/nav";
import { useLocale } from "@k2b/ui/v2";
import { onMount, Show } from "solid-js";
import { VisitGap, VisitQuiet, VisitTask } from "../visitor.port";
import ApprovalNotice from "./ApprovalNotice";
import type { ApprovalAvailability } from "./availability";
import { appApprovalMessages } from "./messages";
import Pairing from "./Pairing";

export type PairScreenProps = {
  userId: string;
  actorId: string;
  name: string;
  /** Set while the sign-in app is configured; otherwise the page says why pairing is not possible. */
  pairing: { appOrigin: string; install: boolean } | null;
  availability: ApprovalAvailability;
  admin: boolean;
  /** Where leaving the pairing leads: the security page, or the account an administrator pairs for. */
  returnTo: string;
};

/**
 * `/me/security/pair`: pairing a device as its own page in the Empfang frame. Leaving it goes back to `returnTo`; the
 * page has continued after identity confirmation, so a reload or going back starts over with the install step.
 */
export default function PairScreen(props: PairScreenProps) {
  const locale = useLocale();
  const t = () => appApprovalMessages.resolve([locale()]).t;
  onMount(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("pairDevice")) return;
    url.searchParams.delete("pairDevice");
    url.searchParams.delete("reauthenticate");
    replaceUrl(url.pathname + url.search + url.hash);
  });
  return (
    <Show
      when={props.pairing}
      fallback={
        <VisitTask title={props.actorId !== props.userId ? t().pairFor({ name: props.name }) : t().pair}>
          <VisitGap>
            <ApprovalNotice state={props.availability} admin={props.admin} settingsLink={props.admin} />
          </VisitGap>
          <VisitQuiet href={props.returnTo} back>
            {t().back}
          </VisitQuiet>
        </VisitTask>
      }
    >
      {(pairing) => (
        <Pairing
          userId={props.userId}
          actorId={props.actorId}
          name={props.name}
          appOrigin={pairing().appOrigin}
          install={pairing().install}
          returnTo={`/me/security/pair?${new URLSearchParams({ userId: props.userId })}`}
          leaveTo={props.returnTo}
          onClose={() => documentNavigate(props.returnTo)}
        />
      )}
    </Show>
  );
}
