### Large Code call inputs must not enlarge FileRefs

- **What happened:** Invoice XML was generated successfully, but Code received `invalid_app_response` instead of its FileRef. After that was fixed, the upload lost its base target and Grids correctly refused it.
- **Root cause:** Core encrypted the entire generating call, including the XML input, inside a reference limited to 8192 characters. Stream continuation also omitted the original target and named resources.
- **Error class:** A bounded reference embeds an independently bounded payload whose encoded size exceeds the reference budget; a transport continuation drops resource context.
- **Guard:** The capability stream regressions exercise resource context across write, status and abort, plus a large input, retry rebinding and missing or mismatched encrypted snapshots. The Grids runtime acceptance transfers generated invoice XML through the real runner.
