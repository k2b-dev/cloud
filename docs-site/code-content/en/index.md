---
title: Automate Cloud with feat/code
navTitle: Get started
section: Start
order: 10
description: Build a dashboard, run a schedule or handle an event in TypeScript. Combine the apps on your installation and add AI when you need it.
tags: [code, automation, typescript, pages, dashboards, events, schedules, ai]
updated: 2026-12-13
---

# Automate Cloud with feat/code

Use TypeScript to connect the apps on your Cloud, including apps you build.
Your installation generates [one SDK](/en/code/api) from the operations those
apps expose. Start with a trigger and choose what happens next.

| Start when | Build |
| --- | --- |
| Someone opens a page | [A dashboard of open tasks](#build-a-task-dashboard) |
| Someone submits a form | [A request form that creates tasks in Spaces](/en/code/use-cases#give-a-team-a-form-that-files-tasks) |
| A deadline approaches | [A scheduled check for tasks due tomorrow](/en/code/use-cases#assign-tasks-due-tomorrow-and-notify-the-team-chat) |
| An app publishes an event | [An inbox rule that tags invoices](/en/code/shared-inbox) |
| An external service calls Cloud | [A webhook that accepts updates](/en/code/use-cases#receive-a-webhook) |

AI is optional. A schedule, a form and a dashboard can all run on ordinary
rules. Use [AI for decisions or text](#add-ai) when the input needs interpretation.

## Build a task dashboard

This page counts active tasks in a Space each time you open it. It reads
data as you and only shows the count to your account.

### 1. Create a personal project

You need Code editor access and permission to view the Space. With the
[Cloud CLI](/en/docs/operations/cli-administration) connected to your installation,
install the Code commands once, then find your Space ID and create the project.

```bash
cld plugins install code
cld --json account whoami
cld spaces ls --json
cld code init --title "Task dashboard"
```

Use the Code ID printed by `init` to open `code/me/<id>/`. Run `cld code sdk pull`
there to get the types for your installation.

### 2. Return a page

Replace the starter schedule in `code.ts` with this handler. Replace
`Spc001` with the Space ID and `u_example` with the [immutable user ID](/en/docs/platform/code-sdk#check-access)
from the `id` field of `account whoami`. The access check runs before the first read.

```ts
import { app, html, spaces } from "@sdk";

app.get("/", async (c) => {
  if (c.user?.id !== "u_example") {
    return c.text("Private dashboard", 403);
  }

  const { data: tasks, page } = await spaces.task.list({
    spaceId: "Spc001",
    status: "active",
    limit: 50,
  });

  const count = page?.hasMore ? "50+" : tasks.length;
  return html`
    <title>Task dashboard</title>
    <main class="page narrow">
      <h1>Active tasks</h1>
      <p>${count}</p>
    </main>
  `;
});

export default app;
```

### 3. Check and switch on

Run `cld code check` in the same folder. Look for the GET route and
`spaces.task.list`. The dashboard needs one read and no writes.

Save this [test case](/en/docs/platform/test-code#write-a-case) as
`test/private.json`. It simulates a different visitor and checks that the
page denies access before reading any tasks.

```json
{
  "version": 1,
  "name": "Private dashboard",
  "now": 1893571200000,
  "seed": 42,
  "mocks": [],
  "runs": [{
    "entrypoint": "route:GET:/",
    "input": {
      "method": "GET", "path": "/", "params": {}, "query": "",
      "contentType": "text/plain", "body": "",
      "user": {
        "id": "u_other", "username": "sam", "name": "Sam",
        "kind": "user", "groupIds": [], "groupNames": []
      }
    },
    "expect": {
      "ok": true, "calls": [],
      "value": { "kind": "text", "status": 403, "body": "Private dashboard" }
    }
  }]
}
```

For the first two cases below, use your ID and add a mock for `spaces.task.list` with `target: null`.

| Test input | Expected response |
| --- | --- |
| Your login, empty list | **Active tasks** shows **0** |
| Your login, 50 tasks and another page | **50+** |
| Another login | **403** before the Spaces call |

```bash
cld code test
cld code submit
```

Review the version and wait for any approval your installation requires.
Run `cld code activate`, confirm the permissions and open `/code/<id>/`
with the Code ID from `code.json`. Reload after completing a task to refresh
the count. Inspect calls with `cld code runs`.

To add a chart, table or input, use the [page kit](/en/docs/platform/code-sdk#the-kit).
To build from a description, ask Gustav for the same dashboard and review
the proposed version in your browser.

## SDK reference

| Method | Use |
| --- | --- |
| `app.get` | Read a page or return JSON on request. |
| `app.post` | Process a form or receive an unsigned webhook. Verify the event with the sender’s API before acting. |
| `app.on` | Handle an [app event](/en/docs/platform/code-sdk#react-to-resource-events). Personal Code passes a handle first, e.g. `app.on(spaces.space("Spc001"), "spaces.item.due", handler)`. |
| `app.schedule` | Run on a [recurring local schedule](/en/docs/platform/code-sdk#schedule-a-recurring-local-time). |
| `app.use` | Check access before matching routes registered after the middleware. |

## Add AI

| Operation | Example |
| --- | --- |
| `core.ai.decide` | [Classify a message](/en/code/shared-inbox#write-the-rule-in-typescript) and tag it when it meets a confidence threshold. |
| `core.ai.generate` | [Summarize overdue tasks](/en/code/use-cases#get-a-monday-report-in-your-gustav-chat) or [extract fields from a file](/en/code/use-cases#let-ai-read-invoice-attachments). |

The default policy requires administrator approval for AI. Actions that
require a person's confirmation stay with that person. For example, Code
can prepare a reply for someone to review and send.

## Who the Code runs as

| Owner | Access during a run |
| --- | --- |
| Personal | Your current permissions |
| Resource, such as a mailbox | The resource's service account |
| Application | The application's service account |

A target manager shares View or Edit with the service account. Version approval
and resource access are [separate controls](/en/code/control). For pages,
[check who can read the result](/en/docs/platform/code-sdk#who-may-see-what-a-page-read).

## Your data

Keep shared records in their apps. Use [`kv`](/en/docs/platform/code-sdk#key-value) for a private checkpoint. For a weekly
snapshot, each lasting Code has its own [SQLite database](/en/docs/platform/code-sdk#database).
It survives version changes and is deleted with the Code or its owner.

| Method | Use |
| --- | --- |
| `db.query` | Read rows. Bind values with `?`. |
| `db.exec` | Write one statement or change the schema. |
| `db.batch` | Commit several statements together. |

Check the storage limit on the Code page if a write returns `code_db_full`.
One-off chat runs have no persistent database.
