### Partial updates preserve absent fields

- **What happened:** A description-only Project update was rejected for a writer.
- **Root cause:** The partial update schema inherited creation defaults for omitted fields.
- **Error class:** Applying creation defaults to a partial update.
- **Guard:** The tests of the Project routes checked this until Projects went away. Test the same for every partial update: the exact fields passed to the service, the refusal of an empty update, explicit empty values, and that omitted fields remain unchanged.
