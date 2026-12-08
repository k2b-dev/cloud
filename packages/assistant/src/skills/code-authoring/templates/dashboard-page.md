# Template: dashboard page

Dashboard page of a mailbox's Code: open work by status and the conversations that need action. The page reads live data on each request and changes nothing. Pages of resource Code open for every signed-in member, so it shows mailbox data only to members of one group. A refresh tag loads it again every minute.

Owner: the Code of a mailbox. Copy it into `code.ts`, replace the fictional IDs and names, then check, test and submit as usual.

<!-- check: resource mail.mailbox -->
```ts
import { app, html, owner } from "@sdk";

// Fictional ID of the group that may see this mailbox's data.
const TEAM = "00000000-0000-4000-8000-0000000000aa";

const LIMIT = 50;
const count = (items: readonly unknown[], hasMore: boolean) => (hasMore ? `${items.length}+` : String(items.length));

app.use(async (c, next) => {
  if (!c.user?.groupIds.includes(TEAM))
    return c.json({ error: "Forbidden" }, 403);
  return next();
});

app.get("/", async () => {
  const [{ data: needsAction, page: needsActionPage }, { data: waiting, page: waitingPage }, { data: unassigned, page: unassignedPage }] = [
    await owner.conversation.list({ view: "needs_action", limit: LIMIT }),
    await owner.conversation.list({ view: "waiting", limit: LIMIT }),
    await owner.conversation.list({ view: "unassigned", limit: LIMIT }),
  ];
  return html`
    <title>Mailbox overview</title>
    <main class="page">
      <h1>Mailbox overview</h1>
      <p class="muted">Open work right now</p>
      <div class="stats">
        <div class="stat"><span>Needs action</span><strong>${count(needsAction, needsActionPage?.hasMore ?? false)}</strong></div>
        <div class="stat"><span>Waiting</span><strong>${count(waiting, waitingPage?.hasMore ?? false)}</strong></div>
        <div class="stat"><span>Unassigned</span><strong>${count(unassigned, unassignedPage?.hasMore ?? false)}</strong></div>
      </div>
      <div class="grid">
        <section class="section">
          <h2>Needs action</h2>
          ${needsAction.length === 0
            ? html`<p class="muted">Nothing needs action.</p>`
            : html`<div class="scroll"><table class="table">
                <thead><tr><th>Subject</th><th>People</th><th class="num">Messages</th><th>State</th></tr></thead>
                <tbody>${needsAction.slice(0, 20).map(item => html`
                  <tr>
                    <td>${item.title}</td>
                    <td>${item.participants}</td>
                    <td class="num">${item.messageCount}</td>
                    <td>${item.unread && html`<span class="badge" data-tone="info">Unread</span>`}</td>
                  </tr>`)}
                </tbody>
              </table></div>`}
        </section>
      </div>
    </main>
    <meta http-equiv="refresh" content="60">
  `;
});

export default app;
```
