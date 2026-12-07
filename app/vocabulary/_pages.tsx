import {
  TermSampleBadge,
  TermSampleNotice
} from "@/components/term/sample-notice"
import { currentContentViewer } from "@/lib/content-access"
import { findDefinitionAtRank } from "@/lib/public-definition-resolution"
import { DefinitionList } from "@/app/terms/[termId]/definitions"
import { TermDefaultDefinition } from "@/components/definition/term-default-definition"
import { TermOntologyContext } from "@/components/term/term-page-view"
import {
  AdvancedOnly,
  SimpleOnly,
  ViewColumns,
  ViewTabs
} from "@/components/interface-view"
import { ProvenanceTimeline } from "@/components/provenance/timeline"
import { Badge } from "@/components/ui/badge"
import { FacetEditor } from "@/components/tags/facet-editor"
import { TermFacets, TermFacetsFallback } from "@/components/tags/term-facets"
import { getCurrentUser } from "@/lib/current-user"
import { facetOptions } from "@/lib/kos-queries"
import {
  conceptSchemeJsonLd,
  definedTermJsonLd,
  termIdsWithActiveBroader
} from "@/lib/skos"
import {
  termPath,
  termActivityPath,
  termUri,
  vocabularyPath,
  vocabularyUri
} from "@/lib/public-identifiers"
import { SITE_NAME } from "@/lib/site"
import { HydrateClient, trpc } from "@/trpc/server"
import { ActivityIcon, NetworkIcon } from "lucide-react"
import Link from "next/link"
import { Suspense } from "react"
import { TermVisibilityNotice } from "@/components/term/visibility-notice"
import { findPublishedMetadataField } from "@/lib/published-metadata-field"
import { DefinitionCommunityReturnLink } from "@/components/definition/community-return-link"
import {
  findVocabulary,
  otherVocabularies,
  vocabularyReferences,
  vocabularyTerms,
  type VocabularyPageRecord
} from "./_data"

const definitionCount = (count: number) =>
  count === 1 ? "1 definition" : count + " definitions"

export async function VocabularySchemePage({
  vocabulary
}: {
  vocabulary: VocabularyPageRecord
}) {
  const [terms, notTop, references, catalog] = await Promise.all([
    vocabularyTerms(vocabulary.slug, await currentContentViewer()),
    termIdsWithActiveBroader(),
    vocabulary.isDefault
      ? Promise.resolve([])
      : vocabularyReferences(vocabulary.slug, await currentContentViewer()),
    vocabulary.isDefault
      ? otherVocabularies(await currentContentViewer())
      : Promise.resolve([])
  ])
  const title = vocabulary.isDefault
    ? SITE_NAME + " Vocabulary"
    : vocabulary.title + " vocabulary"
  const description =
    vocabulary.description ??
    (vocabulary.isDefault
      ? "A community-built controlled vocabulary for materials science metadata."
      : "Terms defined within the " +
        vocabulary.title +
        (vocabulary.community ? " community vocabulary." : " vocabulary."))
  const schemeIri = vocabularyUri(vocabulary.slug)
  const structuredData = {
    ...conceptSchemeJsonLd(
      terms.filter((term) => !notTop.has(term.id)),
      vocabulary.slug
    ),
    "dcterms:title": title,
    "dcterms:description": description
  }
  const jsonLd = JSON.stringify(structuredData).replace(/</g, "\\u003c")

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd }}
      />
      <main className="px-4 py-8">
        <div className="mx-auto w-full max-w-4xl space-y-8">
          <header className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                Concept scheme
              </span>
              {vocabulary.retiredAt ? (
                <Badge variant="outline">Retired</Badge>
              ) : null}
            </div>
            <h1 className="text-4xl font-bold">{title}</h1>
            <p className="text-muted-foreground">{description}</p>
            {vocabulary.community ? (
              <p className="text-sm text-muted-foreground">
                Owned by the{" "}
                <Link
                  href={"/communities/" + vocabulary.community.slug}
                  className="text-primary hover:underline"
                >
                  {vocabulary.community.title} community
                </Link>
                .
              </p>
            ) : null}
          </header>

          <section className="space-y-2 rounded-lg border bg-card p-4 text-sm">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-muted-foreground">Scheme IRI</span>
              <code className="break-all font-mono">{schemeIri}</code>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-muted-foreground">Concept IRI</span>
              <code className="break-all font-mono">
                {schemeIri}/&lt;term&gt;
              </code>
            </div>
            <p className="pt-1 text-muted-foreground">
              Terms defined here keep this namespace. Referenced terms retain
              the identifier of their source vocabulary.
            </p>
          </section>

          <section aria-labelledby="vocabulary-terms-heading">
            <div className="mb-1 flex items-baseline justify-between gap-4">
              <h2
                id="vocabulary-terms-heading"
                className="text-2xl font-semibold"
              >
                Terms
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  ({terms.length})
                </span>
              </h2>
              {vocabulary.isDefault ? (
                <Link href="/terms" className="text-sm text-primary">
                  Browse alphabetically
                </Link>
              ) : null}
            </div>
            <div className="mb-2 h-px bg-border" />
            {terms.length ? (
              <ul>
                {terms.map((term) => (
                  <li key={term.id}>
                    <Link
                      href={termPath(term.slug, term.vocabularySlug)}
                      className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-md px-3 py-2 transition-colors hover:bg-accent"
                    >
                      <span className="font-serif text-lg">{term.term}</span>
                      <TermSampleBadge note={term.sampleNote} />
                      <code className="text-xs font-mono text-muted-foreground">
                        /{term.slug}
                      </code>
                      <span className="ml-auto text-sm text-muted-foreground">
                        {definitionCount(term.count)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="rounded-lg border border-dashed p-5 text-sm text-muted-foreground">
                No terms have been defined in this vocabulary yet.
                {references.length
                  ? " The references below remain defined in their source vocabularies."
                  : ""}
              </div>
            )}
          </section>

          {references.length ? (
            <section aria-labelledby="vocabulary-references-heading">
              <div className="mb-1 flex items-baseline justify-between gap-4">
                <h2
                  id="vocabulary-references-heading"
                  className="text-2xl font-semibold"
                >
                  Referenced terms
                  <span className="ml-2 text-sm font-normal text-muted-foreground">
                    ({references.length})
                  </span>
                </h2>
              </div>
              <p className="mb-3 text-sm text-muted-foreground">
                These terms appear in this community&apos;s collections but are
                defined in another vocabulary. Following one opens its source
                record.
              </p>
              <ul className="space-y-1">
                {references.map((term) => (
                  <li key={term.id}>
                    <Link
                      href={termPath(term.slug, term.vocabularySlug)}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 transition-colors hover:bg-accent"
                    >
                      <span className="font-serif text-lg">{term.term}</span>
                      <Badge variant="outline">Reference</Badge>
                      <span className="text-xs text-muted-foreground">
                        Source: {term.vocabularyTitle}
                      </span>
                      <span className="ml-auto text-sm text-muted-foreground">
                        {definitionCount(term.count)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {catalog.length ? (
            <section aria-labelledby="other-vocabularies-heading">
              <h2
                id="other-vocabularies-heading"
                className="mb-3 text-2xl font-semibold"
              >
                Other vocabularies
              </h2>
              <ul className="grid gap-3 sm:grid-cols-2">
                {catalog.map((item) => (
                  <li key={item.slug}>
                    <Link
                      href={vocabularyPath(item.slug)}
                      className="block rounded-lg border bg-card p-4 transition-colors hover:bg-accent"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{item.title}</span>
                        {item.retiredAt ? (
                          <Badge variant="outline">Retired</Badge>
                        ) : null}
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {item.count === 1
                          ? "1 local term"
                          : item.count + " local terms"}
                      </p>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </main>
    </>
  )
}

export type VocabularyTermRecord = NonNullable<
  Awaited<ReturnType<typeof import("./_data").findVocabularyTerm>>
>

export async function VocabularyTermPage({
  term
}: {
  term: VocabularyTermRecord
}) {
  const prefetches = Promise.all([
    trpc.definitions.list.prefetch({ termId: term.id }),
    trpc.tags.facets.prefetch({ termId: term.id })
  ])
  const userPromise = getCurrentUser()
  const topDefinitionPromise = findDefinitionAtRank(
    term.slug,
    1,
    term.vocabularySlug,
    await currentContentViewer()
  )
  const [, user, topDefinition, metadataField, provenance] = await Promise.all([
    prefetches,
    userPromise,
    topDefinitionPromise,
    findPublishedMetadataField(term.id),
    // Simple shows the term's history in place of the metadata tools.
    trpc.terms.provenance(term.id).catch(() => null)
  ])
  const isCurator = user?.role === "admin"
  const options = isCurator ? await facetOptions() : []
  const baseJsonLd = definedTermJsonLd(term, topDefinition?.definition)
  const jsonLd = JSON.stringify({
    ...baseJsonLd,
    inDefinedTermSet: {
      ...baseJsonLd.inDefinedTermSet,
      name: term.vocabularyTitle,
      url: vocabularyUri(term.vocabularySlug)
    }
  }).replace(/</g, "\\u003c")

  return (
    <HydrateClient>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLd }}
      />
      <main className="px-4 py-8">
        <section className="mx-auto w-full max-w-6xl">
          <ViewTabs
            key={term.id}
            label="Term view"
            simpleClassName="max-w-4xl"
            advancedClassName="max-w-6xl"
            heading={
              <>
                <div className="mb-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  <span>Source vocabulary</span>
                  <Link
                    href={vocabularyPath(term.vocabularySlug)}
                    className="font-medium text-primary hover:underline"
                  >
                    {term.vocabularyTitle}
                  </Link>
                  {term.vocabularyRetiredAt ? (
                    <Badge variant="outline">Retired</Badge>
                  ) : null}
                </div>
                <h1 className="break-words font-serif text-4xl font-bold">
                  {term.term}
                </h1>
                <TermVisibilityNotice
                  hiddenAt={term.hiddenAt}
                  reason={term.hiddenReason}
                />
                <TermSampleNotice note={term.sampleNote} />
              </>
            }
          >
            <nav
              aria-label="Term information"
              className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm"
            >
              <SimpleOnly className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <a
                  href="#term-history-heading"
                  className="flex items-center gap-1 text-primary hover:underline"
                >
                  <NetworkIcon className="size-4" aria-hidden /> How these
                  definitions developed
                </a>
              </SimpleOnly>
              <AdvancedOnly className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Link
                  href={`/terms/${term.id}/metadata`}
                  className="text-primary hover:underline"
                >
                  Usage &amp; metadata
                </Link>
                {metadataField ? (
                  <Link
                    href={`/metadata/fields/${metadataField.id}`}
                    className="text-primary hover:underline"
                  >
                    Field specification
                  </Link>
                ) : null}
                <Link
                  href={termActivityPath(term.slug, term.vocabularySlug)}
                  className="flex items-center gap-1 text-primary"
                >
                  <ActivityIcon className="size-4" aria-hidden /> Changes &amp;
                  activity
                </Link>
                <Link
                  href={
                    termPath(term.slug, term.vocabularySlug) + "/provenance"
                  }
                  className="flex items-center gap-1 text-primary"
                >
                  <NetworkIcon className="size-4" aria-hidden /> Provenance
                </Link>
                <span className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
                  <a
                    href={
                      termPath(term.slug, term.vocabularySlug) + "/skos.ttl"
                    }
                    className="hover:text-primary"
                  >
                    SKOS
                  </a>
                  <a
                    href={
                      termPath(term.slug, term.vocabularySlug) + "/skos.jsonld"
                    }
                    className="hover:text-primary"
                  >
                    JSON-LD
                  </a>
                </span>
              </AdvancedOnly>
            </nav>

            <AdvancedOnly className="mb-4 flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                IRI
              </span>
              <code className="break-all text-sm font-mono text-muted-foreground select-all">
                {termUri(term.slug, term.vocabularySlug)}
              </code>
            </AdvancedOnly>

            <div className="mb-6">
              <Suspense fallback={<TermFacetsFallback />}>
                <TermFacets termId={term.id}>
                  {isCurator ? (
                    <AdvancedOnly>
                      <FacetEditor termId={term.id} options={options} />
                    </AdvancedOnly>
                  ) : null}
                </TermFacets>
              </Suspense>
            </div>

            <ViewColumns
              className="grid items-start gap-6"
              advancedClassName="lg:grid-cols-[minmax(0,1fr)_20rem]"
            >
              <div className="min-w-0">
                {topDefinition ? (
                  <TermDefaultDefinition definitionId={topDefinition.id} />
                ) : (
                  <p className="rounded-lg border bg-card p-6 text-muted-foreground">
                    No definitions have been added yet.
                  </p>
                )}
              </div>
              {metadataField ? (
                <AdvancedOnly className="min-w-0 lg:col-start-2 lg:row-start-1 lg:row-span-2">
                  <aside
                    aria-label="Metadata field context"
                    className="flex flex-col gap-2 text-sm"
                  >
                    <h2 className="font-semibold">Metadata field</h2>
                    <p className="text-muted-foreground">
                      The field specification records value rules, the source
                      baseline and community proposals separately from these
                      definitions.
                    </p>
                    <Link
                      href={`/metadata/fields/${metadataField.id}`}
                      className="text-primary hover:underline"
                    >
                      Open field specification
                    </Link>
                  </aside>
                </AdvancedOnly>
              ) : (
                <TermOntologyContext term={term.term} />
              )}
              {topDefinition && (
                <div className="min-w-0 lg:col-start-1">
                  <DefinitionList
                    key={term.id}
                    termId={term.id}
                    termSlug={term.slug}
                    termVocabularySlug={term.vocabularySlug}
                    defaultDefinitionId={topDefinition.id}
                  />
                </div>
              )}
            </ViewColumns>

            {provenance ? (
              <SimpleOnly
                as="section"
                aria-labelledby="term-history-heading"
                className="mt-10 space-y-3"
              >
                <h2 id="term-history-heading" className="text-xl font-semibold">
                  How these definitions developed
                </h2>
                <p className="text-sm text-muted-foreground">
                  Each definition, comment, AI suggestion and revision recorded
                  for this term, oldest first. Advanced shows the full
                  provenance graph and the sources behind each revision.
                </p>
                <ProvenanceTimeline
                  events={provenance.events}
                  anchorBase={
                    termPath(term.slug, term.vocabularySlug) + "/provenance"
                  }
                />
                <Link
                  href={
                    termPath(term.slug, term.vocabularySlug) + "/provenance"
                  }
                  className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
                >
                  <NetworkIcon className="size-4" aria-hidden /> Open the
                  provenance page
                </Link>
              </SimpleOnly>
            ) : null}
          </ViewTabs>
        </section>
      </main>
    </HydrateClient>
  )
}

export async function VocabularySourceLabel({
  vocabularySlug
}: {
  vocabularySlug: string
}) {
  const vocabulary = await findVocabulary(
    vocabularySlug,
    await currentContentViewer()
  )
  if (!vocabulary) return null

  return (
    <div className="mx-auto w-full max-w-4xl px-4 pt-6 text-sm text-muted-foreground">
      {vocabulary.community ? (
        <Suspense fallback={null}>
          <DefinitionCommunityReturnLink
            communitySlug={vocabulary.community.slug}
          />
        </Suspense>
      ) : null}
      <p>
        Source vocabulary:{" "}
        <Link
          href={vocabularyPath(vocabulary.slug)}
          className="font-medium text-primary hover:underline"
        >
          {vocabulary.title}
        </Link>
      </p>
    </div>
  )
}
