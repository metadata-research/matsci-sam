"use client"

import { useState } from "react"
import { trpc } from "@/trpc/client"
import { useRouter, useSearchParams } from "next/navigation"
import { definitionPath } from "@/lib/public-identifiers"
import { normalizeCommunityReviewReturn } from "@/lib/community-review-types"
import { normalizeCommunityContributionReturnTo } from "@/lib/community-contribution-return"
import type { PublishedDefinition } from "./definition-form"
import { ArrowLeftIcon, ReplaceIcon, SparklesIcon } from "lucide-react"

import { DefinitionForm } from "@/components/definition/definition-form"
import { RevisionSuggestionForm } from "@/components/definition/revision-suggestion-form"
import { Button } from "@/components/ui/button"

type Action = "choose" | "revise" | "replace"

/**
 * The two definition-changing actions available from a current candidate.
 * Comment and Add example live in their own sections because neither creates
 * or mutates a definition candidate.
 */
export function DefinitionContributionActions({
  term,
  definitionId,
  revisionId,
  sourceDefinition,
  communitySlug
}: {
  term: string
  definitionId: number
  revisionId: number
  sourceDefinition: string
  communitySlug?: string
}) {
  const router = useRouter()
  const query = useSearchParams()
  const onPublished = (published: PublishedDefinition) => {
    const url = new URL(
      definitionPath(
        published.term.slug,
        published.definition.definitionNumber,
        published.term.vocabularySlug
      ),
      "http://local"
    )
    const reviewReturn = communitySlug
      ? normalizeCommunityReviewReturn(query.get("reviewReturn"), communitySlug)
      : null
    const contributionReturn = communitySlug
      ? normalizeCommunityContributionReturnTo(
          query.get("returnTo"),
          communitySlug
        )
      : null
    if (reviewReturn) url.searchParams.set("reviewReturn", reviewReturn)
    if (contributionReturn) url.searchParams.set("returnTo", contributionReturn)
    router.push(`${url.pathname}${url.search}`)
  }
  const [action, setAction] = useState<Action>("choose")
  const [childBusy, setChildBusy] = useState(false)
  const examples = trpc.examples.list.useQuery(
    { definitionId },
    { enabled: action === "replace" }
  )

  if (action === "revise")
    return (
      <div className="space-y-3">
        <RevisionSuggestionForm
          term={term}
          definitionId={definitionId}
          sourceRevisionId={revisionId}
          sourceDefinition={sourceDefinition}
          onPublished={onPublished}
          onBusyChange={setChildBusy}
        />
        <Button
          type="button"
          variant="ghost"
          disabled={childBusy}
          onClick={() => setAction("choose")}
        >
          <ArrowLeftIcon aria-hidden />
          Back to contribution choices
        </Button>
      </div>
    )

  if (action === "replace")
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Write a separate candidate that should supersede this one. Both remain
          available for comparison and voting.
        </p>
        <DefinitionForm
          lockedTerm={term}
          replacesDefinitionId={definitionId}
          reusableExamples={examples.data?.items}
          onPublished={onPublished}
          onBusyChange={setChildBusy}
        />
        {examples.isError && (
          <p role="alert">
            Examples could not be loaded.{" "}
            <Button
              type="button"
              variant="link"
              onClick={() => void examples.refetch()}
            >
              Retry Loading Examples
            </Button>
          </p>
        )}
        <Button
          type="button"
          variant="ghost"
          disabled={childBusy}
          onClick={() => setAction("choose")}
        >
          <ArrowLeftIcon aria-hidden />
          Back to contribution choices
        </Button>
      </div>
    )

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-2">
        <Button
          type="button"
          variant="outline"
          aria-describedby="alternative-outcome"
          onClick={() => setAction("revise")}
        >
          <SparklesIcon aria-hidden />
          Draft an alternative with AI
        </Button>
        <p id="alternative-outcome" className="text-sm text-muted-foreground">
          Creates a separate definition based on this one. Both remain available
          for comparison and voting.
        </p>
      </div>
      <div className="space-y-2">
        <Button
          type="button"
          variant="outline"
          aria-describedby="replacement-outcome"
          onClick={() => setAction("replace")}
        >
          <ReplaceIcon aria-hidden />
          Write a replacement proposal
        </Button>
        <p id="replacement-outcome" className="text-sm text-muted-foreground">
          Write a separate definition that you propose should supersede this
          one.
        </p>
      </div>
    </div>
  )
}
