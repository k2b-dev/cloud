/** Test-only server half: production planners and provenance, isolated per browser fixture. */

import * as Y from "yjs";
import { z } from "zod";
import {
  decodeTableActionIntent,
  decodeTableFocus,
  encodeTableFocus,
  NOTE_TABLE_ACTION_MAX_LENGTH,
  NoteTableActionRequestSchema,
} from "../../apps/cloud/services/notebooks/src/lib/table-actions";
import { type CrossedHistory, followMoves } from "../../packages/cloud/src/shared-text/late-input";
import {
  createStructuralIngressValidation,
  planStructuralInverse,
  prepareStructuralHistory,
  type SharedTextStructuralHistory,
} from "../../packages/cloud/src/shared-text/structural-history";
import { planTableAction, prepareTableActionFocus } from "../../packages/cloud/src/shared-text/table-actions";
import { moveTableFormulas } from "../../packages/editor/src/formula-references";

const Input = z.object({ session: z.uuid(), state: z.string(), request: NoteTableActionRequestSchema });
/** Letters of a person who did not know the last table actions yet: `base` counts those that they knew. */
const LateInput = z.object({ session: z.uuid(), state: z.string(), update: z.string(), base: z.number().int().nonnegative() });

export const createBrowserTableServer = () => {
  const sessions = new Map<string, Map<string, SharedTextStructuralHistory>>();
  /** What the log of a document keeps, in its order. */
  const logs = new Map<string, CrossedHistory[]>();
  const logOf = (session: string) => logs.get(session) ?? logs.set(session, []).get(session)!;
  return {
    clear() {
      sessions.clear();
      logs.clear();
    },
    /** As the room admits it. What needs a person there is only merged here, so that a test sees what the editor does. */
    async accept(request: Request) {
      const input = LateInput.parse(await request.json());
      const log = logOf(input.session);
      const crossed = log.slice(input.base);
      const update = Buffer.from(input.update, "base64");
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, Buffer.from(input.state, "base64"));
        const validation = createStructuralIngressValidation(doc, update);
        const fits = crossed.every(({ history, inverseSource }) => validation.check(history, inverseSource));
        validation.dispose();
        const moved = !fits || crossed.some(({ history }) => history.patches.some((patch) => patch.inserted));
        const followed = moved ? followMoves(doc, update, crossed) : null;
        if (followed?.history) log.push({ history: followed.history });
        return Response.json({
          update: Buffer.from(followed?.update ?? update).toString("base64"),
          entry: log.length,
          refused: !fits && !followed,
        });
      } finally {
        doc.destroy();
      }
    },
    async handle(request: Request) {
      const input = Input.parse(await request.json());
      let receipts = sessions.get(input.session);
      if (!receipts) {
        receipts = new Map();
        sessions.set(input.session, receipts);
      }
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, Buffer.from(input.state, "base64"));
        const text = doc.getText("codemirror");
        const intent = decodeTableActionIntent(input.request.intent);
        const focusPlan =
          !("receiptCursor" in intent) && input.request.focus
            ? prepareTableActionFocus(text, intent, decodeTableFocus(input.request.focus), input.request.caret)
            : undefined;
        const original = "receiptCursor" in intent ? receipts.get(intent.receiptCursor) : undefined;
        if ("receiptCursor" in intent && !original) throw new Error("Unknown fixture receipt");
        const inverse = original ? planStructuralInverse(text, original, moveTableFormulas) : undefined;
        const changes = (
          inverse?.changes ??
          ("receiptCursor" in intent ? [] : planTableAction(text, intent, NOTE_TABLE_ACTION_MAX_LENGTH, moveTableFormulas))
        ).toSorted((a, b) => a.from - b.from);
        const before = Y.encodeStateVector(doc);
        const finish = prepareStructuralHistory(text, changes);
        doc.transact(() => {
          for (const change of changes.toReversed()) {
            if (change.to > change.from) text.delete(change.from, change.to - change.from);
            if (change.insert) text.insert(change.from, change.insert);
          }
        });
        const record = finish();
        if ("receiptCursor" in intent) {
          record.inverseOf = intent.receiptCursor;
          record.retained = inverse?.retained ?? false;
        }
        const cursor = `s6t.browser.${receipts.size + 1}`;
        receipts.set(cursor, record);
        logOf(input.session).push({ history: record, inverseSource: original });
        const focus = focusPlan?.(text);
        return Response.json({
          update: Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString("base64"),
          cursor,
          retained: record.retained ?? false,
          entry: logOf(input.session).length,
          focus: focus ? encodeTableFocus(focus) : null,
        });
      } catch (error) {
        return Response.json(
          { message: error instanceof Error ? error.message : "Fixture action rejected", accepted: false },
          { status: 409 },
        );
      } finally {
        doc.destroy();
      }
    },
  };
};
