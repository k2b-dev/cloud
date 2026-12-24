### Two tests counted work that started before their window

- **What happened:** A Chat statement budget failed with 15, 28 and 23 instead of 21, 22 and 23 statements. A global search test counted two form requests in WebKit instead of one.
- **Root cause:** The message sent before the measurement had started a pass of the notification outbox, and its six statements landed in a later window. The first opened page still sent its delayed preview request after the counter was set up.
- **Error class:** A counter includes background work that belongs to the setup.
- **Guard:** The Chat test stops the outbox wake before it sends, so its budget holds only the request. The search test leaves the first page before it starts to count.
