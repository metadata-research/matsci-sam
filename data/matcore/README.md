# MatCore source data

This directory contains no MatCore source files. The text of the Material Core
Standard (MatCore) is not distributed with this repository or with the
application build, and the license of this repository does not cover it. An
administrator installs a release of the standard into the database of a host
from files kept outside the repository and grants a members-only community
access to that release. A community without a granted release shows an empty
MatCore catalog.

## Supported releases

| Version | Source artifact                                                                                             | SHA-256                                                            |
| ------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 0.3.0   | HTML page from [matcore.org](https://matcore.org/standard-document-content.html), retrieved 23 October 2026 | `c8ff435591a5535dfb7acb4d24fd810db378e84d95fbf8c6b6e19e746e876689` |
| 0.5.0   | PDF supplied privately and labelled MatCore v0.5.0                                                          | `2a1846512c2bac7982f5b445113a31bdb1dff9fc324ff6b9cb077654584ff0b7` |

The source is attributed to the MatCore working groups, _Material Core Standard
(MatCore)_, with the version number of the release.

## Building a manifest

A manifest is a JSON inventory of the profiles and fields in one release. Each
parser accepts only the artifact with the SHA-256 listed above.

| Release | Parser                                  | Requirements                                                  |
| ------- | --------------------------------------- | ------------------------------------------------------------- |
| 0.3.0   | `scripts/build-matcore-standard.py`     | Python standard library                                       |
| 0.5.0   | `scripts/build-matcore-standard-pdf.py` | Poppler `pdftotext` and the 0.3.0 HTML artifact as a baseline |

Run either parser with `--help` for its arguments. With `--check`, the parser
compares an existing manifest with the artifact and writes nothing.

## Installing a release

```sh
pnpm source:install-matcore \
  --manifest /protected/matcore/standard-0.3.0.json \
  --artifact /protected/matcore/standard-0.3.0.html \
  --vocabulary COMMUNITY_SLUG --actor ADMIN_ID
```

The installer requires absolute paths to private regular files outside the
repository. Release 0.5.0 also requires `--baseline-artifact` with the path of
the 0.3.0 HTML artifact. The installer checks the artifact hash against the
manifest, rebuilds the manifest with the parser, and requires a site
administrator as the actor and a members-only community as the destination.
Without `--apply`, the installation runs in a transaction that is rolled back,
and the command prints the result.

An installed release is not modified by a later installation. Installing the
same release again adds only the grant for the named community. A manifest that
differs from the installed release of the same version is rejected, and the
database is unchanged.

The tests use invented source text. Contributions to this repository must not
include MatCore source text in fixtures, screenshots, or test output. The
[MatCore deployment checklist](../../docs/technical/matcore-deployment.md)
describes installation on a host.
