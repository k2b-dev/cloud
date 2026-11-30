# Template: survey

A public survey in personal Code: anyone with the link answers, signed in or not, on a page without the Cloud
layout. Each answer becomes a task in one Space. The same example appears in Fibel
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

const page = (body: CodeHtml) => html`
  <title>How was the workshop?</title>
  <main class="page narrow">
    <h1>How was the workshop?</h1>
    ${body}
  </main>
`;
const survey = (token: string, answer: Answer, errors: Partial<Answer> = {}) => page(html`
  <p class="muted">Two questions, no sign-in needed</p>
  <form method="post" action="./answer/${token}" class="section">
    <label class="field"><span>How useful was it? (5 = very)</span>
      <select name="rating" required aria-invalid="${errors.rating ? "true" : "false"}">
        <option value="">Choose</option>
        ${RATINGS.map(rating => html`<option value="${rating}" ${rating === answer.rating && raw("selected")}>${rating}</option>`)}
      </select>
      ${errors.rating && html`<small class="error">${errors.rating}</small>`}
    </label>
    <label class="field"><span>What should we change?</span>
      <textarea name="comment" rows="4" aria-invalid="${errors.comment ? "true" : "false"}">${answer.comment}</textarea>
      ${errors.comment && html`<small class="error">${errors.comment}</small>`}
    </label>
    <button class="btn primary">Send</button>
  </form>
`);
const closed = page(html`<p class="notice" data-tone="info">The survey has closed. Thank you for your interest.</p>`);

// Public, without the Cloud layout: the page stands alone, like a form you hand out.
// A public route never sees who is signed in: c.user is always null, also for signed-in visitors. A page that
// recognises its visitors leaves out public; then every signed-in member sees it and c.user names them.
app.get("/", () => (isClosed() ? closed : survey(crypto.randomUUID(), { rating: "", comment: "" })), {
  public: true,
  layout: "plain",
});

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
}, { public: true, layout: "plain" });

export default app;
```
