### Describe page admission as conditions

- **What happened:** The Code page overview described member routes as available to everyone signed in, even when their handlers selected an audience and their data required Read access.
- **Root cause:** The label used only the route's public flag and discarded handler and resource-read conditions.
- **Error class:** A UI treats an entry prerequisite as a complete description of admission.
- **Guard:** Checker tests pin identity and resource-read hints, including empty configured groups, helper calls and the owner-data exception. Render tests require the same conditional labels in the overview and Routes tab in both languages; older versions never promise admission to all members.
