### Two links pointed at the same Files folder

- **What happened:** The folder selection check could open the create action after the sidebar gained a permanent heading.
- **Root cause:** The test matched the first link by address. The create action shared the folder address and needed the same navigation guard as the tree.
- **Error class:** Different intents share an address and a test cannot distinguish them.
- **Guard:** `workspace-navigation.behavior.test.tsx` targets the folder inside the tree and checks the requested content. The upload test waits for the transfer to start before navigating.
