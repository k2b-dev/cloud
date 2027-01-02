import type { PickedPrincipal } from "@k2b/cloud/access/v2";
import type { MemberPrincipal } from "../../service/contracts";
import type { ChosenMember } from "../MemberPicker";

/** A principal a chat can take: a person, a group or a service account (no audience such as everyone signed in). */
const isMember = (principal: PickedPrincipal["principal"]): principal is MemberPrincipal =>
  principal.type === "user" || principal.type === "group" || principal.type === "service_account";

/** The chosen members as the platform's picker holds them. */
export const pickedOf = (chosen: readonly ChosenMember[]): PickedPrincipal[] =>
  chosen.map((member) => ({
    principal: member.principal,
    display: {
      displayName: member.displayName,
      ...(member.serviceAccountOwner ? { serviceAccountOwner: member.serviceAccountOwner } : {}),
      ...(member.serviceAccountDescription ? { serviceAccountDescription: member.serviceAccountDescription } : {}),
    },
  }));

/** What the platform's picker holds as the members of a chat. */
export const membersOf = (picked: readonly PickedPrincipal[]): ChosenMember[] =>
  picked.flatMap(({ principal, display }) =>
    isMember(principal)
      ? [
          {
            principal,
            displayName: display.displayName,
            ...(display.serviceAccountOwner ? { serviceAccountOwner: display.serviceAccountOwner } : {}),
            ...(display.serviceAccountDescription ? { serviceAccountDescription: display.serviceAccountDescription } : {}),
          },
        ]
      : [],
  );
