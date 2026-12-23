import { importOnDemand } from "../browser/reload";
import type { ViewFormReply } from "../contracts/view-forms";
import type { ViewFormApproval, ViewFormHost, ViewFormSubmission } from "./forms";

type Done = Extract<ViewFormReply, { status: "done" }>;

/**
 * Cloud's approval card for a form's `review` answer, loaded with the first review. Every place passes it as its host's
 * `approval`: the card draws blocks itself, so the block renderer must not import it.
 */
export const loadFormApproval = async (): Promise<ViewFormApproval | undefined> =>
  (await importOnDemand(() => import("./FormApproval")))?.default;

/**
 * A form Cloud issued for a view. The place that shows the view keeps this object with it and may build its host anew at
 * any time: a refused entry spends the ID, and the one issued in its stead takes its place here, as does what became of
 * the latest submission.
 */
export type IssuedForm = { id: string; sent?: ViewFormSubmission };

/**
 * The host of a form Cloud issued for a search preview or a dashboard widget: values go to Cloud's form route as the
 * person, by the issued id. `onDone` gets the answer and its confirmation (the app's summary, else "Sent"), so the place
 * can replace its view. The sending code loads with the first answer, so a page without a form never carries it.
 */
export const issuedFormHost = (
  form: IssuedForm,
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
    const reply = await sending.submitViewForm(form.id, values, confirmation);
    if (reply.status === "done") options.onDone?.(reply, reply.summary ?? messages.formWords(options.locale()).formSent);
    if (reply.status === "failed" && reply.formId) form.id = reply.formId;
    return reply;
  },
  progress: form,
  approval: loadFormApproval,
  ...(options.onEditing ? { onEditing: options.onEditing } : {}),
  ...(options.reload ? { reload: options.reload } : {}),
});
