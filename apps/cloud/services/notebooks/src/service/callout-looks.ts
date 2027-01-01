import { sql } from "@k2b/cloud";
import { authorizedId } from "@k2b/cloud/server";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import { isDataColor } from "@k2b/ui/v2";
import {
  CALLOUT_LOOK_LIMIT,
  type CalloutLook,
  type CalloutLookChange,
  calloutKind,
  calloutWord,
  defaultCalloutLook,
  sameCalloutLook,
} from "../lib/callout-looks";
import { isTablerName } from "../lib/tabler-signs";
import type { NotebookPermissions } from "../permissions";
import { type NotebookActivityAction, type NotebookActivityIdentity, record } from "./activity";
import { notebookServiceMessages } from "./messages";
import { invalidated, workspaceTransaction } from "./workspace-events";

// ==========================
// How the boxes of each kind look in one notebook. Reading the notebook reads the looks, writing it changes them. They
// belong to the notebook and not to a note, so a locked note keeps its text and still follows them.
// ==========================

type DbCalloutLook = {
  kind: string;
  word: string;
  icon: string;
  color: string;
  color_to: string | null;
  angle: number | null;
  show_name: boolean;
};

const messages = (locale?: string) => notebookServiceMessages.resolve(locale ? [locale] : []).t;

const toLook = (row: DbCalloutLook): CalloutLook => ({
  kind: row.kind,
  word: row.word,
  icon: row.icon,
  color: row.color,
  colorTo: row.color_to,
  angle: row.angle,
  showName: row.show_name,
});

/** The looks that differ from the default, by kind. */
export const list = async (params: {
  notebookId: string;
  permissions: NotebookPermissions;
  locale?: string;
}): Promise<Result<CalloutLook[]>> => {
  const { context, rule } = params.permissions;
  const allowed = await context.require(rule, params.notebookId, "read", err.forbidden(messages(params.locale).calloutReadForbidden));
  if (!allowed.ok) return allowed;
  const rows = await sql<DbCalloutLook[]>`
    SELECT kind, word, icon, color, color_to, angle, show_name
    FROM notebooks.callout_looks
    WHERE notebook_id = ${authorizedId(allowed.data, rule, "read")}::uuid
    ORDER BY kind
    LIMIT ${CALLOUT_LOOK_LIMIT}
  `;
  return ok(rows.map(toLook));
};

/** A chosen colour as it is stored: a name of the palette, or a colour code in small letters. */
const chosenColor = (given: string): string | null => {
  if (isDataColor(given)) return given;
  return /^#[0-9a-f]{6}$/i.test(given) ? given.toLowerCase() : null;
};

/** The fields that a change names, each checked; the gradient is checked once the stored look is known. */
const readChange = (given: CalloutLookChange, locale?: string): Result<CalloutLookChange> => {
  const t = messages(locale);
  const change: CalloutLookChange = {};
  if (given.icon !== undefined) {
    if (!isTablerName(given.icon)) return fail(err.badInput(t.calloutIconUnknown));
    change.icon = given.icon;
  }
  if (given.color !== undefined) {
    const color = chosenColor(given.color);
    if (!color) return fail(err.badInput(t.calloutColorInvalid));
    change.color = color;
  }
  if (given.colorTo !== undefined) {
    const colorTo = given.colorTo === null ? null : chosenColor(given.colorTo);
    if (given.colorTo !== null && !colorTo) return fail(err.badInput(t.calloutSecondColorInvalid));
    change.colorTo = colorTo;
  }
  if (given.angle !== undefined) {
    if (given.angle !== null && !(Number.isInteger(given.angle) && given.angle >= 0 && given.angle <= 359))
      return fail(err.badInput(t.calloutAngleInvalid));
    change.angle = given.angle;
  }
  if (given.showName !== undefined) change.showName = given.showName;
  return Object.keys(change).length > 0 ? ok(change) : fail(err.badInput(t.calloutChangeEmpty));
};

/** The look with the named fields changed. Without its second colour a gradient loses its direction too. */
const applyChange = (current: CalloutLook, change: CalloutLookChange, locale?: string): Result<CalloutLook> => {
  const next = { ...current, ...change };
  if (change.colorTo === null && change.angle === undefined) next.angle = null;
  return (next.colorTo === null) === (next.angle === null) ? ok(next) : fail(err.badInput(messages(locale).calloutGradientIncomplete));
};

type LookTarget = {
  notebookId: string;
  /** The word of the kind, in any spelling. */
  word: string;
  actor: NotebookActivityIdentity;
  permissions: NotebookPermissions;
  locale?: string;
};

/**
 * Writes one look with its activity and its live hint, or nothing when `next` shows what stands there already. Changes
 * of one notebook run one after the other, so each starts from the look before it and the limit holds.
 */
const write = async (
  params: LookTarget,
  { action, next }: { action: NotebookActivityAction; next: (current: CalloutLook) => Result<CalloutLook> },
): Promise<Result<CalloutLook>> => {
  const t = messages(params.locale);
  const { context, rule } = params.permissions;
  const denied = err.forbidden(t.calloutForbidden);
  const allowed = await context.require(rule, params.notebookId, "write", denied);
  if (!allowed.ok) return allowed;
  const target = authorizedId(allowed.data, rule, "write");
  const word = calloutWord(params.word);
  if (!word) return fail(err.badInput(t.calloutKindInvalid));
  const kind = calloutKind(word);
  return workspaceTransaction(async (tx): Promise<Result<CalloutLook>> => {
    // Notes can still be created meanwhile: their reference to the notebook does not wait for this lock.
    await tx`SELECT id FROM notebooks.notebooks WHERE id = ${target}::uuid FOR NO KEY UPDATE`;
    // The right may have been taken away while this waited.
    const current = await params.permissions.forExecutor(tx).require(rule, target, "write", denied);
    if (!current.ok) return current;
    const notebookId = authorizedId(current.data, rule, "write");
    const [row] = await tx<DbCalloutLook[]>`
      SELECT kind, word, icon, color, color_to, angle, show_name
      FROM notebooks.callout_looks
      WHERE notebook_id = ${notebookId}::uuid AND kind = ${kind}
    `;
    const stored = row ? toLook(row) : null;
    const before = stored ?? defaultCalloutLook(word);
    const changed = next(before);
    if (!changed.ok) return changed;
    const look = changed.data;
    const isDefault = sameCalloutLook(look, defaultCalloutLook(word));
    if (stored ? !isDefault && sameCalloutLook(look, stored) : isDefault) return ok(look);

    if (isDefault) {
      await tx`DELETE FROM notebooks.callout_looks WHERE notebook_id = ${notebookId}::uuid AND kind = ${kind}`;
    } else if (stored) {
      await tx`
        UPDATE notebooks.callout_looks
        SET icon = ${look.icon}, color = ${look.color}, color_to = ${look.colorTo}, angle = ${look.angle}, show_name = ${look.showName}
        WHERE notebook_id = ${notebookId}::uuid AND kind = ${kind}
      `;
    } else {
      const [count] = await tx<{ count: number }[]>`
        SELECT COUNT(*)::int AS count FROM notebooks.callout_looks WHERE notebook_id = ${notebookId}::uuid
      `;
      if ((count?.count ?? 0) >= CALLOUT_LOOK_LIMIT) return fail(err.conflict(t.calloutLimit({ count: CALLOUT_LOOK_LIMIT })));
      await tx`
        INSERT INTO notebooks.callout_looks (notebook_id, kind, word, icon, color, color_to, angle, show_name)
        VALUES (${notebookId}::uuid, ${kind}, ${word}, ${look.icon}, ${look.color}, ${look.colorTo}, ${look.angle}, ${look.showName})
      `;
    }
    await record({ notebookId, actor: params.actor, action, metadata: { kind, word: look.word } }, tx);
    await invalidated({ notebookId, reason: "bulk", scopes: ["callouts"] }, tx);
    return ok(look);
  });
};

/** Changes the named fields of one kind and returns its whole look. A look that equals the default is not stored. */
export const change = async (params: LookTarget & { change: CalloutLookChange }): Promise<Result<CalloutLook>> => {
  const named = readChange(params.change, params.locale);
  return write(params, {
    action: "callout.changed",
    next: (current) => (named.ok ? applyChange(current, named.data, params.locale) : named),
  });
};

/** Takes one kind back to its default, which is returned. */
export const reset = (params: LookTarget): Promise<Result<CalloutLook>> =>
  write(params, { action: "callout.reset", next: (current) => ok(defaultCalloutLook(current.word)) });
