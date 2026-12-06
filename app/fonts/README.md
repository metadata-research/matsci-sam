# IBM Plex fonts

This directory contains the IBM Plex weights used by the application as
unmodified WOFF2 files from the complete webfont distributions in
[IBM/plex](https://github.com/IBM/plex/tree/bf260093582f04622aacc1e9f9ca604d7ccd0c42).

| Family         | Weights                         |
| -------------- | ------------------------------- |
| IBM Plex Sans  | Regular, Medium, SemiBold, Bold |
| IBM Plex Serif | Medium, SemiBold, Bold          |
| IBM Plex Mono  | Regular, Medium                 |

`app/layout.tsx` loads the files with `next/font/local`. The files are not
subset, and the build does not download fonts.

`sources.json` records the upstream URL, SHA-256 and size in bytes of each file.
`LICENSE.txt` is the upstream SIL Open Font License, which must accompany the
fonts.
