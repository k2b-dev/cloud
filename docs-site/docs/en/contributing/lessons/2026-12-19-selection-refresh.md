### Background Refresh Interrupted Selection Actions

- **What happened:** Selection buttons flashed during a mailbox refresh and repeated their labels on hover.
- **Root cause:** Mail disabled actions for every list request. The status row rebuilt buttons for new action objects and set a browser hint even when a label was visible.
- **Error class:** A background refresh disrupts controls that remain available to the user.
- **Guard:** Mail browser tests hold a refresh open and check that the original action stays mounted and enabled. They also check checkbox alignment and tooltips in wide and narrow views.
