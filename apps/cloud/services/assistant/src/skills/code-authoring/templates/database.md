# Template: remember the last run

Personal Code that remembers when it last ran. Copy to `code.ts`, check, test
and submit. It keeps only its own state in `kv`; data people should see or
edit belongs in Grids. The first `kv.set` creates a table in the same
Code-owned SQLite database as `db`. State survives later versions.

<!-- check: personal -->
```ts
import { app, kv } from "@sdk";

app.schedule({ cron: "0 8 * * *", timeZone: "UTC", name: "remember-run", title: "Remember the last run" }, async () => {
  const previous = await kv.get<string>("last-run");
  console.log({ previous });
  await kv.set("last-run", new Date().toISOString());
});
export default app;
```

Save this as `test/remember-run.json`. These fixtures mock database replies
without matching SQL text. They stand in for existing state and successful
writes and never change the real database. The helper's SQL is an implementation
detail, not an authoring contract.

<!-- fixture -->
```json
{
  "version": 1,
  "name": "remembers the last run",
  "now": 1794211200000,
  "seed": 7,
  "mocks": [
    {
      "operation": "db.query",
      "target": null,
      "replies": [
        {
          "ok": true,
          "data": [
            {}
          ]
        },
        {
          "ok": true,
          "data": [
            {
              "value": "\"2026-11-08T08:00:00.000Z\""
            }
          ]
        }
      ]
    },
    {
      "operation": "db.exec",
      "target": null,
      "replies": [
        {
          "ok": true,
          "data": {
            "changes": 0
          }
        },
        {
          "ok": true,
          "data": {
            "changes": 1
          }
        }
      ]
    }
  ],
  "runs": [
    {
      "entrypoint": "remember-run",
      "expect": {
        "ok": true,
        "calls": [
          {
            "operation": "db.query"
          },
          {
            "operation": "db.query"
          },
          {
            "operation": "db.exec"
          },
          {
            "operation": "db.exec"
          }
        ]
      }
    }
  ]
}
```

A write does not make a later external effect idempotent. Give that effect its
own stable retry key. For SQL and atomic updates, read [Data](../references/data.md).
