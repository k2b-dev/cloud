### A local profile cannot prove an agent identity

- **What happened:** An editor bridge needed to distinguish a person's login from an agent account, but Core's self-service and OAuth UserInfo routes required a person.
- **Root cause:** A local profile describes how to obtain credentials, while the actual request may use a different credential source. Neither its name nor a locally decoded token establishes the server's authenticated actor.
- **Error class:** A client derives authority from local labels rather than verified request identity.
- **Guard:** `identity.test.ts` exercises the mounted Core route for users, agents, legacy standalone accounts, delegated personal keys, resource credentials and rejected credentials. The integration guard checks real credentials and account disablement; the Core access guard confines the entry exception to the exact self-identity path.
