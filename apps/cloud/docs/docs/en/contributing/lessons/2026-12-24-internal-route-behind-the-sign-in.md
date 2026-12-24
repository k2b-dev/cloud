### A signed internal route was mounted behind the sign-in

- **What happened:** `cld admin apps migration status --strict` never succeeded. Core answered every signed key probe with 401 "Authentication required", so each app reported an incomplete probe.
- **Root cause:** Core mounted the probe route, but its list of public routes did not name it. The access gate asked for a Cloud session before the route could check the proof. The integration test built its own router without the gate, and a second list in the access test missed the same route.
- **Error class:** A declaration beside the mounted routes misses one of them, and the test rebuilds the mount without the part that fails.
- **Guard:** Core's router is a module of its own. `router.test.ts` reads the mounted routes and requires each one in the `_internal` namespace to pass the access gate. The migration integration test now sends its probes through that gate.
