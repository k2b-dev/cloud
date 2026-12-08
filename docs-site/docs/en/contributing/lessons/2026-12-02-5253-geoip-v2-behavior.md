### Port behavior coverage with the screen that owns the interaction

- **What happened:** The v2 sign-in locations upload had server-render coverage but no behavior tests; its recovery cases still exercised the retired v1 component.
- **Root cause:** The screen migration copied the interaction logic without moving its behavior tests to the component used by the route.
- **Error class:** A UI migration leaves behavior coverage attached to an unused implementation.
- **Guard:** `signin/SignInLocations.behavior.test.tsx` mounts the v2 component with a frozen clock and scripted upload, picker, confirmation and status responses. It covers progress, size refusals, sign-in recovery, same-file busy retry, lost-answer reconciliation, cancellation, offline state and reset outcomes. The `behavior-tests` rule verifies that the root runner discovers the file.
