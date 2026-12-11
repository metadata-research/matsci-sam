"use client"

import { ContributionFileDownloads } from "./contribution-file-downloads"
import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { PlusIcon, SparklesIcon, StarIcon, UserIcon } from "lucide-react"
import { trpc } from "@/trpc/client"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Textarea } from "@/components/ui/textarea"
import { PublicProfileName } from "@/components/public-profile-name"
import { usePresentedView } from "@/components/interface-view"
import { loginToast } from "@/components/login-toast"
import { formatDate } from "@/lib/date"
import { EXAMPLE_MAX_LENGTH } from "@/lib/input-limits"
import { cn } from "@/lib/utils"

type Feedback = {
  kind: "success" | "error"
  message: string
}

export function DefinitionExamples({
  definitionId,
  sourceRevisionId,
  readOnly = false,
  currentRevisionHref
}: {
  definitionId: number
  sourceRevisionId: number
  readOnly?: boolean
  currentRevisionHref?: string
}) {
  const [{ items, canFeature }] = trpc.examples.list.useSuspenseQuery({
    definitionId
  })
  const utils = trpc.useUtils()
  const advanced = usePresentedView() === "advanced"
  const [text, setText] = useState("")
  // Simple offers the form on request. Advanced keeps it open.
  const [composing, setComposing] = useState(false)
  const exampleInput = useRef<HTMLTextAreaElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  // Simple collapses the form after an addition. Focus follows the commit.
  const focusAddButton = useRef(false)
  useEffect(() => {
    if (composing || !focusAddButton.current) return
    focusAddButton.current = false
    addButton.current?.focus()
  }, [composing])
  const [feedback, setFeedback] = useState<Feedback | null>(null)

  const reportError = (error: {
    message: string
    data?: { code?: string } | null
  }) => {
    if (error.data?.code === "UNAUTHORIZED") {
      loginToast("add or feature an example")
      setFeedback({
        kind: "error",
        message: "Log in to add or feature an example."
      })
      return
    }

    setFeedback({ kind: "error", message: error.message })
  }

  const create = trpc.examples.create.useMutation({
    onMutate: () => setFeedback(null),
    onSuccess: async () => {
      setText("")
      focusAddButton.current = !advanced
      setComposing(false)
      await Promise.all([
        utils.examples.list.invalidate({ definitionId }),
        utils.definitions.get.invalidate({ definitionId }),
        utils.definitions.list.invalidate()
      ])
      setFeedback({ kind: "success", message: "Example added." })
    },
    onError: reportError
  })

  const feature = trpc.examples.setFeatured.useMutation({
    onMutate: () => setFeedback(null),
    onSuccess: async () => {
      await Promise.all([
        utils.examples.list.invalidate({ definitionId }),
        utils.definitions.get.invalidate({ definitionId }),
        utils.definitions.list.invalidate()
      ])
      setFeedback({
        kind: "success",
        message: "Preview example updated."
      })
    },
    onError: reportError
  })

  const trimmed = text.trim()

  // A historical revision offers no form, so Simple has nothing to show.
  if (!advanced && readOnly && items.length === 0) return null

  return (
    <section aria-labelledby="examples-heading" className="space-y-4">
      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="examples-heading" className="text-lg font-semibold">
            Examples of use
          </h2>
          {items.length > 0 ? (
            <Badge variant="outline">
              {items.length} {items.length === 1 ? "example" : "examples"}
            </Badge>
          ) : null}
        </div>
        {readOnly || advanced ? (
          <p className="text-sm text-muted-foreground">
            {readOnly
              ? "These examples support the definition as a whole and may have been added after this historical revision."
              : "Examples support the definition while retaining their own contributor credit. The preview example appears in compact cards."}
          </p>
        ) : null}
      </header>

      {readOnly && currentRevisionHref ? (
        <p className="rounded-lg border border-primary/30 bg-primary/5 p-4 text-sm text-muted-foreground">
          To add an example or change which example appears in previews, open
          the{" "}
          <Link
            href={currentRevisionHref}
            className="font-medium text-primary underline"
          >
            current revision
          </Link>
          .
        </p>
      ) : null}

      {items.length === 0 ? (
        readOnly && advanced ? (
          <p className="text-sm text-muted-foreground">
            No examples have been contributed.
          </p>
        ) : null
      ) : (
        <ol className="overflow-hidden rounded-xl border bg-card">
          {items.map((example) => {
            const featuring =
              feature.isPending && feature.variables?.exampleId === example.id
            const modelAuthored =
              example.actorKind === "model" || example.author?.isAi === true

            return (
              <li
                key={example.id}
                id={`example-${example.id}`}
                className={cn(
                  "space-y-3 p-4 [&+li]:border-t sm:p-5",
                  example.isFeatured && "bg-primary/5"
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      {example.reusedFrom ? (
                        <Link href={example.reusedFrom} className="underline">
                          Reused from Definition{" "}
                          {example.originalDefinitionNumber} · Example{" "}
                          {example.exampleNumber}
                        </Link>
                      ) : (
                        <>Example {example.exampleNumber}</>
                      )}
                    </span>
                    {example.isFeatured ? (
                      <Badge className="border-primary/30 bg-primary/15 text-primary">
                        <StarIcon aria-hidden className="size-3 fill-current" />
                        Preview example
                      </Badge>
                    ) : null}
                    {example.legacyBackfill && advanced ? (
                      <Badge variant="outline">Legacy example</Badge>
                    ) : null}
                  </div>

                  {!readOnly &&
                  canFeature &&
                  !example.isFeatured &&
                  !example.reusedFrom ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={feature.isPending || create.isPending}
                      aria-label={`Use in previews: example ${example.exampleNumber}`}
                      onClick={() =>
                        feature.mutate({
                          definitionId,
                          exampleId: example.id
                        })
                      }
                    >
                      <StarIcon aria-hidden />
                      {featuring ? "Updating preview…" : "Use in previews"}
                    </Button>
                  ) : null}
                </div>

                <p className="whitespace-pre-wrap leading-7 text-muted-foreground">
                  {example.text}
                </p>

                <ContributionFileDownloads
                  files={example.attachments}
                  showCaption={false}
                />
                {example.legacyBackfill ? (
                  advanced ? (
                    <p className="text-xs text-muted-foreground">
                      Origin and contribution date not recorded
                    </p>
                  ) : null
                ) : (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1">
                      {modelAuthored ? (
                        <SparklesIcon
                          aria-hidden
                          className="size-3.5 text-ai"
                        />
                      ) : (
                        <UserIcon aria-hidden className="size-3.5" />
                      )}
                      <span>Added by</span>
                      <PublicProfileName
                        user={example.author}
                        fallback="Unknown contributor"
                        className={modelAuthored ? "text-ai" : undefined}
                      />
                    </span>
                    {example.model && advanced ? (
                      <span className="font-mono text-ai">{example.model}</span>
                    ) : null}
                    {advanced ? (
                      <span>{formatDate(example.createdAt)}</span>
                    ) : null}
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}

      {!readOnly ? (
        <>
          <div aria-live="polite">
            {feedback ? (
              <p
                role={feedback.kind === "error" ? "alert" : "status"}
                className={cn(
                  "text-sm",
                  feedback.kind === "error"
                    ? "text-destructive"
                    : "text-muted-foreground"
                )}
              >
                {feedback.message}
              </p>
            ) : null}
          </div>

          {advanced || composing || text ? (
            <form
              className="space-y-3 rounded-xl border bg-card p-4 sm:p-5"
              aria-busy={create.isPending}
              onSubmit={(event) => {
                event.preventDefault()
                if (!trimmed || create.isPending) return
                create.mutate({
                  definitionId,
                  sourceRevisionId,
                  text: trimmed
                })
              }}
            >
              <div className="space-y-1">
                <label
                  htmlFor={`new-example-${definitionId}`}
                  className="font-medium"
                >
                  Add example
                </label>
                <p
                  id={`new-example-help-${definitionId}`}
                  className="text-sm text-muted-foreground"
                >
                  Show how this definition is used in a materials science
                  context.
                </p>
              </div>
              <Textarea
                ref={exampleInput}
                id={`new-example-${definitionId}`}
                value={text}
                maxLength={EXAMPLE_MAX_LENGTH}
                disabled={create.isPending}
                aria-describedby={`new-example-help-${definitionId}`}
                className="min-h-24"
                placeholder="Add an example of use"
                onChange={(event) => {
                  setText(event.target.value)
                  if (feedback) setFeedback(null)
                }}
              />
              <div className="flex justify-end">
                <Button
                  type="submit"
                  disabled={!trimmed || create.isPending || feature.isPending}
                >
                  <PlusIcon aria-hidden />
                  {create.isPending ? "Adding…" : "Add example"}
                </Button>
              </div>
            </form>
          ) : (
            <Button
              ref={addButton}
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setComposing(true)
                requestAnimationFrame(() => exampleInput.current?.focus())
              }}
            >
              <PlusIcon aria-hidden />
              Add an example
            </Button>
          )}
        </>
      ) : null}
    </section>
  )
}
