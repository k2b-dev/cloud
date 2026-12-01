# Template: survey

A public survey in personal Code: anyone with the link answers, signed in or not, on a card in the frame of the
Cloud's visitor pages. Each answer becomes a task in one Space. The same example appears in Fibel
(`/en/docs/platform/code-sdk#where-a-page-appears`); CI keeps both copies identical.

Owner: personal Code. Copy it into `code.ts`, replace the fictional Space ID, the closing date and the questions,
then check, test and submit as usual. Public routes need the `public_routes` policy classification; by default a
Cloud administrator approves the version.

A public route has no visitor: `c.user` is `null`, also for signed-in people. The page still reads and writes with
this Code's rights, so it shows only the form and never earlier answers. Each form carries its own token in its
address: sending the same form again after a lost answer creates one task, and two people never share one.

<!-- code-survey-example -->
<!-- check: personal -->
```ts
import { app, html, raw, spaces, type CodeHtml } from "@sdk";

// Fictional Space ID; read the real one with spaces.space.list and keep it as a constant.
const SPACE_ID = "Spc001";
const space = spaces.space(SPACE_ID);
// The last day for answers (UTC).
const CLOSES = "2026-12-31";
const RATINGS = ["5", "4", "3", "2", "1"];
type Answer = { rating: string; comment: string };
const isClosed = () => new Date().toISOString().slice(0, 10) > CLOSES;

// The page's own look on the visitor card: 24 px inside (16 px in a narrow frame), room between the questions, the
// browser's own choices in the Cloud's accent colour and a text field for a few lines.
const page = (body: CodeHtml) => html`
  <title>How was the workshop?</title>
  <style>
    .page { padding: 24px 24px 28px; }
    @media (max-width: 479px) { .page { padding: 20px 16px 28px; } }
    .field + .field { margin-top: 20px; }
    fieldset.field { min-width: 0; margin: 0; padding: 0; border: 0; }
    legend { margin-bottom: 6px; padding: 0; color: var(--k2-text-2); font: 500 13px/20px var(--k2-font); }
    .choices { display: grid; gap: 6px; }
    .choices label { display: flex; align-items: center; gap: 8px; cursor: pointer; }
    input[type="radio"], input[type="checkbox"] { width: 16px; height: 16px; margin: 0; accent-color: var(--k2-primary); }
    textarea { min-height: 84px; }
  </style>
  <main class="page narrow">
    <h1>How was the workshop?</h1>
    ${body}
  </main>
`;
const survey = (token: string, answer: Answer, errors: Partial<Answer> = {}) => page(html`
  <p class="muted">Two questions, no sign-in needed</p>
  <form method="post" action="./answer/${token}">
    <fieldset class="field">
      <legend>How useful was it? (5 = very)</legend>
      <div class="choices">
        ${RATINGS.map(rating => html`<label><input type="radio" name="rating" value="${rating}" required ${rating === answer.rating && raw("checked")}>${rating}</label>`)}
      </div>
      ${errors.rating && html`<small class="error">${errors.rating}</small>`}
    </fieldset>
    <label class="field"><span>What should we change? <small class="muted">optional</small></span>
      <textarea name="comment" aria-invalid="${errors.comment ? "true" : "false"}">${answer.comment}</textarea>
      ${errors.comment && html`<small class="error">${errors.comment}</small>`}
    </label>
    <button class="btn primary">Send</button>
  </form>
`);
const closed = page(html`<p class="notice" data-tone="info">The survey has closed. Thank you for your interest.</p>`);

// Public: the page stands in the frame of the Cloud's visitor pages, for everyone who opens it.
// A public route never sees who is signed in: c.user is always null, also for signed-in visitors. A page that
// recognises its visitors leaves out public; then every signed-in member sees it and c.user names them.
app.get("/", () => (isClosed() ? closed : survey(crypto.randomUUID(), { rating: "", comment: "" })), { public: true });

app.post("/answer/:token", async c => {
  // The check: answers count only while the survey is open.
  if (isClosed()) return closed;
  // A changed address starts a new form.
  const token = /^[0-9a-f-]{36}$/.test(c.req.param("token")) ? c.req.param("token") : crypto.randomUUID();
  const form = await c.req.formData();
  const answer: Answer = { rating: String(form.get("rating") ?? ""), comment: String(form.get("comment") ?? "").trim() };
  const errors: Partial<Answer> = {};
  if (!RATINGS.includes(answer.rating)) errors.rating = "Choose a rating.";
  if (answer.comment.length > 1000) errors.comment = "Keep it under 1,000 characters.";
  if (Object.keys(errors).length) return survey(token, answer, errors);
  await space.task.create({
    title: `Workshop feedback: ${answer.rating} of 5`,
    ...(answer.comment ? { description: answer.comment } : {}),
    idempotencyKey: `survey:${token}`,
  });
  return page(html`<p class="notice" data-tone="ok">Your answer arrived. You can close this page.</p>`);
}, { public: true });

export default app;
```
