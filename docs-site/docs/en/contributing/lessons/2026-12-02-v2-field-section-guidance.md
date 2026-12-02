### Detail forms had no documented section container

- **What happened:** The primitive reference listed rows and read-only content inside `Section`, leaving application authors without a supported place for fields under a detail heading.
- **Root cause:** `Section` already accepts fields, but its documented child list omitted `Field` and `Field.Row`.
- **Error class:** Incomplete composition guidance.
- **Guard:** The Section and Field references now name the supported composition, and the forms topic explains when to use Section or Band. Existing field-row browser tests retain the control and message alignment; documentation checks validate the references.
