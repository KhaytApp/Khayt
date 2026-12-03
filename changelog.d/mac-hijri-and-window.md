### Fixed

- **Mac: the Hijri date prints on invoices again.** "Show Hijri date" (on by default) did nothing on the Mac — its invoice engine was handed an empty Hijri date, so no Mac invoice ever carried one. The Umm al-Qura formatter now lives in `lib/hijri-date.js`, shared by the desktop and the Mac, so both print the same date.
- **Mac: the Appearance switch says what it does.** It was labelled "Use the redesigned window", but turning it on brought back the old navy window. It now reads "Use the classic navy window", in all nine languages.
