# Official DATEV master data examples

Unmodified CP1252 CSV files from DATEV's
[sample archive](https://developer.datev.de/assets/Musterdaten_DATEV_Format_0_7f9322b9cc.zip),
retrieved 2026-11-30 through the DATEV Developer Portal's **DATEV-Format → Sample data** page.
They contain DATEV's example data, not consumer exports. Tests read these local
files without network access.

| File | SHA-256 |
| --- | --- |
| `EXTF_DebKred_Stamm.csv` | `cbc62d6efa069eea197b5934a67ca935d1a7bc10519cd667ce464159b58f9b80` |
| `EXTF_Sachkontobeschriftungen.csv` | `02c64ba8f697cffea2da05ed8ea1a5b9b131d92df26b1dfcd20504fcea198a9b` |

The 16/5 sample has 254 columns and four rows. The 20/3 sample has four columns
and 52 rows. Headings differ from the portal's prose table, including
`Adressattyp`/`Adressatentyp` and `SprachId`/`Sprach-ID`. Both describe the same
positional formats. These examples independently guard the reader's mapping.
