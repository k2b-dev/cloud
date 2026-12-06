### Generated template pages must retain the installation language

- **What happened:** Invoice template pages used English labels and money formatting inside a German Cloud shell. The template recovery notice also appeared above the Code heading, and long fallback event labels overflowed the overview column.
- **Root cause:** Both localized templates embedded the same fixed English source. The recovery notice bypassed the shared Code content and rendered before its heading. Overview table labels were forced onto one line.
- **Error class:** Generated content loses its locale; host feedback bypasses the shared content boundary; unbounded table text.
- **Guard:** The native invoice acceptance checks English and German runner pages and formatted amounts. Compiled-worker tests check both localized sources. Shared Code render tests keep the host footer inside empty and installed content; Grids render and browser tests pin the inset recovery notice and long event labels within their overview column.
