import { Approvals } from "@k2b/cloud/approvals/ui";
import type { ApprovalPage } from "@k2b/cloud/contracts/approvals";

/**
 * The approvals that wait for a draft (its send, for example), as the platform's list draws them, on the draft's v2
 * page. The list stands at the page's text edge (`--k2-edge`, the v2 token, also on the phone), as on Core's activity.
 * k2b-ui gap: the platform's approval list is still v1 (`@k2b/cloud/approvals/ui`); `@k2b/cloud/approvals/v2` (#4200)
 * replaces this drawing.
 */
export default function MailDraftApprovals(props: { link: string; initial: ApprovalPage }) {
  return (
    <div style={{ padding: "0 var(--k2-edge, 20px)" }}>
      <Approvals app="mail" link={props.link} initial={props.initial} />
    </div>
  );
}
