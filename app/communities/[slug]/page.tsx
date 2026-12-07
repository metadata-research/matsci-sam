import { TermSampleBadge } from "@/components/term/sample-notice"
import { compareCommunityContributions } from "@/lib/community-contribution-order"
import { CommunityContributions } from "@/components/communities/contributions"
import {
  communityDefinitionContributions,
  type CommunityContribution
} from "@/lib/community-contributions"
import { proposalStatusLabels } from "@/lib/community-standard-types"
import { CommunityReviewHome } from "@/components/communities/review-home"
import { CommunityReviewSession } from "@/components/communities/review-session"
import { CommunityReviewSettings } from "@/components/communities/review-settings"
import { cache } from "react"
import {
  CommunityAccessSettings,
  CommunityAccessRequests,
  RequestCommunityAccess
} from "@/components/communities/access-controls"
import Link from "next/link"
import { communityJoinLinkEnabled } from "@/lib/community-join-link"
import { notFound, redirect } from "next/navigation"
import type { Metadata } from "next"
import { SITE_NAME } from "@/lib/site"
import {
  communityBySlug,
  communityInvitations,
  communityRoster,
  communityWorklist,
  membershipIn
} from "@/lib/community-queries"
import {
  collectionsWithCounts,
  communityCollectionVocabularyCounts,
  type CommunityCollectionVocabularyCount
} from "@/lib/kos-queries"
import { studiesOfCommunity } from "@/lib/study-queries"
import { getCurrentUser } from "@/lib/current-user"
import {
  invitationOutcome,
  mayManageCommunity,
  studyAcceptsParticipants,
  studyState,
  mayRunCommunity,
  maySetCommunityMember,
  maySetCommunityRole,
  mayViewRoster
} from "@/lib/communities"
import {
  collectionPath,
  communitiesIndexPath,
  studyPath,
  vocabularyPath
} from "@/lib/public-identifiers"
import { formatDate } from "@/lib/date"
import { trpc } from "@/trpc/server"
import { Badge } from "@/components/ui/badge"
import { PublicProfileName } from "@/components/public-profile-name"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { WorkspaceSettings } from "@/components/communities/workspace-settings"
import { CommunityWork } from "@/components/communities/community-work"
import { CommunityNavigation } from "@/components/communities/community-navigation"
import { CommunityStandardWorkspace } from "@/components/metadata-workspace/community-standard-workspace"
import { matcoreProfileSchema } from "@/lib/matcore-workflow-types"
import { matcoreCatalogHref } from "@/lib/matcore-catalog-navigation"
import { OnThisPage } from "@/components/on-this-page"
import { CommunityRecordFields } from "@/components/communities/record-fields"
import { communityMetadataFields } from "@/lib/community-metadata"
import {
  communityMetadataProfileIri,
  communityMetadataProfilePath
} from "@/lib/community-metadata-iri"
import { vocabularyTerms } from "@/app/vocabulary/_data"
import { termPath } from "@/lib/public-identifiers"
import {
  AddCollection,
  AddPerson,
  EditCommunity,
  InvitationActions,
  CreateStudy,
  CreateWorklistCollection,
  GenerateWalkthrough,
  InvitePerson,
  JoinLink,
  LeaveCommunity,
  RemoveCollection,
  RemovePerson,
  RetireCommunity,
  SetRole
} from "@/components/communities/controls"

// Wrapped so generateMetadata and the body share one query rather than running
// it twice, which app/collections/[slug]/page.tsx neglects to do.
const loadCommunity = cache(async (slug: string, viewerId: number | null) =>
  communityBySlug(slug, viewerId)
)

export async function generateMetadata({
  params
}: {
  params: Promise<{ slug: string }>
}): Promise<Metadata> {
  const { slug } = await params
  const user = await getCurrentUser()
  const community = await loadCommunity(slug, user?.id ?? null)

  return {
    title: community ? `${community.title} | ${SITE_NAME}` : SITE_NAME,
    description: community?.description ?? undefined,
    robots:
      community?.visibility === "members"
        ? { index: false, follow: false }
        : undefined
  }
}

export default async function CommunityPage({
  params,
  searchParams
}: {
  params: Promise<{ slug: string }>
  searchParams: Promise<{
    view?: string
    profile?: string
    offset?: string
    contributionOffset?: string
    release?: string
    source?: string
    q?: string
    content?: string
    layout?: string
    standard?: string
    round?: string
    item?: string
    edition?: string
    manage?: string
    target?: string | string[]
    action?: string
    type?: string
    status?: string
  }>
}) {
  const { slug } = await params
  const user = await getCurrentUser()
  const community = await loadCommunity(slug, user?.id ?? null)
  if (!community) notFound()
  const access = await trpc.communities.access({ communityId: community.id })
  if (!access.canRead)
    return (
      <main className="px-4 py-8">
        <section className="mx-auto flex w-full max-w-5xl flex-col gap-6">
          <Link
            href={communitiesIndexPath}
            className="text-sm underline underline-offset-4"
          >
            Communities
          </Link>
          <h1 className="break-words text-4xl font-bold">{community.title}</h1>
          <RequestCommunityAccess access={access} signedIn={Boolean(user)} />
        </section>
      </main>
    )
  const query = await searchParams
  let view = query.view ?? "vocabulary"
  if (
    ![
      "quickstart",
      "review",
      "overview",
      "vocabulary",
      "work",
      "collections",
      "people",
      "surveys",
      "settings",
      "contributions",
      "proposals",
      "releases"
    ].includes(view)
  )
    notFound()
  const workPath = `/communities/${community.slug}?view=work`
  const membership = user ? await membershipIn(community.id, user.id) : null
  const workspace = await trpc.matcoreWorkflow.workspace({
    vocabularySlug: community.vocabularySlug
  })
  const standardsEnabled =
    workspace.metadataEnabled || workspace.hasMatcoreCatalog

  if (!standardsEnabled && ["proposals", "releases"].includes(view)) notFound()
  if (view === "vocabulary" && query.content === "contributions")
    view = "contributions"
  const contributionView =
    ["contributions", "proposals"].includes(view) ||
    (view === "review" &&
      query.content === "contributions" &&
      !query.round &&
      !query.manage)
  const browseTerms =
    view === "vocabulary" && (!standardsEnabled || query.content === "terms")
  if (
    query.q !== undefined &&
    (query.q.length > 200 || /[\u0000-\u001f\u007f]/.test(query.q))
  )
    notFound()
  const allTerms = browseTerms
    ? await vocabularyTerms(community.vocabularySlug, user?.id ?? null)
    : []
  const terms = allTerms.filter((term) =>
    term.term
      .toLocaleLowerCase()
      .includes((query.q ?? "").trim().toLocaleLowerCase())
  )

  const isAdmin = mayManageCommunity(user ?? null)
  const canManageWork = access.canManage || workspace.canManage
  const showSettings = isAdmin || canManageWork
  if (view === "settings" && !showSettings) notFound()
  if (
    query.content &&
    !["terms", "fields", "contributions"].includes(query.content)
  )
    notFound()
  if (query.manage && query.manage !== "1") notFound()
  if (view === "review" && query.manage && !canManageWork) notFound()
  const hasCatalog = workspace?.hasMatcoreCatalog ?? false
  const catalogPath = matcoreCatalogHref(community.slug)
  const profile = query.profile
    ? matcoreProfileSchema.safeParse(query.profile)
    : null
  const offset = query.offset ? Number(query.offset) : 0
  if (
    view === "vocabulary" &&
    standardsEnabled &&
    ((profile && !profile.success) ||
      (query.layout !== undefined &&
        !["list", "hierarchy"].includes(query.layout)) ||
      (query.offset !== undefined && !/^\d+$/.test(query.offset)) ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 10000 ||
      (query.source &&
        !query.release &&
        query.standard !== "working" &&
        query.standard !== "release") ||
      (query.q !== undefined &&
        (query.q.length > 200 || /[\u0000-\u001f\u007f]/.test(query.q))))
  )
    notFound()
  if (view === "vocabulary" && !hasCatalog && query.release) notFound()
  if (
    query.standard &&
    !["reference", "working", "release"].includes(query.standard)
  )
    notFound()
  if (
    query.edition &&
    (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      query.edition
    ) ||
      query.standard !== "release")
  )
    notFound()
  const standard =
    standardsEnabled &&
    [
      "vocabulary",
      "contributions",
      "proposals",
      "releases",
      "quickstart",
      "review",
      "settings"
    ].includes(view)
      ? await trpc.matcoreWorkflow
          .standard({
            vocabularySlug: community.vocabularySlug,
            referenceReleaseId: query.release,
            releaseId: query.edition
          })
          .catch((error: unknown) => {
            if (
              ["NOT_FOUND", "BAD_REQUEST"].includes(
                (error as { code?: string }).code ?? ""
              )
            )
              notFound()
            throw error
          })
      : null
  if (standard && query.standard === "release" && !query.edition) {
    const latest = standard.releases[0]
    redirect(
      matcoreCatalogHref(
        community.slug,
        latest
          ? {
              standard: "release",
              edition: latest.id,
              releaseId: latest.referenceReleaseId ?? undefined
            }
          : { standard: "working", releaseId: query.release }
      )
    )
  }
  if (standard && query.source) {
    const entries =
      query.standard === "release"
        ? (standard.selectedRelease?.snapshot.entries ?? [])
        : query.standard === "working" || !standard.reference
          ? standard.working.entries
          : standard.referenceEntries
    if (
      !entries.some(
        (row) =>
          row.id === query.source &&
          (!query.profile || row.profileKey === query.profile)
      )
    )
      notFound()
  }
  const contributionType =
    query.type ?? (view === "proposals" ? "proposal" : "all")
  const contributionStatus = query.status ?? "all"
  if (
    contributionView &&
    (!["all", "definition", "proposal"].includes(contributionType) ||
      !["all", "published", ...Object.keys(proposalStatusLabels)].includes(
        contributionStatus
      ) ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > 10000 ||
      (query.q &&
        (query.q.length > 200 || /[\u0000-\u001f\u007f]/.test(query.q))) ||
      (query.action && !["new", "export"].includes(query.action)) ||
      (profile && !profile.success))
  )
    notFound()
  const search = (query.q ?? "").trim().toLocaleLowerCase()
  const definitionContributions =
    contributionView &&
    contributionType !== "proposal" &&
    ["all", "published"].includes(contributionStatus)
      ? await communityDefinitionContributions({
          vocabularySlug: community.vocabularySlug,
          viewerId: user?.id ?? null,
          query: query.q ?? "",
          limit: offset + 51
        })
      : []
  const fieldContributions: CommunityContribution[] =
    contributionView && contributionType !== "definition"
      ? (standard?.proposals ?? [])
          .filter(
            (row) =>
              (!query.profile || row.profileKey === query.profile) &&
              (contributionStatus === "all" ||
                row.status === contributionStatus) &&
              (!search ||
                `${row.label} ${row.path}`.toLocaleLowerCase().includes(search))
          )
          .map((row) => ({
            target: `proposal:${row.id}`,
            kind: "proposal",
            label: row.label,
            description: row.rationale,
            href: `/metadata/fields/${row.fieldId}?revision=${row.id}`,
            version: `Revision ${row.version}`,
            status: row.status,
            author: row.author,
            createdAt: row.createdAt,
            profileKey: row.profileKey
          }))
      : []
  const contributions = [
    ...definitionContributions,
    ...fieldContributions
  ].sort(compareCommunityContributions)
  const reviewHub =
    contributionView || (view === "review" && !query.round && !query.manage)
  const reviewContext = new URLSearchParams({ view: "review" })
  if (query.profile) reviewContext.set("profile", query.profile)
  if (query.release ?? standard?.reference?.id)
    reviewContext.set("release", (query.release ?? standard?.reference?.id)!)
  const reviewsHref = `/communities/${community.slug}?${reviewContext}`
  const contributionsHref = `${reviewsHref}&content=contributions`
  const termListParams = new URLSearchParams({ view: "vocabulary" })
  if (standardsEnabled) termListParams.set("content", "terms")
  for (const key of [
    "release",
    "profile",
    "standard",
    "edition",
    "layout"
  ] as const) {
    if (query[key]) termListParams.set(key, query[key]!)
  }
  const termListHref = `/communities/${community.slug}?${termListParams}`
  const initialTargetIds = query.target
    ? Array.isArray(query.target)
      ? query.target
      : [query.target]
    : undefined
  if (
    initialTargetIds &&
    (initialTargetIds.length > 100 ||
      initialTargetIds.some((value) => value.length > 350))
  )
    notFound()
  const [
    roster,
    worklist,
    studies,
    invitations,
    allCollections,
    vocabularyCounts
  ] = await Promise.all([
    view === "people"
      ? communityRoster(community.id, user?.id ?? null)
      : Promise.resolve([]),
    view === "collections"
      ? communityWorklist(community.id, user?.id ?? null)
      : Promise.resolve([]),
    studiesOfCommunity(community.id, user?.id ?? null),
    view === "people" && mayRunCommunity(user ?? null, membership)
      ? communityInvitations(community.id, user?.id ?? null)
      : Promise.resolve([]),
    ["collections", "surveys"].includes(view) &&
    mayRunCommunity(user ?? null, membership)
      ? collectionsWithCounts({ viewerId: user?.id ?? null })
      : Promise.resolve([]),
    ["collections", "surveys"].includes(view)
      ? communityCollectionVocabularyCounts(community.id, user?.id ?? null)
      : Promise.resolve([])
  ])

  const runs = mayRunCommunity(user ?? null, membership) && !community.retiredAt
  const recordFields =
    view === "overview" ? await communityMetadataFields(community.id) : []
  // The walkthrough of each study, for a runner: whether it has steps,
  // whether anyone has started, and who has finished. Read through the
  // router, which applies the same rule as the control next to it.
  const walkthroughs =
    runs && view === "surveys"
      ? await Promise.all(
          studies.map((study) =>
            trpc.surveys.progressOfStudy({ studyId: study.id })
          )
        )
      : []
  const seesRoster = mayViewRoster(user ?? null, membership)
  const onWorklist = new Set(worklist.map((row) => row.id))
  // Keep retired worklist rows visible to stewards so they can remove the
  // stale link. Participants see only collections they can still use.
  const visibleCollections = worklist.filter(
    (row) => runs || row.retiredAt === null
  )
  const vocabularyCountsByCollection = new Map<
    number,
    CommunityCollectionVocabularyCount[]
  >()
  for (const row of vocabularyCounts) {
    const current = vocabularyCountsByCollection.get(row.collectionId)
    if (current) current.push(row)
    else vocabularyCountsByCollection.set(row.collectionId, [row])
  }

  return (
    <main className="px-4 py-8">
      <section
        className={
          standardsEnabled
            ? "max-w-7xl w-full mx-auto flex flex-col gap-6"
            : "max-w-5xl w-full mx-auto space-y-8"
        }
      >
        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            <Link href={communitiesIndexPath}>Communities</Link>
          </div>
          <h1 className="break-words text-4xl font-bold">{community.title}</h1>
          <Badge variant="outline">
            {access.visibility === "members"
              ? "Members only"
              : "Public community"}
          </Badge>
          {community.description && view !== "overview" && (
            <p className="break-words text-muted-foreground">
              {community.description}
            </p>
          )}
          {community.retiredAt && (
            <p className="rounded-md border border-border bg-secondary/40 p-3 text-sm text-muted-foreground">
              This community has been retired. Its address still resolves, and
              the people and collections it held are still recorded.
            </p>
          )}
        </div>

        <CommunityNavigation
          slug={community.slug}
          view={view}
          showSurveys={runs || studies.length > 0}
          showSettings={showSettings}
          signedIn={Boolean(user)}
          standardsEnabled={standardsEnabled}
          referenceReleaseId={standard?.reference?.id}
          area={query.profile}
          vocabularyHref={vocabularyPath(community.vocabularySlug)}
        />
        {reviewHub ? (
          <div className="space-y-3">
            <h2 className="text-2xl font-semibold">Reviews</h2>
            <nav aria-label="Review content" className="flex flex-wrap gap-2">
              <Button
                asChild
                variant={contributionView ? "outline" : "secondary"}
              >
                <Link
                  href={reviewsHref}
                  aria-current={!contributionView ? "page" : undefined}
                >
                  Feedback requests
                </Link>
              </Button>
              <Button
                asChild
                variant={contributionView ? "secondary" : "outline"}
              >
                <Link
                  href={contributionsHref}
                  aria-current={contributionView ? "page" : undefined}
                >
                  {standardsEnabled
                    ? "Definitions and proposals"
                    : "Definitions"}
                </Link>
              </Button>
            </nav>
          </div>
        ) : null}
        {["quickstart", "review"].includes(view) &&
        !contributionView &&
        !(view === "review" && (query.round || query.manage)) ? (
          <CommunityReviewHome
            communityId={community.id}
            slug={community.slug}
            areas={standard?.profiles ?? []}
            area={query.profile}
            canManage={canManageWork}
            standards={standardsEnabled}
            reviewOnly={view === "review"}
          />
        ) : null}
        {view === "review" && query.manage === "1" ? (
          <CommunityReviewSettings
            key={`${community.id}:${query.round}:${initialTargetIds?.join(",")}:${query.profile}:${query.release}`}
            communityId={community.id}
            slug={community.slug}
            area={query.profile}
            selectedRound={query.round}
            initialTargetIds={initialTargetIds}
            initialReferenceReleaseId={query.release}
          />
        ) : null}
        {view === "review" &&
        !query.manage &&
        query.round &&
        /^[0-9a-f-]{36}$/i.test(query.round) ? (
          <CommunityReviewSession
            key={`${query.round}:${user?.id}`}
            roundId={query.round}
            itemId={query.item}
            userId={user?.id ?? null}
            communityId={community.id}
          />
        ) : null}
        {view === "overview" ? (
          <section aria-labelledby="community-about" className="space-y-5">
            <h2 id="community-about" className="text-2xl font-semibold">
              About
            </h2>
            <p className="max-w-3xl break-words whitespace-pre-line">
              {community.description || "No description has been added yet."}
            </p>
            <div className="space-y-1">
              <h3 className="text-base font-semibold">Content access</h3>
              <p className="text-sm text-muted-foreground">
                {access.visibility === "members"
                  ? "Community content is available to members. Membership requires an invitation or an approved access request."
                  : "Anyone can read the community content."}
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Button asChild>
                <Link href={catalogPath}>Browse vocabulary</Link>
              </Button>
              <Button asChild variant="outline">
                <Link href={`/communities/${community.slug}?view=people`}>
                  People
                </Link>
              </Button>
            </div>
          </section>
        ) : null}
        {view === "overview" ? (
          <CommunityRecordFields
            communityId={community.id}
            fields={recordFields}
            turtleHref={
              communityMetadataProfilePath(community.vocabularySlug) + ".ttl"
            }
            profileIri={communityMetadataProfileIri(community.vocabularySlug)}
            canManage={runs}
          />
        ) : null}
        {view === "settings" ? (
          <section
            className="flex flex-col gap-5"
            aria-labelledby="community-settings"
          >
            <h2 id="community-settings" className="text-2xl font-semibold">
              Manage community
            </h2>
            <div className="flex flex-wrap gap-2">
              {canManageWork ? (
                <Button asChild variant="outline">
                  <Link
                    href={`/communities/${community.slug}?view=review&manage=1`}
                  >
                    Manage reviews
                  </Link>
                </Button>
              ) : null}
              <Button asChild variant="outline">
                <Link href={`/communities/${community.slug}?view=people`}>
                  People and invitations
                </Link>
              </Button>
              <Button asChild variant="outline">
                <Link href={contributionsHref}>Review packets</Link>
              </Button>
            </div>
            {query.round && canManageWork ? (
              <CommunityReviewSettings
                view="settings"
                selectedRound={query.round}
                communityId={community.id}
                slug={community.slug}
                area={query.profile}
              />
            ) : null}
            <CommunityAccessSettings
              key={`${community.id}:${access.visibility}`}
              access={access}
            />
            <WorkspaceSettings
              key={community.vocabularySlug}
              workspace={workspace}
            />
            <div className="space-y-2">
              <h3 className="text-lg font-semibold">Vocabulary</h3>
              <Link
                className="underline underline-offset-4"
                href={vocabularyPath(community.vocabularySlug)}
              >
                Open vocabulary details
              </Link>
            </div>
            {isAdmin ? (
              <div className="flex flex-wrap gap-2">
                <EditCommunity
                  communityId={community.id}
                  title={community.title}
                  description={community.description}
                />
                <RetireCommunity
                  communityId={community.id}
                  retired={Boolean(community.retiredAt)}
                />
              </div>
            ) : null}
          </section>
        ) : null}
        {view === "work" ? (
          <CommunityWork
            vocabularySlug={community.vocabularySlug}
            communityId={community.id}
            workPath={workPath}
            profile={query.profile}
            offset={query.offset}
            contributionOffset={query.contributionOffset}
            referenceReleaseId={query.release}
          />
        ) : null}
        {view === "vocabulary" && standardsEnabled ? (
          <div className="space-y-3">
            <h2 className="text-2xl font-semibold">Vocabulary</h2>
            <nav
              aria-label="Vocabulary content"
              className="flex flex-wrap gap-2"
            >
              <Button asChild variant={browseTerms ? "outline" : "default"}>
                <Link
                  href={matcoreCatalogHref(community.slug, {
                    releaseId: query.release,
                    profileKey: query.profile,
                    standard: query.standard as
                      | "reference"
                      | "working"
                      | "release"
                      | undefined,
                    edition: query.edition,
                    layout: query.layout as "list" | "hierarchy" | undefined
                  })}
                >
                  Metadata fields
                </Link>
              </Button>
              <Button asChild variant={browseTerms ? "default" : "outline"}>
                <Link href={termListHref}>Terms</Link>
              </Button>
              <Button asChild variant="ghost">
                <Link href={`/communities/${community.slug}?view=releases`}>
                  Community releases
                </Link>
              </Button>
            </nav>
          </div>
        ) : null}
        {contributionView ? (
          <CommunityContributions
            key={`${query.q}:${contributionType}:${contributionStatus}:${query.profile}:${query.release}:${query.standard}:${query.edition}:${offset}`}
            slug={community.slug}
            vocabularySlug={community.vocabularySlug}
            rows={contributions.slice(offset, offset + 50)}
            hasMore={contributions.length > offset + 50}
            offset={offset}
            canManage={showSettings && !community.retiredAt}
            viewerId={user?.id ?? null}
            metadataEnabled={workspace.metadataEnabled && !community.retiredAt}
            hasMetadata={standardsEnabled}
            profiles={standard?.profiles ?? []}
            referenceReleaseId={standard?.reference?.id}
            referenceVersions={(standard?.referenceVersions ?? []).map(
              ({ id, version }) => ({ id, version })
            )}
          />
        ) : null}
        {standard &&
        ((view === "vocabulary" && !browseTerms) || view === "releases") ? (
          <CommunityStandardWorkspace
            community={{ slug: community.slug, title: community.title }}
            data={standard}
            viewerId={user?.id ?? null}
            section={view === "releases" ? "releases" : "standard"}
            mode={
              query.standard === "release"
                ? "release"
                : query.standard === "working" || !standard.reference
                  ? "working"
                  : "reference"
            }
            layout={query.layout === "list" ? "list" : "hierarchy"}
            profile={query.profile}
            search={query.q ?? ""}
            selectedId={query.source}
          />
        ) : null}
        {browseTerms ? (
          <section className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-semibold">
                {standardsEnabled ? "Terms" : "Vocabulary"}
              </h2>
              {!community.retiredAt ? (
                <Button asChild>
                  <Link
                    href={`/add?${new URLSearchParams({ vocabularySlug: community.vocabularySlug, communityId: String(community.id) })}`}
                  >
                    Add a term
                  </Link>
                </Button>
              ) : null}
            </div>
            <form
              role="search"
              aria-label="Community vocabulary"
              className="flex flex-wrap items-end gap-2"
            >
              {[...termListParams].map(([name, value]) => (
                <input key={name} type="hidden" name={name} value={value} />
              ))}
              <label className="min-w-0 flex-1 text-sm">
                Find a term
                <Input
                  name="q"
                  type="search"
                  defaultValue={query.q ?? ""}
                  maxLength={200}
                />
              </label>
              <Button variant="outline" type="submit">
                Search
              </Button>
              {query.q ? (
                <Link
                  className="px-2 py-2 text-sm underline"
                  href={termListHref}
                >
                  Clear
                </Link>
              ) : null}
            </form>
            <Link
              className="text-sm underline underline-offset-4"
              href={vocabularyPath(community.vocabularySlug)}
            >
              Vocabulary details and references
            </Link>
            {terms.length ? (
              <ul className="divide-y rounded-lg border">
                {terms.map((term) => (
                  <li key={term.id}>
                    <Link
                      className="flex flex-wrap items-center justify-between gap-3 p-4 hover:bg-accent"
                      href={termPath(term.slug, term.vocabularySlug)}
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{term.term}</span>
                        <TermSampleBadge note={term.sampleNote} />
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {term.count}{" "}
                        {term.count === 1 ? "definition" : "definitions"}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">
                {query.q
                  ? "No terms match this search."
                  : "No entries have been published in this vocabulary yet."}
              </p>
            )}
          </section>
        ) : null}

        {view === "surveys" && (
          <section id="studies" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl font-semibold">Surveys</h2>
              {runs && (
                <CreateStudy
                  communityId={community.id}
                  collections={allCollections.filter(
                    (collection) => !collection.retiredAt
                  )}
                />
              )}
            </div>
            {studies.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {runs
                  ? "No survey is running. Create one to invite people to review a set of terms."
                  : "No survey is running."}
              </p>
            ) : (
              <ul className="space-y-2">
                {studies.map((study, index) => {
                  const walkthrough = walkthroughs[index]
                  const participants = walkthrough?.participants.length ?? 0
                  return (
                    <li
                      key={study.id}
                      className="space-y-2 rounded-md border border-border p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="space-y-1">
                          <Link
                            href={studyPath(study.slug)}
                            className="block text-primary"
                          >
                            {study.title}
                          </Link>
                          <span className="block text-xs text-muted-foreground">
                            Terms:{" "}
                            <Link
                              href={collectionPath(study.collectionSlug)}
                              className="underline"
                            >
                              {study.collectionTitle}
                            </Link>{" "}
                            ({study.terms}{" "}
                            {study.terms === 1 ? "term" : "terms"})
                          </span>
                          <VocabularyReferenceSummary
                            rows={
                              vocabularyCountsByCollection.get(
                                study.collectionId
                              ) ?? []
                            }
                            localVocabularySlug={community.vocabularySlug}
                          />
                        </span>
                        <span className="text-xs text-muted-foreground shrink-0">
                          {studyState(study)}
                        </span>
                      </div>
                      {walkthrough && (
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
                          <span className="flex flex-wrap items-center gap-2">
                            <GenerateWalkthrough
                              studyId={study.id}
                              steps={walkthrough.total}
                              inUse={walkthrough.steps.some(
                                (step) => step.completions > 0
                              )}
                              retired={study.retiredAt !== null}
                            />
                            {/* The participant invitation lives beside its
                              study; the Invitations section below is for
                              joining the community itself. */}
                            {studyAcceptsParticipants(study) && (
                              <InvitePerson
                                communityId={community.id}
                                study={{ id: study.id, title: study.title }}
                              />
                            )}
                          </span>
                          {walkthrough.total > 0 && (
                            <span className="text-xs text-muted-foreground">
                              {walkthrough.finished} of {participants}{" "}
                              {participants === 1
                                ? "participant has"
                                : "participants have"}{" "}
                              finished
                            </span>
                          )}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        )}

        {view === "collections" && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl font-semibold">Collections</h2>
              {runs && (
                <span className="flex flex-wrap gap-2">
                  <AddCollection
                    communityId={community.id}
                    collections={allCollections.filter(
                      (collection) =>
                        collection.retiredAt === null &&
                        !onWorklist.has(collection.id)
                    )}
                  />
                  <CreateWorklistCollection communityId={community.id} />
                </span>
              )}
            </div>
            <p className="text-sm text-muted-foreground">
              Collections can include terms from other vocabularies.
            </p>
            {visibleCollections.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No collections have been added yet.
              </p>
            ) : (
              <ul className="space-y-2">
                {visibleCollections.map((collection) => (
                  <li
                    key={collection.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-border p-3"
                  >
                    <div className="min-w-0 space-y-1">
                      {/* A sibling of the controls, never wrapped around them. */}
                      <Link
                        href={collectionPath(collection.slug)}
                        className="text-primary"
                      >
                        {collection.title}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {collection.terms}{" "}
                        {collection.terms === 1 ? "term" : "terms"}
                      </span>
                      <VocabularyReferenceSummary
                        rows={
                          vocabularyCountsByCollection.get(collection.id) ?? []
                        }
                        localVocabularySlug={community.vocabularySlug}
                      />
                    </div>
                    <span className="flex items-center gap-2">
                      {collection.retiredAt && (
                        <span className="text-xs text-muted-foreground">
                          retired
                        </span>
                      )}
                      {runs && (
                        <RemoveCollection
                          communityId={community.id}
                          collectionId={collection.id}
                          title={collection.title}
                        />
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {view === "people" && (
          <OnThisPage
            sections={[
              { id: "people", label: "People" },
              ...(runs
                ? [
                    { id: "access-requests", label: "Access requests" },
                    { id: "join-link", label: "Join link" },
                    { id: "invitations", label: "Invitations" }
                  ]
                : [])
            ]}
          >
            <div className="space-y-8">
              {/* Affordances only. The router checks the same rules. */}
              {(isAdmin || runs || membership) && (
                <div className="flex flex-wrap items-start gap-2">
                  {user &&
                    membership &&
                    maySetCommunityMember(
                      user,
                      membership,
                      { userId: user.id, role: membership.role },
                      false
                    ) && (
                      <LeaveCommunity
                        communityId={community.id}
                        userId={user.id}
                      />
                    )}
                </div>
              )}

              <section aria-labelledby="people" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2
                    id="people"
                    tabIndex={-1}
                    data-section-target
                    className="text-xl font-semibold"
                  >
                    People
                  </h2>
                  {runs && <AddPerson communityId={community.id} />}
                </div>
                {seesRoster ? (
                  roster.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      {runs
                        ? "Nobody is in this community yet. Add someone who already has an account, or invite them by email."
                        : "This community has no people yet."}
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {roster.map((person) => (
                        <li
                          key={person.userId}
                          className="flex items-center justify-between gap-2 rounded-md border border-border p-3"
                        >
                          <span className="flex items-center gap-2">
                            <PublicProfileName
                              user={{
                                id: person.userId,
                                name: person.name,
                                isProfilePublic: person.isProfilePublic
                              }}
                            />
                            {person.role === "steward" && (
                              <Badge variant="outline">Steward</Badge>
                            )}
                          </span>
                          <span className="flex items-center gap-1">
                            {maySetCommunityRole(user ?? null) && (
                              <SetRole
                                communityId={community.id}
                                userId={person.userId}
                                role={person.role}
                              />
                            )}
                            {user &&
                              maySetCommunityMember(
                                user,
                                membership,
                                { userId: person.userId, role: person.role },
                                false
                              ) &&
                              person.userId !== user.id && (
                                <RemovePerson
                                  communityId={community.id}
                                  userId={person.userId}
                                  name={person.name ?? "this person"}
                                />
                              )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )
                ) : (
                  <p className="text-sm text-muted-foreground">
                    This community has {roster.length}{" "}
                    {roster.length === 1 ? "person" : "people"}. Who they are is
                    visible to its members.
                  </p>
                )}
              </section>

              {runs ? (
                <CommunityAccessRequests communityId={community.id} />
              ) : null}
              {runs && (
                <section aria-labelledby="join-link" className="space-y-2">
                  <h2
                    id="join-link"
                    tabIndex={-1}
                    data-section-target
                    className="text-xl font-semibold"
                  >
                    Join link
                  </h2>
                  <JoinLink
                    communityId={community.id}
                    visibility={community.visibility}
                    link={
                      communityJoinLinkEnabled(
                        community.visibility,
                        community.joinToken
                      )
                        ? `/invite/${community.joinToken}`
                        : null
                    }
                  />
                </section>
              )}
              {runs && (
                <section aria-labelledby="invitations" className="space-y-4">
                  <h2
                    id="invitations"
                    tabIndex={-1}
                    data-section-target
                    className="text-xl font-semibold"
                  >
                    Invitations
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    Invite one person by email or share a personal invitation
                    link.
                  </p>
                  <InvitePerson communityId={community.id} />

                  {invitations.length > 0 && (
                    <ul className="space-y-2">
                      {invitations.map((invitation) => {
                        const outcome = invitationOutcome(invitation)
                        return (
                          <li
                            key={invitation.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3"
                          >
                            <span className="space-y-1">
                              <span className="block text-sm">
                                {invitation.email}
                              </span>
                              <span className="block text-xs text-muted-foreground">
                                {outcome === "live"
                                  ? `expires ${formatDate(invitation.expiresAt)}`
                                  : outcome === "redeemed"
                                    ? "used"
                                    : outcome}
                                {invitation.sentAt
                                  ? ", emailed"
                                  : ", link only"}
                                {invitation.studyId
                                  ? `, opens ${invitation.studyTitle ?? "a survey"}`
                                  : ", community"}
                              </span>
                            </span>
                            <InvitationActions
                              invitationId={invitation.id}
                              live={outcome === "live"}
                              deletable={
                                outcome === "revoked" || outcome === "expired"
                              }
                            />
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </section>
              )}
            </div>
          </OnThisPage>
        )}
      </section>
    </main>
  )
}

function VocabularyReferenceSummary({
  rows,
  localVocabularySlug
}: {
  rows: CommunityCollectionVocabularyCount[]
  localVocabularySlug: string
}) {
  const references = rows.filter(
    (row) => row.vocabularySlug !== localVocabularySlug
  )
  if (references.length === 0) return null

  return (
    <span className="block text-xs text-muted-foreground">
      <span className="font-medium text-foreground">References:</span>{" "}
      {references.map((reference, index) => (
        <span key={reference.vocabularySlug}>
          {index > 0 && ", "}
          <Link
            href={vocabularyPath(reference.vocabularySlug)}
            className="underline underline-offset-2 hover:text-primary"
          >
            {reference.vocabularyTitle} ({reference.terms})
          </Link>
        </span>
      ))}
    </span>
  )
}
