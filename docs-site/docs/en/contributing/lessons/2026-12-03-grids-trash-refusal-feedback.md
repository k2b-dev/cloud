### Restoration refusals need an actionable message

- **What happened:** A deleted draft that failed current rules showed a generic error and a retry that repeated the refusal. Inline action feedback also shifted the list.
- **Root cause:** The browser discarded the server message and details, and every failure received the same retry action. The trash SSR reader loaded home activity that it then discarded.
- **Error class:** A client erases domain refusal details and treats permanent refusals as transient failures.
- **Guard:** Browser tests cover required, check and unique refusals, configured messages and diagnostic fallbacks without exposed codes, transient and permanent failures, toast layout stability and the absent drafts destination. Integration pins the lean SSR statement count and rejects audit queries on that path.
