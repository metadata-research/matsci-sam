# MatCore deployment

A release is deployed to the development site and checked there before the
same commit is deployed to the public site. Each host has its own database,
with its own accounts, memberships, communities, drafts, published entries and
provenance. The MatCore source is installed and the MatCore community is
configured separately on each host. Release commands, backups and recovery
procedures are not part of this repository.

## Database migrations

| Migration                           | Effect                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `0070_matcore_field_workflow`       | Adds source releases and occurrences, fields, private drafts, immutable revisions and provenance events |
| `0071_community_metadata_workspace` | Adds workspace settings and permits metadata fields without a MatCore profile                           |
| `0072_community_content_access`     | Adds community visibility, access requests and source grants for workspaces                             |
| `0073_community_collection_scope`   | Adds optional community scope for new collections and checks the scope of members-only surveys          |

Migration 0071 enables metadata development and MatCore for every vocabulary
that already has rows in `matcoreFields`. Other vocabularies start with both
tools disabled.

Migration 0072 makes each community that contains pinned MatCore source
material members-only and grants it the recorded source releases. Other
communities remain public. The migration stops with an error when protected
source material belongs to a vocabulary without a community, so such a
vocabulary needs a community before the migration runs. After the migration, a
community that contains protected source material cannot be made public or
deleted.

Migration 0073 leaves the scope of existing collections public. The migration
stops with an error when a members-only survey contains terms from another
vocabulary.

A host with a public graph store serves a projection that must not include
records that become members-only. On such a host, external access to the graph
is closed before migration 0072, and the public projection is rebuilt and
checked before access is restored.

## Preparation of a host

1. Record the intended community and vocabulary with their IDs and slugs, the
   membership roles, the workspace settings, the installed source releases and
   any existing MatCore drafts and revisions.
2. Record the applied migrations and the row counts and fingerprints of
   existing drafts, revisions, source releases, provenance events, term links,
   historical MatCore assertions and survey references.
3. Check the source artifact and manifest against the SHA-256 values in
   [`data/matcore/README.md`](../../data/matcore/README.md). Both files stay
   outside the repository and the release directory with permissions that
   exclude other users, and their content does not appear in CI or terminal
   logs.
4. Deploy the release with its backup, migration rehearsal and database
   invariant checks.

## Configuration of the community

A release creates no community, vocabulary, account or membership. A steward
or site administrator selects or creates the community through the application
and configures it in **Manage community**.

1. Under **Content access**, select **Members only** and save.
2. Under **Workspace tools**, enable metadata development and then MatCore.
3. Run the source installer with the absolute paths of the artifact and
   manifest, the vocabulary slug of the community and the account ID of a site
   administrator on that host. The installer runs without `--apply` first and
   rolls back. A second run with `--apply` installs the release.

```sh
pnpm source:install-matcore \
  --manifest /protected/matcore/standard-0.3.0.json \
  --artifact /protected/matcore/standard-0.3.0.html \
  --vocabulary COMMUNITY_SLUG --actor ADMIN_ID
```

The 0.3.0 catalog has 248 source entries in seven profiles. These entries are
reference material. They are not dictionary terms, and the installation
creates no drafts. A contributor creates a private draft with **Propose a
change** on a source entry and resumes it with **Continue my draft**.
**Import all sections as drafts** in My work creates drafts for every section
on request. Fields created with **New metadata field** may have no standard
context, and enabling MatCore assigns no MatCore baseline to existing fields
or terms. A vocabulary that has a field linked to a source keeps its catalog
after MatCore is disabled.

## Checks on each host

The development site is checked first with dedicated test records that are
removed afterwards. The public site is checked with existing content, and a
check that writes or publishes content there requires an agreed contribution.

| Check            | Expected result                                                                                                                                                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Catalog browsing | Version and profile filters, pagination, source definitions, rules and attribution are shown. Browsing creates no drafts, terms or provenance events.                                                                                                          |
| Access           | Anonymous visitors, nonmembers and removed members cannot read private terms, definitions, catalog entries, sources, drafts or exports by URL or API. Public search, activity and graphs omit those records. A member cannot read the draft of another member. |
| Access requests  | A request grants no membership. Approval by a steward grants access, and removal ends it. These controls send no email.                                                                                                                                        |
| Existing drafts  | The owner can open each draft with the same ID, content, citations, source pin and history. Other accounts cannot read it.                                                                                                                                     |
| Proposals        | **Propose a change** creates one draft, and repeated clicks open the same draft. Edits remain after saving, reloading and returning to the source entry.                                                                                                       |
| Publication      | A published proposal keeps its source version, citations and revision of the definition and specification. Local publication is separate from approval by the MatCore working groups.                                                                          |
| Navigation       | Desktop and narrow mobile layouts keep the source version, profile and result page. Sign-in returns to the selected entry.                                                                                                                                     |
| Other content    | The 2025 catalog and its identifiers, existing term metadata, surveys and other communities keep their content and links.                                                                                                                                      |
| Preservation     | Existing rows match the recorded counts and fingerprints. Migrations, settings and test contributions are listed separately.                                                                                                                                   |

The `test:matcore-catalog-ui` script uses an invented source release, removes
its fixtures and runs against a local database. The table above lists the
checks for a host.

For each host, the record of the deployment contains the commit, the migration
results, the community and vocabulary IDs, the source version and hashes, and
the results of the checks.

## Later source releases

Each new MatCore release requires a parser for its artifact and an explicit
mapping of its fields to existing identities. Deployment does not fetch the
MatCore website or move existing drafts to a new release. Earlier source pins
and their citations remain unchanged when a release is added.
