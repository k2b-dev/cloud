import { sql } from "@k2b/cloud";
import { z } from "zod";
import { mailAddressSchema } from "../contracts";

type SqlFragment = Bun.SQL.Query<unknown>;

/** Project the address from the exact row that supplies the first label, including when a search matched older mail. */
export const listParticipantsQuery = (messageId: SqlFragment, mailboxId: SqlFragment) => {
  const order = sql`participant.role_order, participant.position, participant.normalized_email`;
  return sql`
    SELECT
      COALESCE(array_agg(participant.label ORDER BY ${order}), ARRAY[]::text[]) AS labels,
      (array_agg(participant.email ORDER BY ${order}))[1] AS address
    FROM (
      SELECT DISTINCT ON (address.normalized_email)
        address.normalized_email,
        COALESCE(NULLIF(address.display_name, ''), address.email) AS label,
        CASE WHEN address.role <> 'bcc' THEN address.email END AS email,
        CASE address.role WHEN 'to' THEN 0 WHEN 'cc' THEN 1 WHEN 'bcc' THEN 2 ELSE 3 END AS role_order,
        address.position
      FROM mail.message_addresses address
      WHERE address.message_id = ${messageId}
        AND CASE WHEN EXISTS (
          SELECT 1
          FROM mail.message_addresses sender
          JOIN mail.sender_identities identity
            ON identity.mailbox_id = ${mailboxId}
           AND lower(identity.from_address) = sender.normalized_email
          WHERE sender.message_id = ${messageId} AND sender.role = 'from'
        ) THEN address.role IN ('to', 'cc', 'bcc') ELSE address.role = 'from' END
      ORDER BY address.normalized_email, role_order, address.position
    ) participant
  `;
};

const participantLabelsSchema = z.array(z.string().trim().min(1));

export const mapListParticipants = (row: { participant_labels: unknown; participant_address: string | null }) => {
  const labels = row.participant_labels;
  const participantLabels = participantLabelsSchema.parse(typeof labels === "string" ? JSON.parse(labels) : labels);
  const address = mailAddressSchema.shape.address.safeParse(row.participant_address);
  return { participantLabels, ...(address.success ? { participantAddress: address.data } : {}) };
};
