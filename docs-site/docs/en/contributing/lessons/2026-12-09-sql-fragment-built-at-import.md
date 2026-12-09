### The FreeIPA app failed to load because a module built SQL at import

- **What happened:** After the source takeover reached `feat/freeipa`, six FreeIPA test files failed with "sql used before platform start". Each of them imported the takeover store in `accounts/switch.ts`, directly or through a route.
- **Root cause:** `switch.ts` built two reusable SQL fragments as module constants. A `sql` tagged template on the platform client asks for the database when it is built, not when it runs, so importing the module before `start()` threw.
- **Error class:** Helper imports initialize unrelated runtime state.
- **Guard:** Rule `module-sql` in `scripts/checks/module-sql.ts` flags a `sql` tagged template that runs while a module loads, outside any function. A top-level `await` stays allowed for scripts that start the platform first. The fragments are now functions that build the SQL when a query runs.
