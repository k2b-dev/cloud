import { codeAccountPresenter, serviceAccountOwnerWordSql } from "@k2b/cloud/server";
import { toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import type { sql } from "bun";
import { type ChatContext, type ConversationRow, messages, readableMemberCondition, subjectPrincipal } from "./access";
import { deriveTitle, TITLE_NAME_LIMIT } from "./titles";

/**
 * The same bounded member-name selection used by sidebar titles and search. The account of a Code has only a technical name,
 * which nobody should read: here it is called "Code". `code_name` and `code_title` find its words, see `codeWords()`.
 */
const titleNamesQuery = (context: ChatContext, db: typeof sql) => {
  const self = subjectPrincipal(context.accessSubject);
  const isCode = db`${serviceAccountOwnerWordSql()} = 'code'`;
  return db`
      SELECT display_name, given_name, former, "group", code_name, code_title,
        row_number() OVER (ORDER BY section, added_at, joined_seq, order_id) AS position FROM (
        SELECT COALESCE(NULLIF(u.display_name, ''), u.uid) AS display_name, COALESCE(u.given_name, '') AS given_name,
          false AS former, false AS "group", NULL::text AS code_name, NULL::text AS code_title,
          0 AS section, ca.added_at AS added_at, 0::bigint AS joined_seq, ca.access_id AS order_id
        FROM chat.conversation_access ca JOIN auth.access a ON a.id = ca.access_id JOIN auth.users u ON u.id = a.user_id
        WHERE ca.conversation_id = c.id AND ca.role = 'member' AND a.permission IN ('read', 'write', 'admin')
          AND NOT (${self.type} = 'user' AND a.user_id = ${self.id}::uuid)
        UNION ALL
        SELECT CASE WHEN ${isCode} THEN 'Code' ELSE sa.name END, '', false, false,
          CASE WHEN ${isCode} THEN sa.name END, CASE WHEN ${isCode} THEN sa.title END, 0, ca.added_at, 0::bigint, ca.access_id
        FROM chat.conversation_access ca JOIN auth.access a ON a.id = ca.access_id JOIN auth.service_accounts sa ON sa.id = a.service_account_id
        WHERE ca.conversation_id = c.id AND ca.role = 'member' AND a.permission IN ('read', 'write', 'admin')
          AND NOT (${self.type} = 'service_account' AND sa.id = ${self.id}::uuid)
        UNION ALL
        SELECT CASE WHEN kept.kind = 'code' THEN 'Code' ELSE COALESCE(kept.name, '') END, '', kept.id IS NULL, false,
          CASE WHEN kept.kind = 'code' THEN kept.name END, NULL, 1, NULL::timestamptz, p.joined_seq, p.principal_id
        FROM chat.participants p
        LEFT JOIN auth.deleted_service_accounts kept ON p.principal_type = 'service_account' AND kept.id = p.principal_id
        WHERE p.conversation_id = c.id AND p.origin = 'direct'
          AND ((p.principal_type = 'user' AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p.principal_id))
            OR (p.principal_type = 'service_account' AND NOT EXISTS (SELECT 1 FROM auth.service_accounts sa WHERE sa.id = p.principal_id)))
        UNION ALL
        SELECT COALESCE(NULLIF(g.name, ''), g.cn), '', false, true, NULL, NULL, 2, ca.added_at, 0::bigint, ca.access_id
        FROM chat.conversation_access ca JOIN auth.access a ON a.id = ca.access_id JOIN auth.groups g ON g.id = a.group_id
        WHERE ca.conversation_id = c.id AND ca.role = 'member' AND a.group_id IS NOT NULL AND a.permission IN ('read', 'write', 'admin')
      ) entries ORDER BY section, added_at, joined_seq, order_id LIMIT ${TITLE_NAME_LIMIT + 1}`;
};

type NamedCode = { code_name: string | null; code_title: string | null };
type CodeWords = { name: string; title: string; word: string }[];

/**
 * The name that `resolveDisplayNames()` gives this reader for each Code, asked once per Code. Chat does not know who may
 * see the object of a Code, so its title never appears. The words come from the app registry, not from the database.
 */
const codeWords = (rows: NamedCode[], locale: string | undefined): Promise<CodeWords> => {
  const present = codeAccountPresenter({ locale });
  const codes = new Map(
    rows.flatMap(({ code_name: name, code_title: title }) => (name ? [[JSON.stringify([name, title]), { name, title }] as const] : [])),
  );
  return Promise.all(
    [...codes.values()].map(async (code) => ({ name: code.name, title: code.title ?? "", word: (await present(code)).displayName })),
  );
};

/** The words for every Code in the unnamed chats of this reader, for `conversationSearchTitle()`. Ask before a transaction. */
export const readerCodeWords = async (context: ChatContext, db: typeof sql) =>
  codeWords(
    await db<NamedCode[]>`SELECT DISTINCT names.code_name, names.code_title FROM chat.conversations c
      CROSS JOIN LATERAL (${titleNamesQuery(context, db)}) names
      WHERE COALESCE(c.name, '') = '' AND names.code_name IS NOT NULL
        AND EXISTS (SELECT 1 FROM chat.participants p WHERE p.conversation_id = c.id AND p.principal_type = 'service_account')
        AND EXISTS (SELECT 1 FROM chat.conversation_access ca JOIN auth.access a ON a.id = ca.access_id
          WHERE ca.conversation_id = c.id AND ${readableMemberCondition(context.accessSubject, db)})`,
    context.locale,
  );

/** SQL counterpart of deriveTitle for filtering before the eight-result limit. */
export const conversationSearchTitle = (context: ChatContext, codes: CodeWords, db: typeof sql) => {
  const t = messages(context);
  const whitespace =
    " \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
  return db`COALESCE(NULLIF(c.name, ''), (
    SELECT CASE WHEN count(*) = 0 THEN ${t.you}
      WHEN count(*) = 1 THEN max(CASE WHEN former THEN ${t.formerAccount} ELSE display_name END)
      ELSE string_agg(CASE WHEN former THEN ${t.formerAccount} WHEN "group" THEN display_name
        ELSE COALESCE(NULLIF(btrim(given_name, ${whitespace}), ''), NULLIF(split_part(regexp_replace(btrim(display_name, ${whitespace}), ${`[${whitespace}]+`}, ' ', 'g'), ' ', 1), ''), display_name) END,
        ', ' ORDER BY position) FILTER (WHERE position <= ${TITLE_NAME_LIMIT})
        || CASE WHEN count(*) > ${TITLE_NAME_LIMIT} THEN ${", " + t.moreNames} ELSE '' END END
    FROM (SELECT COALESCE(codes.word, names.display_name) AS display_name, names.given_name, names.former, names."group", names.position
      FROM (${titleNamesQuery(context, db)}) names
      LEFT JOIN unnest(${toPgTextArray(codes.map((code) => code.name))}::text[], ${toPgTextArray(codes.map((code) => code.title))}::text[],
        ${toPgTextArray(codes.map((code) => code.word))}::text[]) AS codes(name, title, word)
        ON codes.name = names.code_name AND codes.title = COALESCE(names.code_title, '')) ranked
  ))`;
};

/** One bounded query for titles across the page, including the creation transaction's own grants. */
export const titles = async (rows: ConversationRow[], context: ChatContext, db: typeof sql) => {
  const others = rows.length
    ? await db<(NamedCode & { conversation_id: string; display_name: string; given_name: string; former: boolean; group: boolean })[]>`
    SELECT c.id AS conversation_id, names.* FROM chat.conversations c
    CROSS JOIN LATERAL (
      ${titleNamesQuery(context, db)}
    ) names WHERE c.id = ANY(${toPgUuidArray(rows.map((row) => row.id))}::uuid[])
  `
    : [];
  const codes = await codeWords(others, context.locale);
  const wordOf = (row: NamedCode) => codes.find((code) => code.name === row.code_name && code.title === (row.code_title ?? ""))?.word;
  return new Map(
    rows.map((row) => [
      row.id,
      deriveTitle(
        row.name,
        others
          .filter((other) => other.conversation_id === row.id)
          .map((other) => ({
            displayName: wordOf(other) ?? other.display_name,
            givenName: other.given_name,
            former: other.former,
            group: other.group,
          })),
        context.locale,
      ),
    ]),
  );
};
