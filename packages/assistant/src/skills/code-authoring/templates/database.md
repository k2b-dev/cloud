# Template: remember the last run

Personal Code that remembers when it last ran. Copy to `code.ts`, check, test
and submit. It keeps only its own state in `kv`; data people should see or
edit belongs in Grids. The first `kv` call creates a table in the same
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

Save this as `test/remember-run.json`. The fixtures mock ordinary SQL calls;
they never create or change the real database. The first call creates the
helper table, the second reads the JSON text, and the third writes it.

<!-- fixture -->
```json
{
  "version": 1,
  "name": "remembers the last run",
  "now": 1794211200000,
  "seed": 7,
  "mocks": [
    {
      "operation": "db.exec",
      "target": null,
      "input": {
        "sql": "CREATE TABLE IF NOT EXISTS __code_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
        "params": []
      },
      "replies": [
        {
          "ok": true,
          "data": {
            "changes": 0
          }
        }
      ]
    },
    {
      "operation": "db.query",
      "target": null,
      "input": {
        "sql": "SELECT value FROM __code_kv WHERE key = ?",
        "params": [
          "last-run"
        ]
      },
      "replies": [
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
      "input": {
        "sql": "INSERT INTO __code_kv(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        "params": [
          "last-run",
          "\"2026-11-09T08:00:00.000Z\""
        ]
      },
      "replies": [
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
            "operation": "db.exec"
          },
          {
            "operation": "db.query"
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
