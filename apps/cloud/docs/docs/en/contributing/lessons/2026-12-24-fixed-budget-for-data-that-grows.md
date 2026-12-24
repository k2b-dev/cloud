### The Apps page spent its budget on the capability catalog

- **What happened:** Administration › Apps showed no traffic and no errors in installations with many apps. The provider search was reported as unavailable.
- **Root cause:** To find the providers, the page read the whole capability catalog and charged it to a budget of 512 KiB per page view. A full installation's catalog has about 1.5 MB. The tests used a catalog with one to nine small apps.
- **Error class:** A fixed budget is charged with data that grows with the installation, and no test runs at the size of a full installation.
- **Guard:** The page asks only for the declared role of each app, and only the providers' answers count towards the budget. `app-status.test.ts` reads the figures with a catalog of 22 apps and more than 1.5 MB.
