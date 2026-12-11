import "server-only"

import {
  db,
  definitionExamplesTable,
  definitionExampleSelectionsTable,
  definitionsTable
} from "@yamz/db"
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm"

/*
 * A current-state compatibility projection for views that have room for one
 * example. Prefer the explicitly featured active contribution, then the first
 * active normalized example if a damaged/imported record has no selection.
 * The legacy scalar is consulted only when no active normalized example exists.
 */
export const currentFeaturedExampleText = () => sql<string>`coalesce((
  select normalized_example.text
  from ${definitionExamplesTable} normalized_example
  left join ${definitionExampleSelectionsTable} active_selection
    on active_selection."exampleId" = normalized_example.id
   and active_selection."definitionId" = ${definitionsTable.id}
   and active_selection."endedAt" is null
  where (normalized_example."definitionId" = ${definitionsTable.id} or normalized_example.id = ${definitionsTable.reusedExampleId})
    and normalized_example."withdrawnAt" is null
  order by (active_selection.id is not null) desc,
           (normalized_example."definitionId" = ${definitionsTable.id}) desc,
           normalized_example."exampleNumber" asc,
           normalized_example.id asc
  limit 1
), ${definitionsTable.example})`

export type ActiveDefinitionExampleText = {
  definitionId: number
  exampleNumber: number
  text: string
  isFeatured: boolean
}

/*
 * Load every active example for a set of definitions in one query. SKOS uses
 * this rather than one query per definition. Ordering puts the featured value
 * first while retaining permanent example-number order for the remainder.
 */
export const activeExampleTextsForDefinitions = async (
  definitionIds: number[],
  reader: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db
): Promise<ActiveDefinitionExampleText[]> => {
  if (definitionIds.length === 0) return []

  const isFeatured = sql<boolean>`${definitionExampleSelectionsTable.id} is not null`

  return reader
    .select({
      definitionId: definitionsTable.id,
      exampleNumber: definitionExamplesTable.exampleNumber,
      text: definitionExamplesTable.text,
      isFeatured: isFeatured.as("isFeatured")
    })
    .from(definitionsTable)
    .innerJoin(
      definitionExamplesTable,
      or(
        eq(definitionExamplesTable.definitionId, definitionsTable.id),
        eq(definitionExamplesTable.id, definitionsTable.reusedExampleId)
      )
    )
    .leftJoin(
      definitionExampleSelectionsTable,
      and(
        eq(
          definitionExampleSelectionsTable.exampleId,
          definitionExamplesTable.id
        ),
        eq(definitionExampleSelectionsTable.definitionId, definitionsTable.id),
        isNull(definitionExampleSelectionsTable.endedAt)
      )
    )
    .where(
      and(
        inArray(definitionsTable.id, definitionIds),
        isNull(definitionExamplesTable.withdrawnAt)
      )
    )
    .orderBy(
      asc(definitionsTable.id),
      desc(isFeatured),
      desc(
        sql`${definitionExamplesTable.definitionId} = ${definitionsTable.id}`
      ),
      asc(definitionExamplesTable.exampleNumber),
      asc(definitionExamplesTable.id)
    )
}
