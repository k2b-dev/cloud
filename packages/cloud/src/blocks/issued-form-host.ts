import { importOnDemand } from "../browser/reload";
import type { ViewFormReply } from "../contracts/view-forms";
import type { ViewFormApproval, ViewFormHost } from "./forms";

type Done = Extract<ViewFormReply, { status: "done" }>;

/**
 * Cloud's approval card for a form's `review` answer, loaded with the first review. Every place passes it as its host's
 * `approval`: the card draws blocks itself, so the block renderer must not import it.
 */
export const loadFormApproval = async (): Promise<ViewFormApproval | undefined> =>
  (await importOnDemand(() => import("./FormApproval")))?.default;

/**
 * A refused entry spends its ID, and Cloud issues the same form again. A place keeps the ID it was given and may build
 * its host anew at any time, so the ID to send next is kept here for the page's life.
 */
const reissued = new Map<string, string>();

/**
 * The host of a form Cloud issued for a search preview or a dashboard widget: values go to Cloud's form route as the
 * person, by the issued id. `onDone` gets the answer and its confirmation (the app's summary, else "Sent"), so the place
 * can replace its view. The sending code loads with the first answer, so a page without a form never carries it.
 */
export const issuedFormHost = (
  formId: string,
  options: {
    locale: () => string;
    onDone?: (reply: Done, confirmation: string) => void;
    onEditing?: (editing: boolean) => void;
    reload?: () => void;
  },
): ViewFormHost => ({
  submit: async (values, confirmation) => {
    const loaded = await importOnDemand(() => Promise.all([import("../capabilities/submit-view-form"), import("./form-messages")]));
    if (!loaded) return { status: "failed" };
    const [sending, messages] = loaded;
    const reply = await sending.submitViewForm(reissued.get(formId) ?? formId, values, confirmation);
    if (reply.status === "done") options.onDone?.(reply, reply.summary ?? messages.formWords(options.locale()).formSent);
    if (reply.status === "failed" && reply.formId) reissued.set(formId, reply.formId);
    return reply;
  },
  approval: loadFormApproval,
  ...(options.onEditing ? { onEditing: options.onEditing } : {}),
  ...(options.reload ? { reload: options.reload } : {}),
});
