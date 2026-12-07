### Describe page admission as conditions

- **What happened:** The Code page overview described member routes as available to everyone signed in, even when Code could restrict access.
- **Root cause:** The label treated sign-in as a complete description of admission.
- **Error class:** A UI treats an entry prerequisite as a complete description of admission.
- **Guard:** Access labels state only platform-enforced conditions; no static deny inference. Render tests pin GET and POST wording in both languages and one generic page-access sentence in the Rights tab.
