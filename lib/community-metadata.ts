import "server-only"
import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import {
  communitiesTable,
  communityMetadataFieldsTable,
  db,
  definitionRevisionsTable,
  definitionsTable,
  termMetadataAssertionsTable,
  termsTable,
  usersTable,
  vocabulariesTable,
  type CommunityMetadataFieldDatatype
} from "@yamz/db"
import { vocabularyContentVisible } from "./community-access"
import type { MetadataCatalogField } from "./dictionary-metadata"
import { en, TTL_PREFIXES, turtleBlock } from "./kos-export"
import {
  communityMetadataFieldIri,
  communityMetadataProfileIri,
  communityMetadataProfilePath,
  parseCommunityMetadataFieldIri
} from "./community-metadata-iri"
import { identifierBaseUrl, termUri, vocabularyUri } from "./public-identifiers"
import { lit } from "./rdf-literal"
import {
  isPublicMetadataAssertion,
  metadataAssertionEvidenceTurtle,
  metadataAssertionFact,
  metadataAssertionUri
} from "./term-metadata-rdf"

/*
 * A community's own record fields, such as the columns of a lab run sheet.
 *
 * Communities are application routes and are never published identifiers, so
 * a community's fields are published under its vocabulary, which is: one
 * profile per community vocabulary at /metadata/profiles/<vocabulary>, one
 * field per fragment, and one Turtle document at the same path plus .ttl. The
 * document is an owl:Ontology so it can be loaded unchanged by a server that
 * keeps one ontology per file.
 */

const base = () => identifierBaseUrl.replace(/\/+$/, "")

type Reader = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0]

const XSD: Record<CommunityMetadataFieldDatatype, string> = {
  decimal: "xsd:decimal",
  integer: "xsd:integer",
  string: "xsd:string",
  dateTime: "xsd:dateTime",
  boolean: "xsd:boolean"
}

const fieldColumns = {
  id: communityMetadataFieldsTable.id,
  key: communityMetadataFieldsTable.key,
  label: communityMetadataFieldsTable.label,
  description: communityMetadataFieldsTable.description,
  datatype: communityMetadataFieldsTable.datatype,
  unit: communityMetadataFieldsTable.unit,
  createdAt: communityMetadataFieldsTable.createdAt,
  createdById: communityMetadataFieldsTable.createdById,
  retiredAt: communityMetadataFieldsTable.retiredAt,
  vocabularySlug: communitiesTable.vocabularySlug,
  vocabularyTitle: vocabulariesTable.title
}

/** Every field of one community, retired ones included, oldest first. */
export async function communityMetadataFields(
  communityId: number,
  reader: Reader = db
) {
  return reader
    .select(fieldColumns)
    .from(communityMetadataFieldsTable)
    .innerJoin(
      communitiesTable,
      eq(communitiesTable.id, communityMetadataFieldsTable.communityId)
    )
    .innerJoin(
      vocabulariesTable,
      eq(vocabulariesTable.slug, communitiesTable.vocabularySlug)
    )
    .where(eq(communityMetadataFieldsTable.communityId, communityId))
    .orderBy(
      asc(communityMetadataFieldsTable.createdAt),
      asc(communityMetadataFieldsTable.id)
    )
}

/** The live field an IRI names, when its community's vocabulary is readable. */
export async function findCommunityMetadataField(
  iri: string,
  viewerId: number | null,
  reader: Reader = db
) {
  const parsed = parseCommunityMetadataFieldIri(iri)
  if (!parsed) return null
  const [row] = await reader
    .select(fieldColumns)
    .from(communityMetadataFieldsTable)
    .innerJoin(
      communitiesTable,
      eq(communitiesTable.id, communityMetadataFieldsTable.communityId)
    )
    .innerJoin(
      vocabulariesTable,
      eq(vocabulariesTable.slug, communitiesTable.vocabularySlug)
    )
    .where(
      and(
        eq(communitiesTable.vocabularySlug, parsed.vocabularySlug),
        eq(communityMetadataFieldsTable.key, parsed.key),
        isNull(communityMetadataFieldsTable.retiredAt),
        vocabularyContentVisible(communitiesTable.vocabularySlug, viewerId)
      )
    )
    .limit(1)
  return row ?? null
}

type FieldRow = Awaited<ReturnType<typeof communityMetadataFields>>[number]

const catalogEntry = (field: FieldRow): MetadataCatalogField => ({
  key: `community:${field.vocabularySlug}:${field.key}`,
  iri: communityMetadataFieldIri(field.vocabularySlug, field.key),
  label: field.label,
  profileKey: `community:${field.vocabularySlug}`,
  profileLabel: `${field.vocabularyTitle} · community fields`,
  sourceUrl: communityMetadataProfileIri(field.vocabularySlug),
  sourceVersion: "live",
  status: "proposed",
  description:
    field.description ??
    `The ${field.key} field of the ${field.vocabularyTitle} records.`,
  required: null,
  valueGuidance: [
    `Recorded as ${field.datatype}`,
    field.unit ? `in ${field.unit} (UCUM)` : null
  ]
    .filter(Boolean)
    .join(" "),
  path: `${communityMetadataProfilePath(field.vocabularySlug)}#${field.key}`
})

/** Live fields of every community whose vocabulary the viewer can read. */
export async function communityCatalogFields(
  viewerId: number | null,
  reader: Reader = db
) {
  const rows = await reader
    .select(fieldColumns)
    .from(communityMetadataFieldsTable)
    .innerJoin(
      communitiesTable,
      eq(communitiesTable.id, communityMetadataFieldsTable.communityId)
    )
    .innerJoin(
      vocabulariesTable,
      eq(vocabulariesTable.slug, communitiesTable.vocabularySlug)
    )
    .where(
      and(
        isNull(communityMetadataFieldsTable.retiredAt),
        isNull(communitiesTable.retiredAt),
        vocabularyContentVisible(communitiesTable.vocabularySlug, viewerId)
      )
    )
    .orderBy(
      asc(vocabulariesTable.title),
      asc(communityMetadataFieldsTable.createdAt)
    )
  return rows.map(catalogEntry)
}

const dateTime = (value: string) =>
  `${lit(new Date(value).toISOString())}^^xsd:dateTime`

/**
 * One community's fields and every accepted statement that links a term or a
 * definition revision to them, with the attribution the per-term provenance
 * export gives the same statement. Null when the vocabulary is unreadable or
 * belongs to no community.
 */
export async function communityMetadataTurtle(
  vocabularySlug: string,
  viewerId: number | null,
  reader: Reader = db
) {
  const [community] = await reader
    .select({
      id: communitiesTable.id,
      vocabularySlug: communitiesTable.vocabularySlug,
      title: vocabulariesTable.title
    })
    .from(communitiesTable)
    .innerJoin(
      vocabulariesTable,
      eq(vocabulariesTable.slug, communitiesTable.vocabularySlug)
    )
    .where(
      and(
        eq(communitiesTable.vocabularySlug, vocabularySlug),
        vocabularyContentVisible(communitiesTable.vocabularySlug, viewerId)
      )
    )
    .limit(1)
  if (!community) return null

  const fields = await communityMetadataFields(community.id, reader)
  const iris = fields.map((field) =>
    communityMetadataFieldIri(field.vocabularySlug, field.key)
  )
  const assertions = iris.length
    ? await reader
        .select({
          row: termMetadataAssertionsTable,
          term: {
            id: termsTable.id,
            slug: termsTable.slug,
            vocabularySlug: termsTable.vocabularySlug
          },
          revision: {
            id: definitionRevisionsTable.id,
            termId: definitionsTable.termId,
            definitionNumber: definitionsTable.definitionNumber,
            version: definitionRevisionsTable.version
          }
        })
        .from(termMetadataAssertionsTable)
        .innerJoin(
          termsTable,
          eq(termsTable.id, termMetadataAssertionsTable.termId)
        )
        .leftJoin(
          definitionRevisionsTable,
          eq(
            definitionRevisionsTable.id,
            termMetadataAssertionsTable.definitionRevisionId
          )
        )
        .leftJoin(
          definitionsTable,
          eq(definitionsTable.id, definitionRevisionsTable.definitionId)
        )
        .where(
          and(
            inArray(termMetadataAssertionsTable.value, iris),
            eq(termMetadataAssertionsTable.status, "accepted"),
            isNull(termsTable.hiddenAt),
            vocabularyContentVisible(termsTable.vocabularySlug, viewerId)
          )
        )
        .orderBy(
          asc(termMetadataAssertionsTable.createdAt),
          asc(termMetadataAssertionsTable.id)
        )
    : []

  const userIds = [
    ...new Set(
      [
        ...fields.map((field) => field.createdById),
        ...assertions.flatMap(({ row }) => [
          row.assertedById,
          row.reviewedById,
          row.retractedById
        ])
      ].filter((id): id is number => id !== null)
    )
  ]
  const users = new Map(
    (userIds.length
      ? await reader
          .select({ id: usersTable.id, name: usersTable.name })
          .from(usersTable)
          .where(inArray(usersTable.id, userIds))
      : []
    ).map((user) => [user.id, user])
  )

  const profile = communityMetadataProfileIri(community.vocabularySlug)
  // A field's creator has no term to hang a provenance IRI from, so the agent
  // is local to this document. A statement's agents reuse the IRI the term's
  // own provenance export gives them, so the two graphs join on it.
  const fieldAgent = (id: number) => `${profile}#agent_${id}`
  const termAgent = (
    term: { slug: string; vocabularySlug: string },
    id: number
  ) => `${termUri(term.slug, term.vocabularySlug)}/provenance#user_${id}`
  const agents = new Map<string, number>()

  const modified = [
    ...fields.map((field) => field.retiredAt ?? field.createdAt),
    ...assertions.map(
      ({ row }) => row.retractedAt ?? row.reviewedAt ?? row.createdAt
    )
  ].sort()
  const header = [
    "a owl:Ontology, matsci:MetadataProfile",
    `rdfs:label ${en(`${community.title} metadata fields`)}`,
    `rdfs:comment ${en(
      "Record fields defined by this community, and the dictionary entries and definition revisions that describe them. Generated from MatSci-SAM."
    )}`,
    `dcterms:isPartOf <${vocabularyUri(community.vocabularySlug)}>`
  ]
  if (modified.length)
    header.push(`dcterms:modified ${dateTime(modified[modified.length - 1])}`)

  const blocks = [turtleBlock(profile, header)]
  blocks.push(
    turtleBlock(`${base()}/metadata#unitCode`, [
      "a rdf:Property",
      `rdfs:label ${en("Unit code")}`,
      `rdfs:comment ${en(
        "The UCUM code of the unit in which a community record field is recorded."
      )}`
    ])
  )

  for (const field of fields) {
    const pairs = [
      "a rdf:Property, matsci:MetadataField",
      `rdfs:label ${en(field.label)}`,
      `dcterms:identifier ${lit(field.key)}`,
      `rdfs:isDefinedBy <${profile}>`,
      `rdfs:range ${XSD[field.datatype]}`,
      `dcterms:created ${dateTime(field.createdAt)}`,
      `prov:wasAttributedTo <${fieldAgent(field.createdById)}>`
    ]
    agents.set(fieldAgent(field.createdById), field.createdById)
    if (field.description) pairs.push(`rdfs:comment ${en(field.description)}`)
    if (field.unit) pairs.push(`matsci:unitCode ${lit(field.unit)}`)
    if (field.retiredAt)
      pairs.push(
        `owl:deprecated true`,
        `prov:invalidatedAtTime ${dateTime(field.retiredAt)}`
      )
    blocks.push(
      turtleBlock(
        communityMetadataFieldIri(field.vocabularySlug, field.key),
        pairs
      )
    )
  }

  // Current statements are asserted directly. Every accepted statement, current
  // or retracted, is also kept as an attributed record.
  const current = new Map<string, Set<string>>()
  for (const { row, term, revision } of assertions) {
    if (!isPublicMetadataAssertion(row)) continue
    const fact = metadataAssertionFact(
      row,
      term,
      revision &&
        revision.id !== null &&
        revision.termId !== null &&
        revision.definitionNumber !== null &&
        revision.version !== null
        ? {
            id: revision.id,
            termId: revision.termId,
            definitionNumber: revision.definitionNumber,
            version: revision.version
          }
        : undefined
    )
    if (row.retractedAt === null) {
      const pairs = current.get(fact.subject) ?? new Set<string>()
      pairs.add(`<${fact.predicate}> <${fact.value}>`)
      current.set(fact.subject, pairs)
    }
    const agentIri = (id: number | null) => {
      if (id === null) return null
      const iri = termAgent(term, id)
      agents.set(iri, id)
      return iri
    }
    blocks.push(
      metadataAssertionEvidenceTurtle({
        row,
        fact,
        uri: metadataAssertionUri(fact.subject, row.id),
        authorIri: agentIri(row.assertedById)!,
        reviewerIri: agentIri(row.reviewedById),
        retractorIri: agentIri(row.retractedById)
      })
    )
  }
  for (const [subject, pairs] of current)
    blocks.push(turtleBlock(subject, [...pairs]))
  for (const [iri, id] of agents)
    blocks.push(
      turtleBlock(iri, [
        "a prov:Agent",
        `rdfs:label ${lit(users.get(id)?.name?.trim() || "Contributor")}`
      ])
    )

  return `${TTL_PREFIXES}${blocks.filter(Boolean).join("\n")}`
}
