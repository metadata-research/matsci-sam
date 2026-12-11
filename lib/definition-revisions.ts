import type { InferenceMetadata } from "./llm/types"
import { DiffOp } from "diff-match-patch-ts"
import { TRPCError } from "@trpc/server"
import {
  db,
  definitionExamplesTable,
  definitionRevisionsTable,
  definitionsTable,
  termsTable
} from "@yamz/db"
import { and, desc, eq, isNull, or, sql } from "drizzle-orm"
import {
  createDefinitionExample,
  exampleActorKindForUser,
  exampleStampFromLegacyGeneration
} from "./definition-examples"
import { createTextDiff, revisionDiffMetrics } from "./definition-comparison"

export {
  createTextDiff,
  diffToStringSimple,
  revisionDiffMetrics
} from "./definition-comparison"

type DatabaseTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

export type DefinitionRevisionSource =
  (typeof definitionRevisionsTable.$inferInsert)["source"]

export class RevisionConflictError extends Error {
  constructor() {
    super(
      "This definition changed after you opened it. Review the current revision before publishing your revision."
    )
    this.name = "RevisionConflictError"
  }
}

export class RevisionNoChangeError extends Error {
  constructor() {
    super("Change the definition content before publishing a revision.")
    this.name = "RevisionNoChangeError"
  }
}

interface PublishDefinitionRevisionInput {
  definitionId: number
  editorId: number
  definition: string
  example: string
  changeNote: string
  source: DefinitionRevisionSource
  expectedRevisionId?: number
  inference?: InferenceMetadata | null
  model?: string | null
  prompt?: string | null
  derivedFromRevisionId?: number | null
  sourceRefinementId?: number | null
  allowUnchangedContent?: boolean
}

export interface CreateDefinitionWithInitialRevisionInput {
  termId: number
  authorId: number
  definition: string
  // Optional authoring convenience for a separately attributed example. It
  // is deliberately excluded from the legacy scalar and revision diff.
  initialExample?: string | null
  reusedExampleId?: number
  example: string
  changeNote: string
  source: Extract<
    DefinitionRevisionSource,
    "initial" | "ai_assisted" | "ai_refinement" | "ai_generation"
  >
  inference?: InferenceMetadata | null
  model?: string | null
  prompt?: string | null
  refinedFromId?: number | null
  replacesDefinitionId?: number | null
  derivedFromRevisionId?: number | null
  sourceRefinementId?: number | null
  createdVia?: (typeof definitionsTable.$inferInsert)["createdVia"]
  // The define step this definition answers, when it was published from a
  // walkthrough. Written on the stable definition and its initial revision,
  // which is the act the step asked for. Later revisions are edits.
  surveyStepId?: number | null
}

/**
 * Create a stable definition identity and its complete first revision in one
 * transaction. The database validates at commit that no definition can remain
 * without a matching current revision.
 */
export async function createDefinitionWithInitialRevision(
  tx: DatabaseTransaction,
  input: CreateDefinitionWithInitialRevisionInput
) {
  const initialExample = input.initialExample?.trim() ?? ""
  if (initialExample && input.example.trim())
    throw new Error(
      "An independent initial example cannot also use the legacy example field"
    )

  // Incrementing the term-owned counter both allocates the number and takes a
  // row lock until this transaction commits. Concurrent contributions for the
  // same term therefore receive different permanent numbers. A failed
  // definition/revision insert rolls the increment back with the transaction.
  const [allocation] = await tx
    .update(termsTable)
    .set({
      nextDefinitionNumber: sql`${termsTable.nextDefinitionNumber} + 1`
    })
    .where(eq(termsTable.id, input.termId))
    .returning({
      definitionNumber: sql<number>`${termsTable.nextDefinitionNumber} - 1`
    })

  if (!allocation) throw new Error(`Term ${input.termId} does not exist`)

  if (input.reusedExampleId !== undefined) {
    const [available] = input.replacesDefinitionId
      ? await tx
          .select({ id: definitionExamplesTable.id })
          .from(definitionsTable)
          .innerJoin(
            definitionExamplesTable,
            or(
              eq(definitionExamplesTable.definitionId, definitionsTable.id),
              eq(definitionExamplesTable.id, definitionsTable.reusedExampleId)
            )
          )
          .where(
            and(
              eq(definitionsTable.id, input.replacesDefinitionId),
              eq(definitionsTable.termId, input.termId),
              eq(definitionExamplesTable.id, input.reusedExampleId),
              isNull(definitionExamplesTable.withdrawnAt)
            )
          )
          .for("share")
      : []
    if (!available)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "Choose an active example from the definition you are replacing."
      })
  }

  const [insertedDefinition] = await tx
    .insert(definitionsTable)
    .values({
      termId: input.termId,
      definitionNumber: allocation.definitionNumber,
      authorId: input.authorId,
      definition: input.definition,
      example: input.example,
      model: input.model ?? null,
      inference: input.inference ?? null,
      prompt: input.prompt ?? null,
      refinedFromId: input.refinedFromId ?? null,
      replacesDefinitionId: input.replacesDefinitionId ?? null,
      reusedExampleId: input.reusedExampleId,
      // Derive this only from the trusted creation helper input. The initial
      // revision below stores the same value as the provenance-bearing act.
      creationSurveyStepId: input.surveyStepId ?? null,
      createdVia: input.createdVia ?? "classic"
    })
    .returning()

  const [revision] = await tx
    .insert(definitionRevisionsTable)
    .values({
      definitionId: insertedDefinition.id,
      version: 1,
      previousRevisionId: null,
      definitionDiff: [[DiffOp.Insert, input.definition]],
      exampleDiff: [[DiffOp.Insert, input.example]],
      editorId: input.authorId,
      changeNote: input.changeNote.trim(),
      source: input.source,
      model: input.model ?? null,
      inference: input.inference ?? null,
      prompt: input.prompt ?? null,
      derivedFromRevisionId: input.derivedFromRevisionId ?? null,
      sourceRefinementId: input.sourceRefinementId ?? null,
      surveyStepId: input.surveyStepId ?? null,
      charsAdded: input.definition.length + input.example.length,
      changeDelta: "1.000"
    })
    .returning()

  const [definition] = await tx
    .update(definitionsTable)
    .set({ currentRevisionId: revision.id })
    .where(eq(definitionsTable.id, insertedDefinition.id))
    .returning()

  const exampleText = initialExample || input.example
  if (exampleText.trim()) {
    const actorKind = await exampleActorKindForUser(tx, input.authorId)
    await createDefinitionExample(tx, {
      definitionId: definition.id,
      sourceRevisionId: revision.id,
      text: exampleText,
      authorId: input.authorId,
      actorKind,
      // A contributor-entered initial example is not generated or rewritten
      // by the model that may have drafted the definition.
      generation: initialExample
        ? undefined
        : exampleStampFromLegacyGeneration(
            input.model,
            input.prompt,
            input.inference
          )
    })
  }

  return { definition, revision }
}

/**
 * Append one immutable revision and move the stable definition record to it.
 *
 * The stable `definitions` row retains a current-content mirror during the
 * additive migration window so an older release can still read the database.
 * `definitionRevisions` is canonical for history and version-scoped activity.
 */
export async function publishDefinitionRevision(
  tx: DatabaseTransaction,
  input: PublishDefinitionRevisionInput
) {
  const [stableDefinition] = await tx
    .select()
    .from(definitionsTable)
    .where(eq(definitionsTable.id, input.definitionId))
    .for("update")

  if (!stableDefinition)
    throw new Error(`Definition ${input.definitionId} does not exist`)

  if (
    input.expectedRevisionId !== undefined &&
    stableDefinition.currentRevisionId !== input.expectedRevisionId
  )
    throw new RevisionConflictError()

  const currentRevision = stableDefinition.currentRevisionId
    ? await tx.query.definitionRevisionsTable.findFirst({
        where: and(
          eq(definitionRevisionsTable.id, stableDefinition.currentRevisionId),
          eq(definitionRevisionsTable.definitionId, stableDefinition.id)
        )
      })
    : await tx.query.definitionRevisionsTable.findFirst({
        where: eq(definitionRevisionsTable.definitionId, stableDefinition.id),
        orderBy: desc(definitionRevisionsTable.version)
      })

  if (
    !input.allowUnchangedContent &&
    stableDefinition?.definition === input.definition &&
    stableDefinition.example === input.example
  )
    throw new RevisionNoChangeError()

  const definitionDiff = createTextDiff(
    stableDefinition.definition,
    input.definition
  )
  const exampleDiff = createTextDiff(stableDefinition.example, input.example)
  const { charsAdded, charsRemoved, changeDelta } = revisionDiffMetrics([
    definitionDiff,
    exampleDiff
  ])
  const [revision] = await tx
    .insert(definitionRevisionsTable)
    .values({
      definitionId: stableDefinition.id,
      version: (currentRevision?.version ?? 0) + 1,
      previousRevisionId: currentRevision?.id ?? null,
      definitionDiff,
      exampleDiff,
      editorId: input.editorId,
      changeNote: input.changeNote.trim(),
      source: input.source,
      // Attribution belongs to this exact revision. Human edits and rollbacks
      // must not inherit an earlier model stamp.
      model: input.model ?? null,
      inference: input.inference ?? null,
      prompt: input.prompt ?? null,
      derivedFromRevisionId: input.derivedFromRevisionId ?? null,
      sourceRefinementId: input.sourceRefinementId ?? null,
      charsAdded,
      charsRemoved,
      changeDelta
    })
    .returning()

  const [definition] = await tx
    .update(definitionsTable)
    .set({
      currentRevisionId: revision.id,
      definition: input.definition,
      example: input.example!,
      model: revision.model,
      inference: revision.inference,
      prompt: revision.prompt,
      score: 0
    })
    .where(eq(definitionsTable.id, stableDefinition.id))
    .returning()

  return { definition, revision, previousRevision: currentRevision ?? null }
}
