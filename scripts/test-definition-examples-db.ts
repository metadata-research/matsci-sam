/*
 * Database checks for independently contributed definition examples. All
 * fixtures and selection-history changes run in one transaction that is
 * deliberately rolled back before the script exits.
 */

import assert from "node:assert/strict"
import { and, asc, eq, isNull, sql } from "drizzle-orm"
import { DEFAULT_VOCABULARY_SLUG } from "../lib/public-identifiers"

class Rollback extends Error {}

const main = async () => {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL must point at a migrated database")
    process.exit(2)
  }

  const {
    db,
    definitionExamplesTable,
    definitionExampleSelectionsTable,
    termsTable,
    usersTable
  } = await import("../drizzle")
  const { createDefinitionWithInitialRevision } = await import(
    "../lib/definition-revisions"
  )
  const { activeExampleTextsForDefinitions } = await import(
    "../lib/definition-example-queries"
  )
  const { buildTermProvenance } = await import("../lib/provenance")
  const {
    createDefinitionExample,
    DefinitionExampleStaleRevisionError,
    selectDefinitionExample
  } = await import("../lib/definition-examples")

  const stamp = Date.now().toString(36)

  try {
    await db.transaction(async (tx) => {
      const [author] = await tx
        .insert(usersTable)
        .values({ name: `Definition example test ${stamp}` })
        .returning({ id: usersTable.id })
      const [term] = await tx
        .insert(termsTable)
        .values({
          vocabularySlug: DEFAULT_VOCABULARY_SLUG,
          term: `definition example test ${stamp}`,
          slug: `definition_example_test_${stamp}`
        })
        .returning({ id: termsTable.id })
      const { definition, revision } =
        await createDefinitionWithInitialRevision(tx, {
          termId: term.id,
          authorId: author.id,
          definition: "A fixture definition for testing multiple examples.",
          initialExample: "  First independent example.  ",
          example: "",
          changeNote: "fixture",
          source: "ai_assisted",
          model: "definition-draft-model",
          prompt: "Draft only the definition."
        })

      const [initialExample] = await tx
        .select()
        .from(definitionExamplesTable)
        .where(eq(definitionExamplesTable.definitionId, definition.id))
      assert.ok(initialExample)
      assert.equal(definition.example, "", "legacy example mirror stays empty")
      assert.equal(initialExample.exampleNumber, 1)
      assert.equal(initialExample.sourceRevisionId, revision.id)
      assert.equal(initialExample.text, "First independent example.")
      assert.equal(initialExample.authorId, author.id)
      assert.equal(initialExample.actorKind, "human")
      assert.equal(
        initialExample.model,
        null,
        "the definition model is not attributed to the author's example"
      )
      assert.equal(initialExample.promptHash, null)
      assert.equal(initialExample.promptText, null)

      await assert.rejects(
        createDefinitionExample(tx, {
          definitionId: definition.id,
          sourceRevisionId: revision.id + 1,
          text: "This example names a stale source revision.",
          authorId: author.id,
          actorKind: "human"
        }),
        DefinitionExampleStaleRevisionError
      )

      const second = await createDefinitionExample(tx, {
        definitionId: definition.id,
        sourceRevisionId: revision.id,
        text: "Second independent example.",
        authorId: author.id,
        actorKind: "human"
      })

      assert.equal(second.example.exampleNumber, 2)
      assert.equal(second.isFeatured, false)

      const [reviewer] = await tx
        .insert(usersTable)
        .values({ name: `Replacement reviewer ${stamp}` })
        .returning({ id: usersTable.id })
      const proposal = {
        termId: term.id,
        authorId: reviewer.id,
        definition:
          "A corrected definition referring to the published example.",
        example: "",
        changeNote: "Replacement proposal",
        source: "initial" as const,
        replacesDefinitionId: definition.id,
        reusedExampleId: second.example.id
      }
      const replacement = await createDefinitionWithInitialRevision(
        tx,
        proposal
      )
      assert.equal(replacement.definition.reusedExampleId, second.example.id)
      assert.equal(replacement.definition.authorId, reviewer.id)
      assert.equal(replacement.definition.example, "")
      assert.deepEqual(
        await tx.query.definitionExamplesTable.findMany({
          where: eq(
            definitionExamplesTable.definitionId,
            replacement.definition.id
          )
        }),
        []
      )
      assert.deepEqual(
        await tx.query.definitionExamplesTable.findFirst({
          where: eq(definitionExamplesTable.id, second.example.id)
        }),
        second.example,
        "reuse preserves the original example, contributor and publication date"
      )
      const chained = await createDefinitionWithInitialRevision(tx, {
        ...proposal,
        replacesDefinitionId: replacement.definition.id
      })
      assert.equal(chained.definition.reusedExampleId, second.example.id)
      assert.deepEqual(
        (
          await activeExampleTextsForDefinitions(
            [replacement.definition.id],
            tx
          )
        ).map((row) => row.text),
        [second.example.text]
      )
      const provenance = await buildTermProvenance(term.id, { reader: tx })
      assert.ok(provenance)
      const originalNode = `definition_${definition.definitionNumber}_example_2`
      assert.ok(
        provenance.graph.edges.some(
          (edge) =>
            edge.source === `act_revision_${replacement.revision.id}` &&
            edge.rel === "used" &&
            edge.target === originalNode
        )
      )
      assert.deepEqual(
        provenance.graph.edges
          .filter(
            (edge) =>
              edge.source === originalNode && edge.rel === "wasAttributedTo"
          )
          .map((edge) => edge.target),
        [`user_${author.id}`]
      )
      await assert.rejects(
        tx.transaction((savepoint) =>
          createDefinitionWithInitialRevision(savepoint, {
            ...proposal,
            replacesDefinitionId: replacement.definition.id,
            reusedExampleId: initialExample.id
          })
        ),
        /Choose an active example/,
        "only examples offered on the source definition can be selected"
      )
      await assert.rejects(
        tx.transaction(async (savepoint) => {
          await savepoint
            .update(definitionExamplesTable)
            .set({ withdrawnAt: new Date().toISOString() })
            .where(eq(definitionExamplesTable.id, second.example.id))
          assert.deepEqual(
            await activeExampleTextsForDefinitions(
              [replacement.definition.id],
              savepoint
            ),
            [],
            "a withdrawn source disappears from the replacement"
          )
          await createDefinitionWithInitialRevision(savepoint, proposal)
        }),
        /Choose an active example/,
        "withdrawal after a form opens prevents stale reuse"
      )

      const examples = await tx
        .select({
          id: definitionExamplesTable.id,
          number: definitionExamplesTable.exampleNumber,
          sourceRevisionId: definitionExamplesTable.sourceRevisionId
        })
        .from(definitionExamplesTable)
        .where(eq(definitionExamplesTable.definitionId, definition.id))
        .orderBy(asc(definitionExamplesTable.exampleNumber))
      assert.deepEqual(
        examples.map(({ id, number, sourceRevisionId }) => ({
          id,
          number,
          sourceRevisionId
        })),
        [
          { id: initialExample.id, number: 1, sourceRevisionId: revision.id },
          { id: second.example.id, number: 2, sourceRevisionId: revision.id }
        ]
      )

      await selectDefinitionExample(tx, {
        definitionId: definition.id,
        exampleId: second.example.id,
        selectedById: author.id
      })
      await selectDefinitionExample(tx, {
        definitionId: definition.id,
        exampleId: second.example.id,
        selectedById: author.id
      })

      const selections = await tx
        .select({
          exampleId: definitionExampleSelectionsTable.exampleId,
          endedAt: definitionExampleSelectionsTable.endedAt,
          endedById: definitionExampleSelectionsTable.endedById
        })
        .from(definitionExampleSelectionsTable)
        .where(eq(definitionExampleSelectionsTable.definitionId, definition.id))
        .orderBy(asc(definitionExampleSelectionsTable.id))
      assert.equal(selections.length, 2, "idempotent selection appends no row")
      assert.equal(selections[0].exampleId, initialExample.id)
      assert.ok(selections[0].endedAt)
      assert.equal(selections[0].endedById, author.id)
      assert.equal(selections[1].exampleId, second.example.id)
      assert.equal(selections[1].endedAt, null)
      assert.equal(selections[1].endedById, null)

      const [activeSelection] = await tx
        .select({ exampleId: definitionExampleSelectionsTable.exampleId })
        .from(definitionExampleSelectionsTable)
        .where(
          and(
            eq(definitionExampleSelectionsTable.definitionId, definition.id),
            isNull(definitionExampleSelectionsTable.endedAt)
          )
        )
      assert.equal(activeSelection.exampleId, second.example.id)

      const historyIndex = await tx.execute(sql`
        SELECT indexdef
        FROM pg_indexes
        WHERE schemaname = current_schema()
          AND indexname = 'definition_example_selections_definition_history_idx'
      `)
      assert.equal(historyIndex.rows.length, 1)
      assert.match(
        String(historyIndex.rows[0]?.indexdef),
        /\("definitionId", "selectedAt", id\)/,
        "featured-example history has its definition/time/id index"
      )

      let immutableUpdateRejected = false
      try {
        await tx.transaction(async (savepoint) => {
          await savepoint
            .update(definitionExamplesTable)
            .set({ text: "Rewritten example." })
            .where(eq(definitionExamplesTable.id, initialExample.id))
        })
      } catch (error) {
        const cause = (error as { cause?: unknown }).cause ?? error
        immutableUpdateRejected = String(cause).includes(
          "definition example content and provenance are immutable"
        )
      }
      assert.ok(immutableUpdateRejected, "published example text is immutable")

      let immutableAttributionRejected = false
      try {
        await tx.transaction(async (savepoint) => {
          await savepoint
            .update(definitionExamplesTable)
            .set({ authorId: null, actorKind: null })
            .where(eq(definitionExamplesTable.id, initialExample.id))
        })
      } catch (error) {
        const cause = (error as { cause?: unknown }).cause ?? error
        immutableAttributionRejected = String(cause).includes(
          "definition example content and provenance are immutable"
        )
      }
      assert.ok(
        immutableAttributionRejected,
        "published example attribution is immutable after migration repair"
      )

      let immutableSelectionOriginRejected = false
      try {
        await tx.transaction(async (savepoint) => {
          await savepoint
            .update(definitionExampleSelectionsTable)
            .set({ selectedById: null })
            .where(
              eq(definitionExampleSelectionsTable.exampleId, second.example.id)
            )
        })
      } catch (error) {
        const cause = (error as { cause?: unknown }).cause ?? error
        immutableSelectionOriginRejected = String(cause).includes(
          "definition example selection history is immutable"
        )
      }
      assert.ok(
        immutableSelectionOriginRejected,
        "featured-example selection origin is immutable after migration repair"
      )

      let endedSelectionRewriteRejected = false
      try {
        await tx.transaction(async (savepoint) => {
          await savepoint
            .update(definitionExampleSelectionsTable)
            .set({ endedAt: "2099-01-01T00:00:00.000Z" })
            .where(
              eq(definitionExampleSelectionsTable.exampleId, initialExample.id)
            )
        })
      } catch (error) {
        const cause = (error as { cause?: unknown }).cause ?? error
        endedSelectionRewriteRejected = String(cause).includes(
          "definition example selection history is immutable"
        )
      }
      assert.ok(
        endedSelectionRewriteRejected,
        "an ended featured-example interval cannot be rewritten"
      )

      let fabricatedLegacyActorRejected = false
      try {
        await tx.transaction(async (savepoint) => {
          await savepoint.insert(definitionExamplesTable).values({
            definitionId: definition.id,
            exampleNumber: 3,
            sourceRevisionId: revision.id,
            text: "A legacy row must not invent an example contributor.",
            authorId: author.id,
            actorKind: "human",
            legacyBackfill: true
          })
        })
      } catch (error) {
        const cause = (error as { cause?: unknown }).cause ?? error
        fabricatedLegacyActorRejected = String(cause).includes(
          "definition_examples_attribution_complete_or_legacy"
        )
      }
      assert.ok(
        fabricatedLegacyActorRejected,
        "legacy examples require unknown actor attribution"
      )

      let fabricatedLegacySelectorRejected = false
      try {
        await tx.transaction(async (savepoint) => {
          await savepoint.insert(definitionExampleSelectionsTable).values({
            definitionId: definition.id,
            exampleId: initialExample.id,
            selectedById: author.id,
            selectedAt: "2026-01-01T00:00:00.000Z",
            endedAt: "2026-01-01T00:00:00.000Z",
            endedById: author.id,
            legacyBackfill: true
          })
        })
      } catch (error) {
        const cause = (error as { cause?: unknown }).cause ?? error
        fabricatedLegacySelectorRejected = String(cause).includes(
          "definition_example_selections_actor_or_legacy"
        )
      }
      assert.ok(
        fabricatedLegacySelectorRejected,
        "legacy feature intervals require an unknown selector"
      )

      throw new Rollback()
    })
  } catch (error) {
    if (!(error instanceof Rollback)) throw error
  }

  console.log("Definition example database tests passed")
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
