import { termPath } from "@/lib/public-identifiers"
import { trpc } from "@/trpc/server"
import { notFound } from "next/navigation"
import Link from "next/link"
import { ArrowLeftIcon } from "lucide-react"
import { ProvenanceGraph } from "@/components/provenance/graph"
import { ProvenanceTimeline } from "@/components/provenance/timeline"
import { ContributionEvidencePanel } from "./contribution-evidence"
import { TermVisibilityNotice } from "@/components/term/visibility-notice"
import { TermSampleNotice } from "@/components/term/sample-notice"
import { AdvancedOnly, SimpleOnly, ViewTabs } from "@/components/interface-view"

// Public, read-only PROV-O view of a term's history. Voter identities are
// anonymized server-side (see terms.provenance).
export async function TermProvenancePage({
  termId,
  hiddenAt = null,
  hiddenReason = null,
  sampleNote = null
}: {
  termId: number
  hiddenAt?: string | null
  hiddenReason?: string | null
  sampleNote?: string | null
}) {
  const provenance = await trpc.terms.provenance(termId).catch(() => null)
  if (!provenance) notFound()

  return (
    <main className="px-4 py-8">
      <ViewTabs
        label="Provenance view"
        className="max-w-4xl"
        heading={
          <div className="space-y-4">
            <Link
              href={termPath(
                provenance.term.slug,
                provenance.term.vocabularySlug
              )}
              className="flex items-center text-primary"
            >
              <ArrowLeftIcon className="mr-2 size-4" /> Definitions for{" "}
              {provenance.term.term}
            </Link>
            <h1 className="text-3xl font-bold">
              Provenance: {provenance.term.term}
            </h1>
            <TermVisibilityNotice hiddenAt={hiddenAt} reason={hiddenReason} />
            <TermSampleNotice note={sampleNote} />
          </div>
        }
      >
        <div className="space-y-4">
          <SimpleOnly as="p" className="text-sm text-muted-foreground">
            How the definitions of this term developed: who wrote each one, the
            comments and guidance that followed, and the revisions made with or
            without AI assistance, oldest first. Advanced shows the full
            provenance graph and the sources behind each revision.
          </SimpleOnly>
          <AdvancedOnly className="space-y-4">
            <p className="text-sm text-muted-foreground">
              The published history of this term as a W3C PROV-O graph,
              including definitions and revisions, AI-assisted activity,
              examples and featured selections, comments, and votes. Click a
              node for details, or download the graph as{" "}
              <a
                href={
                  termPath(
                    provenance.term.slug,
                    provenance.term.vocabularySlug
                  ) + "/provenance.ttl"
                }
                className="text-primary font-mono text-xs"
              >
                PROV-O Turtle
              </a>
              .
            </p>
          </AdvancedOnly>
          <p className="text-sm text-muted-foreground">
            This history covers contributions recorded in MatSci-SAM. Text
            pasted from external tools or copied without citation may have no
            recorded source or model attribution. Read about the{" "}
            <Link
              href="/docs/provenance#references-and-ai-assistance"
              className="text-primary underline"
            >
              scope of these records
            </Link>
            .
          </p>
          <AdvancedOnly className="space-y-4">
            <ProvenanceGraph
              nodes={provenance.graph.nodes}
              edges={provenance.graph.edges}
            />
            <ContributionEvidencePanel
              contributions={provenance.contributions}
              termSlug={provenance.term.slug}
              vocabularySlug={provenance.term.vocabularySlug}
            />
          </AdvancedOnly>
          <h2 className="text-xl font-semibold pt-2">Timeline</h2>
          <ProvenanceTimeline events={provenance.events} />
        </div>
      </ViewTabs>
    </main>
  )
}
