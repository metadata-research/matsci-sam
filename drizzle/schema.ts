import type { InferenceMetadata } from "../lib/llm/types"
import type { Diff } from "diff-match-patch-ts"
import { relations, sql } from "drizzle-orm"
import {
  integer,
  varchar,
  pgTable,
  boolean,
  text,
  timestamp,
  pgEnum,
  primaryKey,
  real,
  index,
  uniqueIndex,
  foreignKey,
  check,
  type AnyPgColumn,
  jsonb,
  numeric,
  unique,
  uuid,
  customType
} from "drizzle-orm/pg-core"

export const userRoleEnum = pgEnum("user_role", ["user", "moderator", "admin"])
export const feedbackStatusEnum = pgEnum("feedback_status", [
  "open",
  "resolved"
])

// --- USERS ---
export type User = typeof usersTable.$inferSelect
export const usersTable = pgTable(
  "users",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    googleId: varchar().unique(undefined, { nulls: "distinct" }),
    // Populated only by the verified ORCID OAuth/linking flow. Never accept an
    // ORCID iD from a profile form.
    orcidId: varchar({ length: 19 }).unique(undefined, { nulls: "distinct" }),
    name: varchar({ length: 255 }),
    firstName: varchar({ length: 100 }),
    lastName: varchar({ length: 100 }),
    affiliation: varchar({ length: 255 }),
    email: varchar({ length: 254 }),
    // Google identities are verified by Google. Passwordless email identities
    // set this timestamp only after a one-time link has been claimed.
    emailVerifiedAt: timestamp({ mode: "string" }),
    isAi: boolean().notNull().default(false),
    // Explicit consent for the public contributor page. Attribution remains
    // visible when this is false, but names render as plain text.
    isProfilePublic: boolean().notNull().default(false),
    role: userRoleEnum().notNull().default("user"),
    // Reputation multiplier, stored per user; not yet applied to vote tallies
    weight: real().notNull().default(1),
    // The community this person is currently working in. Null means the
    // unscoped view, which is the default and not a fallback: a signed-out
    // reader, a person in no community, and a person who has not chosen all
    // see the whole vocabulary catalog. Never defaulted and never set at sign-in.
    // Read it through activeCommunityFor, which re-checks membership and
    // liveness, rather than trusting this column alone.
    activeCommunityId: integer().references(
      (): AnyPgColumn => communitiesTable.id
    ),
    createdAt: timestamp({ mode: "string" }).defaultNow().notNull(),
    notifications: boolean().default(false),
    preferredDefinitionAssistant: text().$type<"default" | "agent-one">()
  },
  (table) => [
    // Authentication treats email case-insensitively. AI identities do not
    // authenticate and are excluded from this human-account constraint.
    check(
      "users_definition_assistant_valid",
      sql`${table.preferredDefinitionAssistant} IS NULL OR ${table.preferredDefinitionAssistant} IN ('default', 'agent-one')`
    ),
    uniqueIndex("users_human_email_normalized_unique")
      .on(sql`lower(${table.email})`)
      .where(sql`${table.email} IS NOT NULL AND NOT ${table.isAi}`)
  ]
)

// A single server-owned policy row. Credentials never enter this table. The
// private validation digest binds an explicit successful test to this exact key
// and adapter configuration; only its matching status is exposed by the API.
export const definitionAssistantSettingsTable = pgTable(
  "definitionAssistantSettings",
  {
    id: integer().primaryKey().default(1),
    agentOneEnabled: boolean().notNull().default(false),
    defaultProfile: text()
      .$type<"default" | "agent-one">()
      .notNull()
      .default("default"),
    agentOneTestedAt: timestamp({ mode: "string", withTimezone: true }),
    agentOneValidationHash: text(),
    agentOneValidatedAt: timestamp({ mode: "string", withTimezone: true }),
    updatedAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    check("definition_assistant_settings_singleton", sql`${t.id} = 1`),
    check(
      "definition_assistant_default_valid",
      sql`${t.defaultProfile} IN ('default', 'agent-one')`
    ),
    check(
      "definition_assistant_validation_pair",
      sql`(${t.agentOneValidationHash} IS NULL) = (${t.agentOneValidatedAt} IS NULL)`
    )
  ]
)

// --- AI MODELS ---
// A model that contributes is a user, so every author, co-author, vote and
// provenance path already works for it. What a model additionally has —
// vendor, family, the exact tag it runs under — has no place on a person, so
// it extends the user row rather than widening it. One row per model version:
// two versions of one family produce different text and are different agents.
export type AiModel = typeof aiModelsTable.$inferSelect
export const aiModelsTable = pgTable(
  "aiModels",
  {
    // The user this describes. Also the primary key: a user is at most one
    // model, and a model is exactly one user.
    userId: integer()
      .references(() => usersTable.id)
      .primaryKey(),
    // Public identifier: /models/<slug>. Immutable once published.
    slug: text().notNull().unique(),
    // The exact string the runtime was asked for, e.g. "gemma4:26b" or
    // "claude-opus-5". This is what makes a generation reproducible and what
    // the revision rows record, so it is the identity, not the display name.
    tag: text().notNull().unique(),
    vendor: text().notNull(),
    family: text(),
    parameterSize: text(),
    // Null while the model is in use; set when it is retired from service, so
    // its past contributions keep resolving.
    retiredAt: timestamp({ mode: "string", withTimezone: true }),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (t) => [
    check("ai_models_slug_shape", sql`${t.slug} ~ '^[a-z0-9][a-z0-9_-]*$'`),
    check(
      "ai_models_nonblank",
      sql`btrim(${t.tag}) <> '' AND btrim(${t.vendor}) <> ''
          AND (${t.family} IS NULL OR btrim(${t.family}) <> '')
          AND (${t.parameterSize} IS NULL OR btrim(${t.parameterSize}) <> '')`
    )
  ]
)

export const aiModelsTableRelations = relations(aiModelsTable, ({ one }) => ({
  user: one(usersTable, {
    fields: [aiModelsTable.userId],
    references: [usersTable.id]
  })
}))

// --- EXTERNAL AUTHENTICATION ---
export const oauthAccountsTable = pgTable(
  "oauthAccounts",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    userId: integer()
      .references(() => usersTable.id, { onDelete: "cascade" })
      .notNull(),
    provider: varchar({ length: 32 }).notNull(),
    subject: varchar({ length: 255 }).notNull(),
    // Provider tokens are encrypted before storage. They are never selected by
    // profile/public queries or returned to a browser.
    accessTokenEncrypted: text(),
    refreshTokenEncrypted: text(),
    scope: text(),
    expiresAt: timestamp({ mode: "string" }),
    createdAt: timestamp({ mode: "string" }).defaultNow().notNull(),
    updatedAt: timestamp({ mode: "string" }).defaultNow().notNull()
  },
  (table) => [
    uniqueIndex("oauth_accounts_provider_subject_unique").on(
      table.provider,
      table.subject
    ),
    uniqueIndex("oauth_accounts_user_provider_unique").on(
      table.userId,
      table.provider
    ),
    index("oauth_accounts_user_idx").on(table.userId)
  ]
)

export const emailAuthTokensTable = pgTable(
  "emailAuthTokens",
  {
    // Only the SHA-256 digest is stored. The raw token exists only in the
    // message delivered to the requested mailbox.
    tokenHash: varchar({ length: 64 }).primaryKey(),
    email: varchar({ length: 254 }).notNull(),
    // A token requested through the explicit registration page may create a
    // human account. Ordinary sign-in tokens may only claim an existing one.
    allowAccountCreation: boolean().notNull().default(false),
    expiresAt: timestamp({ mode: "string" }).notNull(),
    usedAt: timestamp({ mode: "string" }),
    createdAt: timestamp({ mode: "string" }).defaultNow().notNull()
  },
  (table) => [
    index("email_auth_tokens_email_created_idx").on(
      table.email,
      table.createdAt
    ),
    index("email_auth_tokens_expires_idx").on(table.expiresAt)
  ]
)

// Short-lived admission receipts, shared by all web inference endpoints.
// No prompts, provider responses, credentials or source text are stored here.
export const inferenceRequestsTable = pgTable(
  "inferenceRequests",
  {
    id: uuid().primaryKey(),
    userId: integer()
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    startedAt: timestamp({ withTimezone: true, mode: "string" }).notNull(),
    expiresAt: timestamp({ withTimezone: true, mode: "string" }).notNull(),
    releasedAt: timestamp({ withTimezone: true, mode: "string" })
  },
  (t) => [
    index("inference_requests_user_started_idx").on(t.userId, t.startedAt),
    index("inference_requests_started_idx").on(t.startedAt),
    index("inference_requests_active_idx")
      .on(t.expiresAt)
      .where(sql`${t.releasedAt} is null`)
  ]
)

export const usersTableRelations = relations(usersTable, ({ many }) => ({
  definitions: many(definitionsTable),
  comments: many(commentsTable),
  votes: many(votesTable),
  oauthAccounts: many(oauthAccountsTable),
  siteFeedback: many(siteFeedbackTable, {
    relationName: "siteFeedbackAuthor"
  }),
  resolvedSiteFeedback: many(siteFeedbackTable, {
    relationName: "siteFeedbackResolver"
  })
}))

export const oauthAccountsTableRelations = relations(
  oauthAccountsTable,
  ({ one }) => ({
    user: one(usersTable, {
      fields: [oauthAccountsTable.userId],
      references: [usersTable.id]
    })
  })
)

// --- SITE FEEDBACK ---
// Lightweight, private feedback about the interface. Identity is taken from
// the server session; a null userId means the submission was anonymous.
export type SiteFeedback = typeof siteFeedbackTable.$inferSelect
export const siteFeedbackTable = pgTable(
  "siteFeedback",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    userId: integer().references(() => usersTable.id, {
      onDelete: "set null"
    }),
    // Store only the root-relative pathname. Query strings and fragments can
    // contain credentials or other sensitive values and are deliberately
    // excluded by both application validation and the database check below.
    pagePath: varchar({ length: 512 }).notNull(),
    message: text().notNull(),
    status: feedbackStatusEnum().notNull().default("open"),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    resolvedAt: timestamp({ mode: "string", withTimezone: true }),
    resolvedByUserId: integer().references(() => usersTable.id, {
      onDelete: "set null"
    })
  },
  (table) => [
    // Equality on status followed by the identity cursor supports the
    // newest-first administrative inbox without an unbounded OFFSET.
    index("site_feedback_status_id_idx").on(table.status, table.id),
    index("site_feedback_user_idx").on(table.userId),
    index("site_feedback_resolved_by_user_idx").on(table.resolvedByUserId),
    check(
      "site_feedback_page_path_shape",
      sql`char_length(${table.pagePath}) > 0
          AND left(${table.pagePath}, 1) = '/'
          AND left(${table.pagePath}, 2) <> '//'
          AND position(chr(92) in ${table.pagePath}) = 0
          AND position('?' in ${table.pagePath}) = 0
          AND position('#' in ${table.pagePath}) = 0
          AND ${table.pagePath} !~ '[[:cntrl:]]'`
    ),
    check(
      "site_feedback_message_content",
      sql`btrim(${table.message}) <> ''
          AND char_length(${table.message}) <= 2000`
    ),
    // Reopening clears resolution metadata. resolvedByUserId may later become
    // null if an administrator account is deleted, while resolvedAt preserves
    // the durable lifecycle event.
    check(
      "site_feedback_resolution_shape",
      sql`(${table.status} = 'open'
            AND ${table.resolvedAt} IS NULL
            AND ${table.resolvedByUserId} IS NULL)
          OR (${table.status} = 'resolved'
            AND ${table.resolvedAt} IS NOT NULL)`
    )
  ]
)

export const siteFeedbackTableRelations = relations(
  siteFeedbackTable,
  ({ one }) => ({
    author: one(usersTable, {
      fields: [siteFeedbackTable.userId],
      references: [usersTable.id],
      relationName: "siteFeedbackAuthor"
    }),
    resolver: one(usersTable, {
      fields: [siteFeedbackTable.resolvedByUserId],
      references: [usersTable.id],
      relationName: "siteFeedbackResolver"
    })
  })
)

// --- VOCABULARIES AND TERMS ---
// A vocabulary is the namespace that owns a term concept. The default
// MatSci-SAM vocabulary keeps the original /vocabulary/<term> identifiers;
// community vocabularies resolve below /vocabulary/<vocabulary>/<term>.
// Collections remain independent and may reference terms from any vocabulary.
// This small allocation table is the concurrency-safe owner of the shared
// one-segment namespace: a root MatSci-SAM term and a community vocabulary
// must never claim the same /vocabulary/<slug> path. Database triggers keep it
// synchronized with the two owning tables.
export const vocabularyRootRoutesTable = pgTable(
  "vocabularyRootRoutes",
  {
    slug: text().primaryKey(),
    ownerKind: text().notNull()
  },
  (table) => [
    check(
      "vocabularyRootRoutes_slug_shape",
      sql`${table.slug} ~ '^[a-z0-9][a-z0-9_-]*$'`
    ),
    check(
      "vocabularyRootRoutes_owner_kind",
      sql`${table.ownerKind} IN ('default_term', 'default_alias', 'vocabulary')`
    )
  ]
)

export type Vocabulary = typeof vocabulariesTable.$inferSelect
export const vocabulariesTable = pgTable(
  "vocabularies",
  {
    // The slug is both the stable namespace key and the public path segment.
    // It is assigned once and never follows later title changes.
    slug: text().primaryKey(),
    title: text().notNull(),
    description: text(),
    // Exactly one vocabulary owns the legacy root identifiers and receives
    // new terms contributed while the user is working in Everything.
    isDefault: boolean().notNull().default(false),
    createdById: integer().references(() => usersTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    retiredAt: timestamp({ mode: "string", withTimezone: true })
  },
  (table) => [
    uniqueIndex("vocabularies_one_default_unique")
      .on(table.isDefault)
      .where(sql`${table.isDefault}`),
    check(
      "vocabularies_slug_shape",
      sql`${table.slug} ~ '^[a-z0-9][a-z0-9_-]*$'`
    ),
    check("vocabularies_title_nonblank", sql`btrim(${table.title}) <> ''`)
  ]
)

export type Term = typeof termsTable.$inferSelect
export const termsTable = pgTable(
  "terms",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    // authorId: integer().references(() => usersTable.id),
    createdAt: timestamp({ mode: "string" }).defaultNow().notNull(),
    vocabularySlug: text()
      .references(() => vocabulariesTable.slug)
      .notNull(),
    term: text().notNull(),
    // Human-readable public identifier. The slug is unique inside its
    // vocabulary, not across the catalog, so two communities may define the
    // same label as genuinely different concepts.
    slug: text().notNull(),
    // The next permanent definition number to allocate for this term. Keeping
    // the counter on the term lets one atomic UPDATE serialize concurrent
    // contributions without deriving identity from mutable ranking or row ids.
    nextDefinitionNumber: integer().notNull().default(1),
    // Discovery curation retains the term and every published contribution.
    // Direct identifiers and historical provenance remain readable.
    hiddenAt: timestamp({ mode: "string", withTimezone: true }),
    hiddenById: integer().references(() => usersTable.id),
    hiddenReason: text(),
    visibilityVersion: integer().notNull().default(0),
    // A sample case shows a community what its work is meant to produce. The
    // note appears on the pages of the term and explains who created it and
    // why. Ordinary terms have none.
    sampleNote: text()
  },
  (table) => [
    uniqueIndex("terms_vocabulary_term_unique").on(
      table.vocabularySlug,
      sql`lower(btrim(${table.term}))`
    ),
    uniqueIndex("terms_vocabulary_slug_unique").on(
      table.vocabularySlug,
      table.slug
    ),
    check("terms_term_nonblank", sql`btrim(${table.term}) <> ''`),
    check("terms_slug_shape", sql`${table.slug} ~ '^[a-z0-9][a-z0-9_-]*$'`),
    // These names are static children below a community term route. Keeping
    // them out of community vocabularies makes every canonical URL resolvable.
    check(
      "terms_community_slug_not_route_keyword",
      sql`${table.vocabularySlug} = 'matsci-sam' OR ${table.slug} NOT IN ('activity', 'definitions', 'provenance', 'rank')`
    ),
    check(
      "terms_next_definition_number_positive",
      sql`${table.nextDefinitionNumber} > 0`
    ),
    check(
      "terms_hidden_state_complete",
      sql`(${table.hiddenAt} IS NULL AND ${table.hiddenById} IS NULL AND ${table.hiddenReason} IS NULL) OR (${table.hiddenAt} IS NOT NULL AND ${table.hiddenById} IS NOT NULL AND ${table.hiddenReason} IS NOT NULL AND length(btrim(${table.hiddenReason})) BETWEEN 1 AND 1000)`
    ),
    check(
      "terms_visibility_version_nonnegative",
      sql`${table.visibilityVersion} >= 0`
    ),
    check(
      "terms_sample_note_length",
      sql`${table.sampleNote} IS NULL OR length(btrim(${table.sampleNote})) BETWEEN 1 AND 2000`
    )
  ]
)

export const termVisibilityEventsTable = pgTable(
  "termVisibilityEvents",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    termId: integer()
      .references(() => termsTable.id)
      .notNull(),
    actorId: integer()
      .references(() => usersTable.id)
      .notNull(),
    action: text().$type<"hide" | "restore">().notNull(),
    reason: text().notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .defaultNow()
      .notNull()
  },
  (table) => [
    index("term_visibility_events_term_time_idx").on(
      table.termId,
      table.createdAt
    ),
    check(
      "term_visibility_events_action_valid",
      sql`${table.action} IN ('hide', 'restore')`
    ),
    check(
      "term_visibility_events_reason_valid",
      sql`length(btrim(${table.reason})) BETWEEN 1 AND 1000`
    )
  ]
)

// Hash-only receipts support atomic duplicate and quota checks. No submitted
// text or authentication data is copied into this table.
export const contributionSubmissionsTable = pgTable(
  "contributionSubmissions",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    userId: integer()
      .references(() => usersTable.id, { onDelete: "cascade" })
      .notNull(),
    kind: text().$type<"definition" | "comment" | "example">().notNull(),
    fingerprint: varchar({ length: 64 }).notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .defaultNow()
      .notNull()
  },
  (table) => [
    index("contribution_submissions_account_kind_time_idx").on(
      table.userId,
      table.kind,
      table.createdAt
    ),
    check(
      "contribution_submissions_kind_valid",
      sql`${table.kind} IN ('definition', 'comment', 'example')`
    ),
    check(
      "contribution_submissions_fingerprint_valid",
      sql`${table.fingerprint} ~ '^[a-f0-9]{64}$'`
    )
  ]
)

export const termsTableRelations = relations(termsTable, ({ one, many }) => ({
  vocabulary: one(vocabulariesTable, {
    fields: [termsTable.vocabularySlug],
    references: [vocabulariesTable.slug]
  }),
  definitions: many(definitionsTable),
  chats: many(chatsTable)
}))

// A term may move to a different vocabulary namespace, but a published route
// never disappears. Each alias records one former route and points straight
// at the term row, so repeated moves still redirect directly to the current
// canonical route rather than creating redirect chains.
export type TermRouteAlias = typeof termRouteAliasesTable.$inferSelect
export const termRouteAliasesTable = pgTable(
  "termRouteAliases",
  {
    vocabularySlug: text()
      .references(() => vocabulariesTable.slug)
      .notNull(),
    termSlug: text().notNull(),
    termId: integer()
      .references(() => termsTable.id)
      .notNull(),
    createdById: integer()
      .references(() => usersTable.id)
      .notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (table) => [
    primaryKey({
      columns: [table.vocabularySlug, table.termSlug],
      name: "termRouteAliases_vocabularySlug_termSlug_pk"
    }),
    index("term_route_aliases_term_idx").on(table.termId),
    check(
      "termRouteAliases_term_slug_shape",
      sql`${table.termSlug} ~ '^[a-z0-9][a-z0-9_-]*$'`
    ),
    check(
      "termRouteAliases_community_slug_not_route_keyword",
      sql`${table.vocabularySlug} = 'matsci-sam' OR ${table.termSlug} NOT IN ('activity', 'definitions', 'provenance', 'rank')`
    )
  ]
)

export const termRouteAliasesTableRelations = relations(
  termRouteAliasesTable,
  ({ one }) => ({
    vocabulary: one(vocabulariesTable, {
      fields: [termRouteAliasesTable.vocabularySlug],
      references: [vocabulariesTable.slug]
    }),
    term: one(termsTable, {
      fields: [termRouteAliasesTable.termId],
      references: [termsTable.id]
    }),
    createdBy: one(usersTable, {
      fields: [termRouteAliasesTable.createdById],
      references: [usersTable.id]
    })
  })
)

// --- DEFINITIONS ---
export const definitionSourceEnum = pgEnum("definition_source", [
  "classic",
  "interactive"
])

export type Definition = typeof definitionsTable.$inferSelect
export type DefinitionWithAuthor = Definition & { author: User }
export const definitionsTable = pgTable(
  "definitions",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    termId: integer()
      .references(() => termsTable.id)
      .notNull(),
    // Permanent, one-based identity within the term. Public definition IRIs
    // use the term slug plus this number. Never derive or renumber it from
    // score/rank.
    definitionNumber: integer().notNull(),
    authorId: integer().references(() => usersTable.id),
    definition: text().notNull(),
    example: text().notNull(),
    // LLM that generated this definition; null for human-authored definitions
    model: text(),
    inference: jsonb().$type<InferenceMetadata>(),
    // System prompt the LLM ran with; null for human-authored definitions
    // (or AI definitions that predate prompt tracking)
    prompt: text(),
    // The original definition this one was refined from (accepted AI
    // suggestion); null for originals
    refinedFromId: integer().references((): AnyPgColumn => definitionsTable.id),
    // A separately votable proposal intended to supersede another stable
    // definition. This is deliberately distinct from revision derivation:
    // both definitions remain public candidates with their own histories.
    replacesDefinitionId: integer().references(
      (): AnyPgColumn => definitionsTable.id
    ),
    // A replacement may cite an existing example. Its text, files and author
    // belong to the original contribution for its entire lifetime.
    reusedExampleId: integer().references(
      (): AnyPgColumn => definitionExamplesTable.id,
      { onDelete: "set null" }
    ),
    // The Position step in which this stable candidate was first published.
    // The same trusted context remains on its immutable first revision; this
    // denormalized key lets the original-definition uniqueness rule exempt an
    // independent study proposal without pretending it replaces one candidate.
    creationSurveyStepId: integer().references(
      (): AnyPgColumn => surveyStepsTable.id
    ),
    // Which add flow created this definition; interactive definitions get the
    // refine panel and skip the automatic term-level AI definition
    createdVia: definitionSourceEnum().notNull().default("classic"),
    // Stable definitions keep their public id/URL while this pointer selects
    // the immutable revision currently shown, searched, ranked, and voted on.
    // It stays nullable at the database level because creating a definition and
    // its first revision is a two-insert transaction; committed application
    // rows must always have it set.
    currentRevisionId: integer().references(
      (): AnyPgColumn => definitionRevisionsTable.id
    ),
    // The next permanent example number to allocate within this stable
    // definition. As with a term's definition counter, allocation is an atomic
    // UPDATE that also serializes concurrent example contributions.
    nextExampleNumber: integer().notNull().default(1),
    score: integer().notNull().default(0),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    updatedAt: timestamp({ mode: "string" }).$onUpdateFn(() => sql`now()`)
  },
  (table) => [
    // Profile and administrative views filter all definitions by author,
    // including refined versions outside the partial uniqueness index below.
    index("definitions_author_idx").on(table.authorId),
    // One *original* definition per author per term; refined versions
    // (refinedFromId set) are exempt so an accepted suggestion can coexist
    // with the author's original
    uniqueIndex("definitions_author_term_original_unique")
      .on(table.authorId, table.termId)
      .where(
        sql`${table.refinedFromId} IS NULL
            AND ${table.replacesDefinitionId} IS NULL
            AND ${table.creationSurveyStepId} IS NULL`
      ),
    index("definitions_current_revision_idx").on(table.currentRevisionId),
    index("definitions_replaces_definition_idx").on(table.replacesDefinitionId),
    index("definitions_reused_example_idx").on(table.reusedExampleId),
    index("definitions_creation_survey_step_idx").on(
      table.creationSurveyStepId
    ),
    uniqueIndex("definitions_term_number_unique").on(
      table.termId,
      table.definitionNumber
    ),
    check(
      "definitions_definition_number_positive",
      sql`${table.definitionNumber} > 0`
    ),
    check(
      "definitions_next_example_number_positive",
      sql`${table.nextExampleNumber} > 0`
    ),
    check(
      "definitions_replacement_not_self",
      sql`${table.replacesDefinitionId} IS NULL OR ${table.replacesDefinitionId} <> ${table.id}`
    )
  ]
)

export const definitionsTableRelations = relations(
  definitionsTable,
  ({ one, many }) => ({
    term: one(termsTable, {
      fields: [definitionsTable.termId],
      references: [termsTable.id]
    }),
    author: one(usersTable, {
      fields: [definitionsTable.authorId],
      references: [usersTable.id]
    }),
    refinedFrom: one(definitionsTable, {
      fields: [definitionsTable.refinedFromId],
      references: [definitionsTable.id],
      relationName: "refinedVersions"
    }),
    refinedVersions: many(definitionsTable, {
      relationName: "refinedVersions"
    }),
    replaces: one(definitionsTable, {
      fields: [definitionsTable.replacesDefinitionId],
      references: [definitionsTable.id],
      relationName: "replacementProposals"
    }),
    replacements: many(definitionsTable, {
      relationName: "replacementProposals"
    }),
    coauthors: many(coauthorsTable),
    refinements: many(refinementsTable),
    revisions: many(definitionRevisionsTable, {
      relationName: "definitionRevisionHistory"
    }),
    currentRevision: one(definitionRevisionsTable, {
      fields: [definitionsTable.currentRevisionId],
      references: [definitionRevisionsTable.id],
      relationName: "currentDefinitionRevision"
    }),
    edits: many(editsTable),
    comments: many(commentsTable),
    votes: many(votesTable),
    examples: many(definitionExamplesTable),
    exampleSelections: many(definitionExampleSelectionsTable),
    tags: many(tagsToDefinitions)
  })
)

// --- DEFINITION COAUTHORS ---
// Additional authors beyond definitions.authorId (the primary author) —
// GitHub-style co-attribution. Used when a user accepts an AI suggestion:
// the model's AI user is added here so both appear as authors, and the
// provenance graph derives wasAttributedTo edges for each.
export const coauthorsTable = pgTable(
  "definitionCoauthors",
  {
    definitionId: integer()
      .references(() => definitionsTable.id)
      .notNull(),
    userId: integer()
      .references(() => usersTable.id)
      .notNull()
  },
  (table) => [primaryKey({ columns: [table.definitionId, table.userId] })]
)

export const coauthorsTableRelations = relations(coauthorsTable, ({ one }) => ({
  definition: one(definitionsTable, {
    fields: [coauthorsTable.definitionId],
    references: [definitionsTable.id]
  }),
  user: one(usersTable, {
    fields: [coauthorsTable.userId],
    references: [usersTable.id]
  })
}))

// --- DEFINITION REFINEMENTS ---
// One row per interactive refinement round (= one card in the UI). Kept out
// of chatsTable deliberately: reviseDefinition() replays that whole thread as
// LLM context for the term-level AI definition, so refine turns must not mix
// into it. Provenance is derived from these rows, so they carry the same
// generation stamp as AI chat rows plus decision timestamps.
export const refinementStatusEnum = pgEnum("refinement_status", [
  "pending", // requested, generation not finished
  "suggested", // suggestion ready, awaiting the author's decision
  "accepted", // author accepted; refined definition created/updated
  "kept", // author kept their original
  "superseded", // replaced by a later round (re-evaluation)
  "failed" // generation errored; errorMessage set
])

export type Refinement = typeof refinementsTable.$inferSelect
export const refinementsTable = pgTable(
  "definitionRefinements",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    definitionId: integer()
      .references(() => definitionsTable.id)
      .notNull(),
    // Exact immutable definition content shown to the model when this round
    // began. This prevents later author edits from changing the recorded input.
    sourceRevisionId: integer().notNull(),
    round: integer().notNull(),
    // The author feedback that prompted this round; null on round 1
    userComment: text(),
    suggestedDefinition: text(),
    suggestedExample: text(),
    // Generation provenance, same shape as chats: set once the LLM has run
    promptKey: text(),
    promptHash: text(),
    promptText: text(),
    model: text(),
    status: refinementStatusEnum().notNull().default("pending"),
    errorMessage: text(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    // When the suggestion (or failure) landed — the generation activity's end
    // time in the provenance timeline
    suggestedAt: timestamp({ mode: "string", withTimezone: true }),
    // When the author accepted/kept, or the round was superseded
    decidedAt: timestamp({ mode: "string", withTimezone: true })
  },
  (table) => [
    uniqueIndex("definition_refinements_definition_round_unique").on(
      table.definitionId,
      table.round
    ),
    index("definition_refinements_source_revision_idx").on(
      table.sourceRevisionId
    ),
    foreignKey({
      columns: [table.sourceRevisionId, table.definitionId],
      foreignColumns: [
        definitionRevisionsTable.id,
        definitionRevisionsTable.definitionId
      ],
      name: "definition_refinements_source_same_definition_fk"
    })
  ]
)

export const refinementsTableRelations = relations(
  refinementsTable,
  ({ one }) => ({
    definition: one(definitionsTable, {
      fields: [refinementsTable.definitionId],
      references: [definitionsTable.id]
    }),
    sourceRevision: one(definitionRevisionsTable, {
      fields: [refinementsTable.sourceRevisionId],
      references: [definitionRevisionsTable.id]
    })
  })
)

// --- IMMUTABLE DEFINITION REVISIONS ---
export const definitionRevisionSourceEnum = pgEnum(
  "definition_revision_source",
  [
    "initial",
    "author_edit",
    "ai_assisted",
    "ai_refinement",
    "ai_generation",
    "rollback",
    "legacy"
  ]
)

export type DefinitionRevision = typeof definitionRevisionsTable.$inferSelect
export const definitionRevisionsTable = pgTable(
  "definitionRevisions",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    definitionId: integer()
      .references(() => definitionsTable.id)
      .notNull(),
    version: integer().notNull(),
    previousRevisionId: integer(),
    definitionDiff: jsonb().notNull().$type<Diff[]>(),
    // Historical definitionEdits never stored the prior example, editor, or
    // change note. Those fields may be null only on rows explicitly marked as
    // incomplete legacy imports; every newly published revision supplies them.
    exampleDiff: jsonb().$type<Diff[]>(),
    editorId: integer().references(() => usersTable.id),
    changeNote: text(),
    legacyIncomplete: boolean().notNull().default(false),
    source: definitionRevisionSourceEnum().notNull(),
    model: text(),
    inference: jsonb().$type<InferenceMetadata>(),
    prompt: text(),
    // Exact non-chronological source when this content restores or derives
    // from another revision. previousRevisionId remains the linear history
    // predecessor; this link records semantic derivation across that history
    // or across stable definitions.
    derivedFromRevisionId: integer(),
    sourceRefinementId: integer().references(
      (): AnyPgColumn => refinementsTable.id
    ),
    // The define step this revision was written inside, when it was written
    // from a walkthrough; set on the initial revision only. See surveySteps.
    surveyStepId: integer().references((): AnyPgColumn => surveyStepsTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    // Metadata related to revision diffs
    charsAdded: integer().notNull().default(0),
    charsRemoved: integer().notNull().default(0),
    changeDelta: numeric({ precision: 4, scale: 3 }).notNull()
  },
  (table) => [
    uniqueIndex("definition_revisions_definition_version_unique").on(
      table.definitionId,
      table.version
    ),
    // Composite FKs use this pair to prove that a revision-scoped activity or
    // predecessor and its stable definition id name the same contribution.
    uniqueIndex("definition_revisions_id_definition_unique").on(
      table.id,
      table.definitionId
    ),
    uniqueIndex("definition_revisions_previous_unique")
      .on(table.previousRevisionId)
      .where(sql`${table.previousRevisionId} IS NOT NULL`),
    uniqueIndex("definition_revisions_source_refinement_unique")
      .on(table.sourceRefinementId)
      .where(sql`${table.sourceRefinementId} IS NOT NULL`),
    index("definition_revisions_editor_idx").on(table.editorId),
    index("definition_revisions_derived_from_idx").on(
      table.derivedFromRevisionId
    ),
    index("definition_revisions_survey_step_idx").on(table.surveyStepId),
    check("definition_revisions_version_positive", sql`${table.version} > 0`),
    check(
      "definition_revisions_predecessor_shape",
      sql`(${table.version} = 1 AND ${table.previousRevisionId} IS NULL)
          OR (${table.version} > 1 AND ${table.previousRevisionId} IS NOT NULL)`
    ),
    check(
      "definition_revisions_nonblank_definition",
      sql`jsonb_typeof(${table.definitionDiff}) = 'array'
          AND jsonb_array_length(${table.definitionDiff}) > 0`
    ),
    check(
      "definition_revisions_complete_or_legacy",
      sql`${table.legacyIncomplete}
          OR (${table.exampleDiff} IS NOT NULL
              AND ${table.editorId} IS NOT NULL
              AND ${table.changeNote} IS NOT NULL)`
    ),
    check(
      "definition_revisions_nonblank_optional_text",
      sql`(${table.exampleDiff} IS NULL
          OR (jsonb_typeof(${table.exampleDiff}) = 'array'
              AND jsonb_array_length(${table.exampleDiff}) > 0))
          AND (${table.changeNote} IS NULL OR btrim(${table.changeNote}) <> '')`
    ),
    foreignKey({
      columns: [table.previousRevisionId, table.definitionId],
      foreignColumns: [table.id, table.definitionId],
      name: "definition_revisions_previous_same_definition_fk"
    }),
    foreignKey({
      columns: [table.derivedFromRevisionId],
      foreignColumns: [table.id],
      name: "definition_revisions_derived_from_fk"
    })
  ]
)

// Retrieved references are evidence, not authored definitions or term mappings.
// A lookup may precede creation of a SAM term. Publication binds it once.
export const termReferenceLookupsTable = pgTable(
  "termReferenceLookups",
  {
    id: uuid().primaryKey().defaultRandom(),
    requestedById: integer()
      .notNull()
      .references(() => usersTable.id),
    termText: text().notNull(),
    termId: integer().references(() => termsTable.id, { onDelete: "set null" }),
    provider: text().notNull().default("chebi"),
    context: text(),
    endpoint: text(),
    responseUuid: text(),
    responseBody: text(),
    responseHash: text(),
    retrievedAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (table) => [
    index("term_reference_lookups_requester_idx").on(table.requestedById),
    index("term_reference_lookups_term_idx").on(table.termId),
    check(
      "term_reference_lookups_term_nonblank",
      sql`btrim(${table.termText}) <> ''`
    )
  ]
)

export const termReferenceEntriesTable = pgTable(
  "termReferenceEntries",
  {
    id: uuid().primaryKey().defaultRandom(),
    lookupId: uuid()
      .notNull()
      .references(() => termReferenceLookupsTable.id, { onDelete: "cascade" }),
    term: text().notNull(),
    definition: text().notNull(),
    source: text().notNull(),
    sourceIri: text().notNull(),
    sourceKey: text().notNull(),
    kind: text().notNull().default("definition"),
    usageStatus: text().notNull().default("open"),
    version: text().notNull(),
    license: text(),
    contentHash: text().notNull(),
    // Client-reported interaction times, never assertions of actual use.
    copiedAt: timestamp({ mode: "string", withTimezone: true }),
    addedToDraftAt: timestamp({ mode: "string", withTimezone: true })
  },
  (table) => [
    uniqueIndex("term_reference_entries_lookup_iri_unique").on(
      table.lookupId,
      table.sourceIri
    )
  ]
)

export const definitionRevisionReferencesTable = pgTable(
  "definitionRevisionReferences",
  {
    revisionId: integer()
      .notNull()
      .references(() => definitionRevisionsTable.id, { onDelete: "cascade" }),
    referenceId: uuid()
      .notNull()
      .references(() => termReferenceEntriesTable.id),
    // This is a contributor's declaration, not inferred quotation or AI grounding.
    basis: text().notNull().default("contributor_declared")
  },
  (table) => [
    primaryKey({ columns: [table.revisionId, table.referenceId] }),
    index("definition_revision_references_entry_idx").on(table.referenceId),
    check(
      "definition_revision_references_basis",
      sql`${table.basis} = 'contributor_declared'`
    )
  ]
)

export const definitionRevisionsTableRelations = relations(
  definitionRevisionsTable,
  ({ one, many }) => ({
    definitionRecord: one(definitionsTable, {
      fields: [definitionRevisionsTable.definitionId],
      references: [definitionsTable.id],
      relationName: "definitionRevisionHistory"
    }),
    currentForDefinition: one(definitionsTable, {
      fields: [definitionRevisionsTable.id],
      references: [definitionsTable.currentRevisionId],
      relationName: "currentDefinitionRevision"
    }),
    previousRevision: one(definitionRevisionsTable, {
      fields: [definitionRevisionsTable.previousRevisionId],
      references: [definitionRevisionsTable.id],
      relationName: "definitionRevisionChain"
    }),
    nextRevision: one(definitionRevisionsTable, {
      fields: [definitionRevisionsTable.id],
      references: [definitionRevisionsTable.previousRevisionId],
      relationName: "definitionRevisionChain"
    }),
    derivedFromRevision: one(definitionRevisionsTable, {
      fields: [definitionRevisionsTable.derivedFromRevisionId],
      references: [definitionRevisionsTable.id],
      relationName: "definitionRevisionDerivation"
    }),
    derivedRevisions: many(definitionRevisionsTable, {
      relationName: "definitionRevisionDerivation"
    }),
    editor: one(usersTable, {
      fields: [definitionRevisionsTable.editorId],
      references: [usersTable.id]
    }),
    sourceRefinement: one(refinementsTable, {
      fields: [definitionRevisionsTable.sourceRefinementId],
      references: [refinementsTable.id]
    }),
    comments: many(commentsTable),
    votes: many(votesTable)
  })
)

/*
 * Which of the three separable categories performed an act: a person, a
 * model acting as itself, or a scripted participant driven under an AI
 * identity account during a pilot run. A model-authored suggestion accepted
 * by a person stays human: the decision was the person's.
 */
export const actorKindEnum = pgEnum("actor_kind", [
  "human",
  "model",
  "simulated"
])

// --- DEFINITION EXAMPLES ---
// Examples are independent, immutable contributions under a stable definition.
// For application-created rows, sourceRevisionId records the exact definition
// text the contributor saw and createdAt records the publication time. A
// legacyBackfill row instead retains those non-null fields only as compatibility
// anchors: the legacy schema did not preserve its exact source, actor, or time.
// The composite FK proves that any source anchor belongs to this definition.
// Withdrawing an example changes only its lifecycle and never rewrites its text
// or provenance.
export type DefinitionExample = typeof definitionExamplesTable.$inferSelect
export const definitionExamplesTable = pgTable(
  "definitionExamples",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    definitionId: integer()
      .references(() => definitionsTable.id)
      .notNull(),
    exampleNumber: integer().notNull(),
    sourceRevisionId: integer().notNull(),
    text: text().notNull(),
    // Legacy rows always leave actor attribution null because the older schema
    // did not record who supplied the example independently of the definition.
    // Every application-created row supplies both author and kind.
    authorId: integer().references(() => usersTable.id),
    actorKind: actorKindEnum(),
    // Optional generation stamp. promptKey may be null for a raw prompt, while
    // hash/text/model are present together whenever a stamp exists.
    promptKey: text(),
    promptHash: text(),
    promptText: text(),
    model: text(),
    inference: jsonb().$type<InferenceMetadata>(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    withdrawnAt: timestamp({ mode: "string", withTimezone: true }),
    legacyBackfill: boolean().notNull().default(false)
  },
  (table) => [
    uniqueIndex("definition_examples_definition_number_unique").on(
      table.definitionId,
      table.exampleNumber
    ),
    // Composite references from selections and superseding records can prove
    // their example and definition name the same contribution.
    uniqueIndex("definition_examples_id_definition_unique").on(
      table.id,
      table.definitionId
    ),
    index("definition_examples_definition_active_idx").on(
      table.definitionId,
      table.withdrawnAt,
      table.exampleNumber
    ),
    index("definition_examples_source_revision_idx").on(table.sourceRevisionId),
    index("definition_examples_author_idx").on(table.authorId),
    check(
      "definition_examples_number_positive",
      sql`${table.exampleNumber} > 0`
    ),
    check(
      "definition_examples_text_content",
      sql`btrim(${table.text}) <> '' AND char_length(${table.text}) <= 5000`
    ),
    check(
      "definition_examples_attribution_complete_or_legacy",
      sql`(${table.legacyBackfill}
            AND ${table.authorId} IS NULL
            AND ${table.actorKind} IS NULL)
          OR (NOT ${table.legacyBackfill}
            AND ${table.authorId} IS NOT NULL
            AND ${table.actorKind} IS NOT NULL)`
    ),
    check(
      "definition_examples_generation_stamp",
      sql`(${table.promptHash} IS NULL
            AND ${table.promptText} IS NULL
            AND ${table.model} IS NULL
            AND ${table.promptKey} IS NULL)
          OR (${table.promptHash} IS NOT NULL
            AND ${table.promptText} IS NOT NULL
            AND ${table.model} IS NOT NULL
            AND btrim(${table.promptHash}) <> ''
            AND btrim(${table.promptText}) <> ''
            AND btrim(${table.model}) <> ''
            AND (${table.promptKey} IS NULL OR btrim(${table.promptKey}) <> ''))`
    ),
    check(
      "definition_examples_withdrawal_ordered",
      sql`${table.withdrawnAt} IS NULL OR ${table.withdrawnAt} >= ${table.createdAt}`
    ),
    foreignKey({
      columns: [table.sourceRevisionId, table.definitionId],
      foreignColumns: [
        definitionRevisionsTable.id,
        definitionRevisionsTable.definitionId
      ],
      name: "definition_examples_source_same_definition_fk"
    })
  ]
)

export const definitionExamplesTableRelations = relations(
  definitionExamplesTable,
  ({ one, many }) => ({
    definition: one(definitionsTable, {
      fields: [definitionExamplesTable.definitionId],
      references: [definitionsTable.id]
    }),
    sourceRevision: one(definitionRevisionsTable, {
      fields: [definitionExamplesTable.sourceRevisionId],
      references: [definitionRevisionsTable.id]
    }),
    author: one(usersTable, {
      fields: [definitionExamplesTable.authorId],
      references: [usersTable.id]
    }),
    selections: many(definitionExampleSelectionsTable)
  })
)

// One interval during which an example was featured for its definition. Ending
// a selection and inserting its successor in one transaction preserves every
// decision while the partial unique index guarantees one active selection. A
// legacyBackfill interval has an unknown selector and uses selectedAt only as a
// compatibility ordering anchor, not as an observed decision time.
export type DefinitionExampleSelection =
  typeof definitionExampleSelectionsTable.$inferSelect
export const definitionExampleSelectionsTable = pgTable(
  "definitionExampleSelections",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    definitionId: integer()
      .references(() => definitionsTable.id)
      .notNull(),
    exampleId: integer()
      .references(() => definitionExamplesTable.id)
      .notNull(),
    selectedById: integer().references(() => usersTable.id),
    selectedAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    endedAt: timestamp({ mode: "string", withTimezone: true }),
    endedById: integer().references(() => usersTable.id),
    legacyBackfill: boolean().notNull().default(false)
  },
  (table) => [
    uniqueIndex("definition_example_selections_one_active")
      .on(table.definitionId)
      .where(sql`${table.endedAt} IS NULL`),
    index("definition_example_selections_definition_history_idx").on(
      table.definitionId,
      table.selectedAt,
      table.id
    ),
    index("definition_example_selections_example_idx").on(table.exampleId),
    index("definition_example_selections_selected_by_idx").on(
      table.selectedById
    ),
    index("definition_example_selections_ended_by_idx").on(table.endedById),
    check(
      "definition_example_selections_actor_or_legacy",
      sql`(${table.legacyBackfill} AND ${table.selectedById} IS NULL)
          OR (NOT ${table.legacyBackfill} AND ${table.selectedById} IS NOT NULL)`
    ),
    check(
      "definition_example_selections_end_pair",
      sql`(${table.endedAt} IS NULL AND ${table.endedById} IS NULL)
          OR (${table.endedAt} IS NOT NULL AND ${table.endedById} IS NOT NULL)`
    ),
    check(
      "definition_example_selections_end_ordered",
      sql`${table.endedAt} IS NULL OR ${table.endedAt} >= ${table.selectedAt}`
    ),
    foreignKey({
      columns: [table.exampleId, table.definitionId],
      foreignColumns: [
        definitionExamplesTable.id,
        definitionExamplesTable.definitionId
      ],
      name: "definition_example_selections_same_definition_fk"
    })
  ]
)

export const definitionExampleSelectionsTableRelations = relations(
  definitionExampleSelectionsTable,
  ({ one }) => ({
    definition: one(definitionsTable, {
      fields: [definitionExampleSelectionsTable.definitionId],
      references: [definitionsTable.id]
    }),
    example: one(definitionExamplesTable, {
      fields: [definitionExampleSelectionsTable.exampleId],
      references: [definitionExamplesTable.id]
    }),
    selectedBy: one(usersTable, {
      fields: [definitionExampleSelectionsTable.selectedById],
      references: [usersTable.id],
      relationName: "definitionExampleSelectedBy"
    }),
    endedBy: one(usersTable, {
      fields: [definitionExampleSelectionsTable.endedById],
      references: [usersTable.id],
      relationName: "definitionExampleEndedBy"
    })
  })
)

// --- DISCUSSION SUGGESTIONS ---
// A Discussion suggestion is generated before the user decides whether to
// publish it. Persisting the exact source revision and model output prevents a
// client from altering text while retaining false AI attribution.
export const discussionSuggestionsTable = pgTable(
  "discussionSuggestions",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    definitionId: integer()
      .references(() => definitionsTable.id)
      .notNull(),
    revisionId: integer().notNull(),
    userId: integer()
      .references(() => usersTable.id)
      .notNull(),
    comment: text().notNull(),
    suggestedDefinition: text().notNull(),
    suggestedExample: text().notNull(),
    model: text().notNull(),
    prompt: text().notNull(),
    outputDefinitionId: integer().references(() => definitionsTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    acceptedAt: timestamp({ mode: "string", withTimezone: true })
  },
  (table) => [
    index("discussion_suggestions_source_idx").on(
      table.definitionId,
      table.createdAt
    ),
    index("discussion_suggestions_user_idx").on(table.userId, table.createdAt),
    uniqueIndex("discussion_suggestions_output_unique")
      .on(table.outputDefinitionId)
      .where(sql`${table.outputDefinitionId} IS NOT NULL`),
    foreignKey({
      columns: [table.revisionId, table.definitionId],
      foreignColumns: [
        definitionRevisionsTable.id,
        definitionRevisionsTable.definitionId
      ],
      name: "discussion_suggestions_revision_same_definition_fk"
    }),
    check(
      "discussion_suggestions_acceptance_pair",
      sql`(${table.acceptedAt} IS NULL AND ${table.outputDefinitionId} IS NULL)
          OR (${table.acceptedAt} IS NOT NULL AND ${table.outputDefinitionId} IS NOT NULL)`
    ),
    check(
      "discussion_suggestions_nonblank_content",
      sql`btrim(${table.comment}) <> ''
          AND btrim(${table.suggestedDefinition}) <> ''
          AND btrim(${table.suggestedExample}) <> ''
          AND btrim(${table.model}) <> ''
          AND btrim(${table.prompt}) <> ''`
    )
  ]
)

// --- CANONICAL AI CONTRIBUTION SUGGESTIONS ---
// A narrow, persisted pre-publication record shared by the explicit New term
// and Revise definition AI paths. The model output and complete generation
// stamp are stored before a person accepts or discards the suggestion.
export const aiContributionIntentEnum = pgEnum("ai_contribution_intent", [
  "new_term",
  "revise_definition"
])
export const aiContributionStatusEnum = pgEnum("ai_contribution_status", [
  "generated",
  "accepted",
  "discarded"
])

export type AiContributionSuggestion =
  typeof aiContributionSuggestionsTable.$inferSelect
export const aiContributionSuggestionsTable = pgTable(
  "aiContributionSuggestions",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    intent: aiContributionIntentEnum().notNull(),
    requestedById: integer()
      .references(() => usersTable.id)
      .notNull(),
    // The namespace the draft was requested for. Persisting it prevents a
    // community switch in another tab from publishing a new-term draft into
    // a different vocabulary.
    vocabularySlug: text()
      .references(() => vocabulariesTable.slug)
      .notNull(),
    termText: text().notNull(),
    // Present together only for a revision suggestion. The composite FK proves
    // the immutable source revision belongs to the target definition.
    definitionId: integer().references(() => definitionsTable.id),
    sourceRevisionId: integer(),
    feedback: text(),
    inputDefinition: text(),
    // Optional contributor-selected example context, separate from the
    // independently authored example eventually published with a definition.
    inputExample: text(),
    // Exact user message sent for this generation. Legacy rows remain null;
    // request text is never reconstructed from later contributor edits.
    userPrompt: text(),
    // Server-built copies of exactly the selected evidence sent to this model.
    // Null on legacy and ungrounded suggestions; never backfilled by similarity.
    referenceInputs:
      jsonb().$type<import("../lib/reference-types").ModelReferenceInput[]>(),
    referencePrompt: text(),
    sourceInputs:
      jsonb().$type<
        import("../lib/source-document-types").SourceInputSnapshot[]
      >(),
    suggestedDefinition: text().notNull(),
    promptKey: text().notNull(),
    promptHash: text().notNull(),
    promptText: text().notNull(),
    model: text().notNull(),
    inference: jsonb().$type<InferenceMetadata>(),
    status: aiContributionStatusEnum().notNull().default("generated"),
    outputDefinitionId: integer().references(() => definitionsTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    decidedAt: timestamp({ mode: "string", withTimezone: true })
  },
  (table) => [
    index("ai_contribution_suggestions_requester_created_idx").on(
      table.requestedById,
      table.createdAt
    ),
    index("ai_contribution_suggestions_target_created_idx").on(
      table.definitionId,
      table.createdAt
    ),
    index("ai_contribution_suggestions_source_revision_idx").on(
      table.sourceRevisionId
    ),
    uniqueIndex("ai_contribution_suggestions_output_unique")
      .on(table.outputDefinitionId)
      .where(sql`${table.outputDefinitionId} IS NOT NULL`),
    check(
      "ai_contribution_suggestions_intent_shape",
      sql`(${table.intent} = 'new_term'
            AND ${table.definitionId} IS NULL
            AND ${table.sourceRevisionId} IS NULL)
          OR (${table.intent} = 'revise_definition'
            AND ${table.definitionId} IS NOT NULL
            AND ${table.sourceRevisionId} IS NOT NULL
            AND ${table.feedback} IS NOT NULL
            AND btrim(${table.feedback}) <> '')`
    ),
    check(
      "ai_contribution_suggestions_decision_shape",
      sql`(${table.status} = 'generated'
            AND ${table.outputDefinitionId} IS NULL
            AND ${table.decidedAt} IS NULL)
          OR (${table.status} = 'accepted'
            AND ${table.outputDefinitionId} IS NOT NULL
            AND ${table.decidedAt} IS NOT NULL)
          OR (${table.status} = 'discarded'
            AND ${table.outputDefinitionId} IS NULL
            AND ${table.decidedAt} IS NOT NULL)`
    ),
    check(
      "ai_contribution_suggestions_nonblank",
      sql`btrim(${table.termText}) <> ''
          AND char_length(${table.termText}) <= 200
          AND btrim(${table.suggestedDefinition}) <> ''
          AND char_length(${table.suggestedDefinition}) <= 10000
          AND btrim(${table.promptKey}) <> ''
          AND btrim(${table.promptHash}) <> ''
          AND btrim(${table.promptText}) <> ''
          AND btrim(${table.model}) <> ''
          AND (${table.feedback} IS NULL
            OR (btrim(${table.feedback}) <> ''
              AND char_length(${table.feedback}) <= 4000))
          AND (${table.inputDefinition} IS NULL
            OR (btrim(${table.inputDefinition}) <> ''
              AND char_length(${table.inputDefinition}) <= 10000))`
    ),
    check(
      "ai_contribution_suggestions_example_input",
      sql`${table.inputExample} IS NULL
          OR (${table.intent} = 'new_term'
            AND btrim(${table.inputExample}) <> ''
            AND char_length(${table.inputExample}) <= 5000)`
    ),
    check(
      "ai_contribution_suggestions_user_prompt",
      sql`${table.userPrompt} IS NULL OR btrim(${table.userPrompt}) <> ''`
    ),
    check(
      "ai_contribution_suggestions_decision_ordered",
      sql`${table.decidedAt} IS NULL OR ${table.decidedAt} >= ${table.createdAt}`
    ),
    foreignKey({
      columns: [table.sourceRevisionId, table.definitionId],
      foreignColumns: [
        definitionRevisionsTable.id,
        definitionRevisionsTable.definitionId
      ],
      name: "ai_contribution_suggestions_source_same_definition_fk"
    })
  ]
)

export const aiContributionSuggestionsTableRelations = relations(
  aiContributionSuggestionsTable,
  ({ one }) => ({
    requester: one(usersTable, {
      fields: [aiContributionSuggestionsTable.requestedById],
      references: [usersTable.id]
    }),
    definition: one(definitionsTable, {
      fields: [aiContributionSuggestionsTable.definitionId],
      references: [definitionsTable.id],
      relationName: "aiContributionSuggestionTarget"
    }),
    sourceRevision: one(definitionRevisionsTable, {
      fields: [aiContributionSuggestionsTable.sourceRevisionId],
      references: [definitionRevisionsTable.id]
    }),
    outputDefinition: one(definitionsTable, {
      fields: [aiContributionSuggestionsTable.outputDefinitionId],
      references: [definitionsTable.id],
      relationName: "aiContributionSuggestionOutput"
    })
  })
)

// --- DEFINITION EDITS ---
// Legacy expand/rollback compatibility only. New edits append a complete row to
// definitionRevisions and advance definitions.currentRevisionId.
export const editsTable = pgTable("definitionEdits", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  definitionId: integer()
    .references(() => definitionsTable.id)
    .notNull(),
  newDefinition: text(),
  definition: text().notNull(), // what the definition used to be
  editedAt: timestamp().defaultNow().notNull()
})

export const editsTableRelations = relations(editsTable, ({ one }) => ({
  definition: one(definitionsTable, {
    fields: [editsTable.definitionId],
    references: [definitionsTable.id]
  })
}))

// --- VOTES ---
export const voteTypeEnum = pgEnum("vote_type", ["up", "down"])

export type Vote = typeof votesTable.$inferSelect
export const votesTable = pgTable(
  "votes",
  {
    revisionId: integer().notNull(),
    definitionId: integer()
      .references(() => definitionsTable.id)
      .notNull(),
    userId: integer()
      .references(() => usersTable.id)
      .notNull(),
    kind: voteTypeEnum().notNull(),
    // Votes cast before 2026-07-19 carry a placeholder equal to their
    // definition's createdAt (the real time was never recorded)
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    // Existing votes are attached to the revision current at migration time
    // because their historical timestamps may be placeholders.
    migratedLegacy: boolean().notNull().default(false),
    // The community the voter was working in when this current-state row
    // was last written, resolved inside the vote transaction. Null reads as
    // unscoped, never as unknown. A per-community tally groups by this
    // column; the per-act history is voteEvents.
    communityId: integer().references((): AnyPgColumn => communitiesTable.id)
  },
  (table) => [
    primaryKey({ columns: [table.revisionId, table.userId] }),
    index("votes_definition_revision_idx").on(
      table.definitionId,
      table.revisionId
    ),
    index("votes_user_idx").on(table.userId),
    index("votes_community_idx").on(table.communityId),
    foreignKey({
      columns: [table.revisionId, table.definitionId],
      foreignColumns: [
        definitionRevisionsTable.id,
        definitionRevisionsTable.definitionId
      ],
      name: "votes_revision_same_definition_fk"
    })
  ]
)

export const votesTableRelations = relations(votesTable, ({ one }) => ({
  author: one(usersTable, {
    fields: [votesTable.userId],
    references: [usersTable.id]
  }),
  term: one(definitionsTable, {
    fields: [votesTable.definitionId],
    references: [definitionsTable.id]
  }),
  revision: one(definitionRevisionsTable, {
    fields: [votesTable.revisionId],
    references: [definitionRevisionsTable.id]
  })
}))

// --- VOTE EVENTS ---
// Append-only record of every voting act: cast, change, withdrawal. Rows
// are not updated, and are deleted only with their definition by the
// administrative purge (lib/definition-purge.ts), the one hard delete.
// votes stays the current-state row the tallies read; these rows are what
// consensus formation is reconstructed from. The two records agree from
// migration 0040 forward for new acts, and for earlier votes through the
// one row per vote the 0043 backfill wrote: the single act each vote had
// always been published as, flagged backfilled, at the recorded time of the
// vote, which for a vote cast before 2026-07-19 is the creation time of its
// definition; migratedLegacy marks those rows. A change or withdrawal made
// before 0040 was never recorded and is not invented, so the record does
// not cross-check the tally beyond one event per current vote.
export type VoteEvent = typeof voteEventsTable.$inferSelect
export const voteEventsTable = pgTable(
  "voteEvents",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    definitionId: integer()
      .references(() => definitionsTable.id)
      .notNull(),
    revisionId: integer().notNull(),
    userId: integer()
      .references(() => usersTable.id)
      .notNull(),
    // The vote as it stood after this act. Null records a withdrawal.
    kind: voteTypeEnum(),
    actorKind: actorKindEnum().notNull(),
    // The community the voter was working in, resolved at write time inside
    // the vote transaction. Null reads as unscoped, never as unknown.
    communityId: integer().references((): AnyPgColumn => communitiesTable.id),
    // The step the act was taken inside, when it was taken from a
    // walkthrough: the define step of the term, where an upvote accepts a
    // candidate, or its review step. See surveySteps.
    surveyStepId: integer().references((): AnyPgColumn => surveyStepsTable.id),
    // True only on a row migration 0043 wrote for a vote cast before the
    // event record began. The act is the one the vote had always been
    // published as, at the recorded time of the vote, a placeholder for a
    // vote cast before 2026-07-19 (see votes.createdAt); its toggle history
    // was never recorded. No write path sets this.
    backfilled: boolean().notNull().default(false),
    // Copied from the votes row at the backfill: the binding of the vote to
    // its revision was inferred when the record was first migrated, because
    // the recorded time could not establish which version the voter read.
    // The graph states matsci:legacyAssociationInferred from it.
    migratedLegacy: boolean().notNull().default(false),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (table) => [
    index("vote_events_definition_revision_idx").on(
      table.definitionId,
      table.revisionId
    ),
    index("vote_events_user_idx").on(table.userId, table.createdAt),
    index("vote_events_survey_step_idx").on(table.surveyStepId),
    foreignKey({
      columns: [table.revisionId, table.definitionId],
      foreignColumns: [
        definitionRevisionsTable.id,
        definitionRevisionsTable.definitionId
      ],
      name: "vote_events_revision_same_definition_fk"
    })
  ]
)

export const voteEventsTableRelations = relations(
  voteEventsTable,
  ({ one }) => ({
    author: one(usersTable, {
      fields: [voteEventsTable.userId],
      references: [usersTable.id]
    })
  })
)

// --- COMMENTS ---
export type Comment = typeof commentsTable.$inferSelect
export const commentsTable = pgTable(
  "comments",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    definitionId: integer()
      .references(() => definitionsTable.id)
      .notNull(),
    revisionId: integer().notNull(),
    userId: integer()
      .references(() => usersTable.id)
      .notNull(),
    message: text().notNull(),
    // Which kind of agent wrote it: see actorKindEnum. Backfilled from the
    // author's AI flag when the column arrived in 0040; nothing earlier is
    // simulated, because no simulation had run.
    authorKind: actorKindEnum().notNull(),
    // Generation provenance for a model or simulated comment, the stamp
    // chats and refinement rounds already carry (lib/llm/stamp.ts). A human
    // comment carries none, and the CHECK below holds it to that.
    promptKey: text(),
    promptHash: text(),
    promptText: text(),
    model: text(),
    inference: jsonb().$type<InferenceMetadata>(),
    // The review step the comment was posted inside, when it was posted from
    // a walkthrough. See surveySteps.
    surveyStepId: integer().references((): AnyPgColumn => surveyStepsTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    // Backfilled comments use the revision visible at their recorded time. This
    // flag lets provenance disclose that the association was inferred.
    migratedLegacy: boolean().notNull().default(false)
  },
  (table) => [
    check(
      "comments_human_carries_no_stamp",
      sql`${table.authorKind} <> 'human'
          OR (${table.promptKey} IS NULL AND ${table.promptHash} IS NULL
              AND ${table.promptText} IS NULL AND ${table.model} IS NULL)`
    ),
    check(
      "comments_stamp_pair",
      sql`(${table.promptHash} IS NULL) = (${table.promptText} IS NULL)`
    ),
    index("comments_definition_created_idx").on(
      table.definitionId,
      table.createdAt,
      table.id
    ),
    index("comments_revision_idx").on(table.revisionId),
    index("comments_user_idx").on(table.userId),
    index("comments_survey_step_idx").on(table.surveyStepId),
    foreignKey({
      columns: [table.revisionId, table.definitionId],
      foreignColumns: [
        definitionRevisionsTable.id,
        definitionRevisionsTable.definitionId
      ],
      name: "comments_revision_same_definition_fk"
    })
  ]
)

export const commentsTableRelations = relations(commentsTable, ({ one }) => ({
  author: one(usersTable, {
    fields: [commentsTable.userId],
    references: [usersTable.id]
  }),
  term: one(definitionsTable, {
    fields: [commentsTable.definitionId],
    references: [definitionsTable.id]
  }),
  revision: one(definitionRevisionsTable, {
    fields: [commentsTable.revisionId],
    references: [definitionRevisionsTable.id]
  })
}))

// --- KNOWLEDGE ORGANIZATION ---
// Tags, facets, named sets, term relations and external mappings are all rows
// in one typed statement ledger. A row is one asserted (subject, predicate,
// object) with who/when/retracted; while active it is one RDF triple, and the
// row is the reifier that carries the assertion's provenance. Predicates are a
// closed set of SKOS and Dublin Core terms; lib/kos.ts is the registry that
// gives each its IRI, allowed subject/object kinds and inverse or symmetry.

export const statementPredicateEnum = pgEnum("statement_predicate", [
  "dcterms:subject", // term | definition -> concept
  "skos:broader", // term -> term | concept -> concept (same scheme)
  "skos:related", // term -> term | concept -> concept; symmetric, stored once
  "skos:member", // collection -> term
  "skos:exactMatch", // term | concept -> external IRI
  "skos:closeMatch",
  "skos:broadMatch",
  "skos:narrowMatch",
  "skos:relatedMatch"
])

/*
 * Scheme and collection policy. Each grouping states its own rules instead of
 * deriving five behaviours from one boolean, so a new scheme is a row rather
 * than a code change.
 */
export const attachesAtEnum = pgEnum("scheme_attaches_at", [
  "term",
  "definition"
])

export const assertableByEnum = pgEnum("assertable_by", [
  "curator",
  "contributor"
])

export const conceptOrderEnum = pgEnum("concept_order", ["seeded", "label"])

export const conceptStatusEnum = pgEnum("concept_status", [
  "approved",
  "retired",
  "proposed" // reserved for community proposals; unused in this work
])

export type ConceptScheme = typeof conceptSchemesTable.$inferSelect
export const conceptSchemesTable = pgTable(
  "conceptSchemes",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    // Public identifier: /tags/<slug>. Immutable once published.
    slug: text().notNull().unique(),
    title: text().notNull(), // dcterms:title
    description: text(), // dcterms:description
    // What a concept in this scheme classifies. A facet scheme attaches to the
    // term concept; an open scheme attaches to one definition of it.
    attachesAt: attachesAtEnum().notNull().default("definition"),
    // Who may assert a concept from this scheme. Checked in tRPC.
    assertableBy: assertableByEnum().notNull().default("contributor"),
    // Whether a concept here may be declared the same concept as a term.
    // A classifier is not the thing it classifies, so facet schemes say false.
    bridgeable: boolean().notNull().default(true),
    // How concepts are listed: the order a curator seeded, or alphabetical.
    conceptOrder: conceptOrderEnum().notNull().default("label"),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (t) => [
    // Not all digits, so /tags/<digits> stays the legacy numeric redirect.
    check(
      "concept_schemes_slug_shape",
      sql`${t.slug} ~ '^[a-z0-9][a-z0-9_-]*$' AND ${t.slug} !~ '^[0-9]+$'`
    ),
    check("concept_schemes_title_nonblank", sql`btrim(${t.title}) <> ''`)
  ]
)

export type Concept = typeof conceptsTable.$inferSelect
export const conceptsTable = pgTable(
  "concepts",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    schemeId: integer()
      .references(() => conceptSchemesTable.id)
      .notNull(),
    // Public identifier: /tags/<scheme>/<slug>. lib/slug.ts uniqueSlug of the
    // label at creation; unique per scheme; immutable. A merged concept keeps
    // its row, is retired, and points at its replacement so the IRI resolves.
    slug: text().notNull(),
    prefLabel: text().notNull(), // skos:prefLabel
    altLabels: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`), // skos:altLabel
    definition: text(), // skos:definition
    // skos:scopeNote: what gets filed under this concept, which is not the
    // same question as what the concept means. A concept bridged to a term
    // takes its meaning from that term's definitions and still says here how
    // it is meant to be used in classification.
    scopeNote: text(),
    status: conceptStatusEnum().notNull().default("approved"),
    replacedById: integer().references((): AnyPgColumn => conceptsTable.id),
    // tags.id at migration time so /tags/<id> keeps redirecting. No FK: the
    // tags table is dropped in 0030.
    legacyTagId: integer(),
    // null only for seeded (PSPP) and migrated rows
    createdById: integer().references(() => usersTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (t) => [
    unique("concepts_scheme_slug_unique").on(t.schemeId, t.slug),
    // Normalized label uniqueness per scheme among live concepts: "Steel" and
    // "steel " are one tag. Partial, so a merged (retired) duplicate can keep
    // its row and its /tags/<id> redirect.
    uniqueIndex("concepts_scheme_label_unique")
      .on(t.schemeId, sql`lower(btrim(${t.prefLabel}))`)
      .where(sql`${t.status} <> 'retired'`),
    uniqueIndex("concepts_legacy_tag_unique")
      .on(t.legacyTagId)
      .where(sql`${t.legacyTagId} IS NOT NULL`),
    check("concepts_slug_shape", sql`${t.slug} ~ '^[a-z0-9][a-z0-9_-]*$'`),
    check("concepts_label_nonblank", sql`btrim(${t.prefLabel}) <> ''`),
    check(
      "concepts_replaced_only_when_retired",
      sql`${t.replacedById} IS NULL OR ${t.status} = 'retired'`
    ),
    check(
      "concepts_not_self_replaced",
      sql`${t.replacedById} IS NULL OR ${t.replacedById} <> ${t.id}`
    )
  ]
)

export type Collection = typeof collectionsTable.$inferSelect
export const collectionsTable = pgTable(
  "collections",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    // Public identifier: /collections/<slug>. Immutable.
    slug: text().notNull().unique(),
    title: text().notNull(), // skos:prefLabel / dcterms:title
    description: text(),
    // Newly created worklists can inherit a community's visibility. Existing
    // public collections stay independent when linked to a private workspace.
    visibilityCommunityId: integer().references(
      (): AnyPgColumn => communitiesTable.id
    ),
    // Who may change membership. Creation is governed separately, by
    // COLLECTION_CREATION_OPEN, because creating a collection has no
    // collection to consult.
    assertableBy: assertableByEnum().notNull().default("curator"),
    // Retired, not deleted: the slug keeps resolving, because the identifier
    // policy assigns a collection slug once. Membership statements are
    // retracted when a collection retires, and stay as a record of what it
    // held.
    retiredAt: timestamp({ mode: "string", withTimezone: true }),
    createdById: integer()
      .references(() => usersTable.id)
      .notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (t) => [
    index("collections_visibility_community_idx").on(t.visibilityCommunityId),
    check("collections_slug_shape", sql`${t.slug} ~ '^[a-z0-9][a-z0-9_-]*$'`),
    check("collections_title_nonblank", sql`btrim(${t.title}) <> ''`)
  ]
)

export type Statement = typeof statementsTable.$inferSelect
export const statementsTable = pgTable(
  "statements",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    // Opaque public token for the reifier IRI (<subjectIri>#statement-<key>).
    // Never expose id.
    key: uuid().notNull().defaultRandom().unique(),
    predicate: statementPredicateEnum().notNull(),
    // subject: exactly one
    subjectTermId: integer().references(() => termsTable.id),
    subjectDefinitionId: integer().references(() => definitionsTable.id),
    subjectConceptId: integer().references(() => conceptsTable.id),
    subjectCollectionId: integer().references(() => collectionsTable.id),
    // object: exactly one
    objectTermId: integer().references(() => termsTable.id),
    objectConceptId: integer().references(() => conceptsTable.id),
    objectIri: text(),
    // provenance of the assertion
    assertedById: integer().references(() => usersTable.id), // null only when migratedLegacy
    migratedLegacy: boolean().notNull().default(false), // carried over from tagsToTerms/tags
    note: text(), // curator note, e.g. mapping justification
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    retractedAt: timestamp({ mode: "string", withTimezone: true }),
    retractedById: integer().references(() => usersTable.id)
  },
  (t) => [
    check(
      "statements_one_subject",
      sql`num_nonnulls(${t.subjectTermId}, ${t.subjectDefinitionId}, ${t.subjectConceptId}, ${t.subjectCollectionId}) = 1`
    ),
    check(
      "statements_one_object",
      sql`num_nonnulls(${t.objectTermId}, ${t.objectConceptId}, ${t.objectIri}) = 1`
    ),
    // Domain and range per predicate. Mirrored in lib/kos.ts; test-kos-db.ts
    // proves the two agree.
    check(
      "statements_predicate_shape",
      sql`CASE ${t.predicate}
      WHEN 'dcterms:subject' THEN (${t.subjectTermId} IS NOT NULL OR ${t.subjectDefinitionId} IS NOT NULL) AND ${t.objectConceptId} IS NOT NULL
      WHEN 'skos:member'     THEN ${t.subjectCollectionId} IS NOT NULL AND ${t.objectTermId} IS NOT NULL
      WHEN 'skos:broader'    THEN (${t.subjectTermId} IS NOT NULL AND ${t.objectTermId} IS NOT NULL) OR (${t.subjectConceptId} IS NOT NULL AND ${t.objectConceptId} IS NOT NULL)
      WHEN 'skos:related'    THEN (${t.subjectTermId} IS NOT NULL AND ${t.objectTermId} IS NOT NULL) OR (${t.subjectConceptId} IS NOT NULL AND ${t.objectConceptId} IS NOT NULL)
      WHEN 'skos:exactMatch' THEN ((${t.subjectTermId} IS NOT NULL OR ${t.subjectConceptId} IS NOT NULL) AND ${t.objectIri} IS NOT NULL) OR (${t.subjectConceptId} IS NOT NULL AND ${t.objectTermId} IS NOT NULL)
      ELSE (${t.subjectTermId} IS NOT NULL OR ${t.subjectConceptId} IS NOT NULL) AND ${t.objectIri} IS NOT NULL
    END`
    ),
    // Turtle interpolates IRIs raw: only absolute http(s) IRIs with no
    // whitespace, no C0/DEL control character, and none of the IRIREF
    // delimiters < > " { } | ^ ` \ get in. Verified 2026-08-18 on PG 17.11:
    // this template reaches SQL as '^https?://[^[:space:][:cntrl:]<>"{}|^`\\]+$'
    // and rejects backslash, chr(1), chr(127), ^, `, space; accepts EMMO,
    // PMDco, QUDT and non-ASCII IRIs. (An earlier draft's `\\^` was an
    // escaped caret in ARE syntax and let a backslash through.)
    check(
      "statements_object_iri_absolute",
      sql`${t.objectIri} IS NULL OR ${t.objectIri} ~ '^https?://[^[:space:][:cntrl:]<>"{}|^\`\\\\]+$'`
    ),
    check(
      "statements_no_self_relation",
      sql`(${t.subjectTermId} IS NULL OR ${t.objectTermId} IS NULL OR ${t.subjectTermId} <> ${t.objectTermId})
       AND (${t.subjectConceptId} IS NULL OR ${t.objectConceptId} IS NULL OR ${t.subjectConceptId} <> ${t.objectConceptId})`
    ),
    // Symmetric predicate stored once, smaller id first, so the active-unique
    // index also catches the mirror image.
    check(
      "statements_symmetric_canonical",
      sql`${t.predicate} <> 'skos:related' OR coalesce(${t.subjectTermId}, ${t.subjectConceptId}) < coalesce(${t.objectTermId}, ${t.objectConceptId})`
    ),
    check(
      "statements_asserter_or_legacy",
      sql`${t.assertedById} IS NOT NULL OR ${t.migratedLegacy}`
    ),
    check(
      "statements_retraction_pair",
      sql`(${t.retractedAt} IS NULL) = (${t.retractedById} IS NULL)`
    ),
    // One active row per triple. Active-only uniqueness must be a partial
    // index (WHERE retractedAt IS NULL) and partial indexes cannot use NULLS
    // NOT DISTINCT, hence coalesce().
    uniqueIndex("statements_active_unique")
      .on(
        t.predicate,
        sql`coalesce(${t.subjectTermId}, 0)`,
        sql`coalesce(${t.subjectDefinitionId}, 0)`,
        sql`coalesce(${t.subjectConceptId}, 0)`,
        sql`coalesce(${t.subjectCollectionId}, 0)`,
        sql`coalesce(${t.objectTermId}, 0)`,
        sql`coalesce(${t.objectConceptId}, 0)`,
        sql`coalesce(${t.objectIri}, '')`
      )
      .where(sql`${t.retractedAt} IS NULL`),
    // skos:exactMatch is symmetric and transitive, so two concepts naming one
    // term would name each other and belong merged. One link each way.
    uniqueIndex("statements_concept_link_unique")
      .on(t.subjectConceptId)
      .where(
        sql`${t.retractedAt} IS NULL AND ${t.predicate} = 'skos:exactMatch' AND ${t.objectTermId} IS NOT NULL`
      ),
    uniqueIndex("statements_term_link_unique")
      .on(t.objectTermId)
      .where(
        sql`${t.retractedAt} IS NULL AND ${t.predicate} = 'skos:exactMatch' AND ${t.objectTermId} IS NOT NULL`
      ),
    index("statements_subject_term_idx").on(t.subjectTermId),
    index("statements_subject_definition_idx").on(t.subjectDefinitionId),
    index("statements_subject_concept_idx").on(t.subjectConceptId),
    index("statements_subject_collection_idx").on(t.subjectCollectionId),
    index("statements_object_term_idx").on(t.objectTermId),
    index("statements_object_concept_idx").on(t.objectConceptId)
  ]
)

export const conceptSchemesTableRelations = relations(
  conceptSchemesTable,
  ({ many }) => ({
    concepts: many(conceptsTable)
  })
)

export const conceptsTableRelations = relations(conceptsTable, ({ one }) => ({
  scheme: one(conceptSchemesTable, {
    fields: [conceptsTable.schemeId],
    references: [conceptSchemesTable.id]
  }),
  replacedBy: one(conceptsTable, {
    fields: [conceptsTable.replacedById],
    references: [conceptsTable.id]
  })
}))

export const collectionsTableRelations = relations(
  collectionsTable,
  ({ one }) => ({
    createdBy: one(usersTable, {
      fields: [collectionsTable.createdById],
      references: [usersTable.id]
    })
  })
)

// --- COMMUNITIES ---
// A community is people and owns one vocabulary namespace. Collections remain
// separate worklists: they may contain local terms or references to terms in
// another vocabulary without changing the identity of either concept.
//
// Membership is deliberately not a statement. The ledger admits four subject
// kinds and none of them is a person, and lib/skos.ts publishes every
// non-retracted row it holds with no predicate filter. Lab affiliation is not
// a disclosure this project has made, so it stays in tables of its own.
//
// Nothing here is published as RDF and no slug here is a public identifier.

export const communityRoleEnum = pgEnum("community_role", [
  "member",
  // Runs the roster and the worklist of one community. Named by an
  // administrator, who alone creates, renames and retires the community.
  "steward"
])

export type Community = typeof communitiesTable.$inferSelect
export const communitiesTable = pgTable(
  "communities",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    // Route: /communities/<slug>. Minted once from the title, never
    // re-derived, so renaming a community does not move it.
    slug: text().notNull().unique(),
    // The community's SKOS concept scheme. Created with the same slug as the
    // community and kept explicit so the namespace remains referentially
    // complete even if other vocabulary kinds are added later.
    vocabularySlug: text()
      .references(() => vocabulariesTable.slug)
      .notNull()
      .unique(),
    title: text().notNull(),
    description: text(),
    // Retired, not deleted, as collections are. The roster and the worklist
    // stay active on retirement: retracting them would record that everyone
    // left, and nobody did.
    retiredAt: timestamp({ mode: "string", withTimezone: true }),
    visibility: text()
      .$type<"public" | "members">()
      .notNull()
      .default("public"),
    // The shareable join link, stored readable rather than hashed, because
    // its purpose is to be re-read and pasted into a lab channel. It is a
    // bearer credential that grants ordinary membership after explicit
    // acceptance. Only stewards and administrators may retrieve or manage it.
    // Null disables it. Replacing it or changing visibility revokes old copies.
    // Versioned tokens allow private membership only after steward opt-in.
    joinToken: text().unique(undefined, { nulls: "distinct" }),
    createdById: integer()
      .references(() => usersTable.id)
      .notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (t) => [
    check("communities_slug_shape", sql`${t.slug} ~ '^[a-z0-9][a-z0-9_-]*$'`),
    check("communities_title_nonblank", sql`btrim(${t.title}) <> ''`),
    check(
      "communities_visibility",
      sql`${t.visibility} IN ('public', 'members')`
    ),
    // A community slug is its vocabulary namespace. Keeping both columns
    // equal makes the public route stable and rules out the default scheme.
    check(
      "communities_vocabulary_matches_slug",
      sql`${t.vocabularySlug} = ${t.slug} AND ${t.vocabularySlug} <> 'matsci-sam'`
    )
  ]
)

export const vocabulariesTableRelations = relations(
  vocabulariesTable,
  ({ one, many }) => ({
    createdBy: one(usersTable, {
      fields: [vocabulariesTable.createdById],
      references: [usersTable.id]
    }),
    community: one(communitiesTable, {
      fields: [vocabulariesTable.slug],
      references: [communitiesTable.vocabularySlug]
    }),
    terms: many(termsTable)
  })
)

// Membership is an episode, not a delete. Leaving closes a row and rejoining
// opens a new one, so Phase 3 can answer "was this person a member of this
// community when they cast that vote" from the timestamps alone.
export type CommunityMember = typeof communityMembersTable.$inferSelect
export const communityMembersTable = pgTable(
  "communityMembers",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    communityId: integer()
      .references(() => communitiesTable.id)
      .notNull(),
    userId: integer()
      .references(() => usersTable.id)
      .notNull(),
    role: communityRoleEnum().notNull().default("member"),
    addedById: integer()
      .references(() => usersTable.id)
      .notNull(),
    addedAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    removedAt: timestamp({ mode: "string", withTimezone: true }),
    removedById: integer().references(() => usersTable.id)
  },
  (t) => [
    check(
      "community_members_removal_pair",
      sql`(${t.removedAt} IS NULL) = (${t.removedById} IS NULL)`
    ),
    check(
      "community_members_removed_after_added",
      sql`${t.removedAt} IS NULL OR ${t.removedAt} >= ${t.addedAt}`
    ),
    // One live membership per person per community. Both columns are NOT NULL,
    // so unlike statements_active_unique this needs no coalesce.
    uniqueIndex("community_members_active_unique")
      .on(t.communityId, t.userId)
      .where(sql`${t.removedAt} IS NULL`),
    index("community_members_user_idx").on(t.userId)
  ]
)

// A request is a durable episode. Approval points to the membership it created
// or reused; revoking that membership never rewrites the request's history.
export const communityAccessRequestsTable = pgTable(
  "communityAccessRequests",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    communityId: integer()
      .notNull()
      .references(() => communitiesTable.id),
    requesterId: integer()
      .notNull()
      .references(() => usersTable.id),
    status: text()
      .$type<"pending" | "approved" | "declined">()
      .notNull()
      .default("pending"),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    decidedAt: timestamp({ mode: "string", withTimezone: true }),
    decidedById: integer().references(() => usersTable.id),
    membershipId: integer().references(() => communityMembersTable.id)
  },
  (t) => [
    uniqueIndex("community_access_request_pending")
      .on(t.communityId, t.requesterId)
      .where(sql`${t.status} = 'pending'`),
    index("community_access_request_queue").on(
      t.communityId,
      t.status,
      t.createdAt
    ),
    index("community_access_request_requester").on(t.requesterId),
    index("community_access_request_decider").on(t.decidedById),
    index("community_access_request_membership").on(t.membershipId),
    check(
      "community_access_request_decision",
      sql`(${t.status} = 'pending' AND ${t.decidedAt} IS NULL AND ${t.decidedById} IS NULL AND ${t.membershipId} IS NULL) OR (${t.status} = 'declined' AND ${t.decidedAt} IS NOT NULL AND ${t.decidedById} IS NOT NULL AND ${t.membershipId} IS NULL) OR (${t.status} = 'approved' AND ${t.decidedAt} IS NOT NULL AND ${t.decidedById} IS NOT NULL AND ${t.membershipId} IS NOT NULL)`
    ),
    check(
      "community_access_request_time",
      sql`${t.decidedAt} IS NULL OR ${t.decidedAt} >= ${t.createdAt}`
    )
  ]
)

// What a community is working through. The worklist, and not a study: it
// carries no protocol, window, status or close date, so Phase 4 stays free to
// choose what a study is.
export type CommunityCollection = typeof communityCollectionsTable.$inferSelect
export const communityCollectionsTable = pgTable(
  "communityCollections",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    communityId: integer()
      .references(() => communitiesTable.id)
      .notNull(),
    collectionId: integer()
      .references(() => collectionsTable.id)
      .notNull(),
    addedById: integer()
      .references(() => usersTable.id)
      .notNull(),
    addedAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull(),
    removedAt: timestamp({ mode: "string", withTimezone: true }),
    removedById: integer().references(() => usersTable.id)
  },
  (t) => [
    check(
      "community_collections_removal_pair",
      sql`(${t.removedAt} IS NULL) = (${t.removedById} IS NULL)`
    ),
    check(
      "community_collections_removed_after_added",
      sql`${t.removedAt} IS NULL OR ${t.removedAt} >= ${t.addedAt}`
    ),
    uniqueIndex("community_collections_active_unique")
      .on(t.communityId, t.collectionId)
      .where(sql`${t.removedAt} IS NULL`),
    index("community_collections_collection_idx").on(t.collectionId)
  ]
)

// An invitation for one named person. Only the SHA-256 digest is stored, the
// same rule emailAuthTokens follows, so the raw token exists only in the link
// handed to the invitee and cannot be recovered afterwards. Losing it means
// reissuing, which mints a new token and kills the old one.
//
// The token is a bearer credential: whoever opens the link and is signed in
// joins, once. It is deliberately not bound to the address it was sent to,
// because an invitee whose institutional and Google addresses differ would
// otherwise be stranded with no way to fix it. What the address gives is the
// record of who was invited and whether they came.
//
// Redeeming is a button press rather than a GET, so a mail scanner or a link
// prefetcher cannot spend an invitation on the invitee's behalf.
export type CommunityInvitation = typeof communityInvitationsTable.$inferSelect
export const communityInvitationsTable = pgTable(
  "communityInvitations",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    communityId: integer()
      .references(() => communitiesTable.id)
      .notNull(),
    // Who it was meant for. Kept even after redemption, so a cohort can be
    // reconciled against the people who actually arrived.
    email: varchar({ length: 254 }).notNull(),
    // Set when the invitation is to a study rather than to the community at
    // large. Accepting still joins the community, because a participant who
    // cannot see the terms cannot take part.
    studyId: integer().references(() => studiesTable.id),
    tokenHash: varchar({ length: 64 }).notNull().unique(),
    invitedById: integer()
      .references(() => usersTable.id)
      .notNull(),
    // Set when the application sent the message itself. Null means the link
    // was copied and delivered by hand, which is how both published studies
    // actually ran.
    sentAt: timestamp({ mode: "string", withTimezone: true }),
    expiresAt: timestamp({ mode: "string", withTimezone: true }).notNull(),
    revokedAt: timestamp({ mode: "string", withTimezone: true }),
    revokedById: integer().references(() => usersTable.id),
    redeemedAt: timestamp({ mode: "string", withTimezone: true }),
    redeemedById: integer().references(() => usersTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (t) => [
    check(
      "community_invitations_revocation_pair",
      sql`(${t.revokedAt} IS NULL) = (${t.revokedById} IS NULL)`
    ),
    check(
      "community_invitations_redemption_pair",
      sql`(${t.redeemedAt} IS NULL) = (${t.redeemedById} IS NULL)`
    ),
    // An invitation ends once, one way. Revoked and redeemed together would
    // leave no answer to whether the person was admitted.
    check(
      "community_invitations_one_outcome",
      sql`${t.revokedAt} IS NULL OR ${t.redeemedAt} IS NULL`
    ),
    check(
      "community_invitations_expires_after_created",
      sql`${t.expiresAt} > ${t.createdAt}`
    ),
    index("community_invitations_community_idx").on(t.communityId)
  ]
)

// A study joins one community to one collection and says what its participants
// are being asked to do. That is the whole of it: no ordered phases, no
// per-participant progress, and no record of who completed what. Both
// published protocols ran most of that by email, and the smallest thing that
// makes a second study measurable is a stable place to read the instructions.
//
// The welcome text is what an invitee sees when they open their link and what
// a participant comes back to a week later, which is why a study has a page of
// its own rather than living on the invitation.
//
// Public as a page, and, since the 2026-08-22 identifier-policy amendment,
// as an activity in the provenance graph: the study IRI names the title,
// the window and the worklist collection, and nothing about its people.
// The cohort stays unpublished. No roster, no invitation, and no per-person
// participation reaches any graph.
export type Study = typeof studiesTable.$inferSelect
export const studiesTable = pgTable(
  "studies",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    // Route: /studies/<slug>. Minted once from the title and never re-derived.
    slug: text().notNull().unique(),
    communityId: integer()
      .references(() => communitiesTable.id)
      .notNull(),
    // The terms the cohort is working through. One collection, because a study
    // that needs two is two studies or a wider collection.
    collectionId: integer()
      .references(() => collectionsTable.id)
      .notNull(),
    title: text().notNull(),
    // What participants are asked to do, in their own words. Stored and
    // rendered as plain text, so nothing a curator types becomes markup.
    welcome: text(),
    // The interface participants see: the full forms the first studies used,
    // or the Simple view. Fixed per study so every participant sees the same.
    presentation: text().default("legacy").notNull(),
    // Both dates are optional and derive the study state. Walkthrough
    // participation requires an open study; a study invitation is acceptable
    // before opening and while open, but not after closing or retirement.
    opensAt: timestamp({ mode: "string", withTimezone: true }),
    closesAt: timestamp({ mode: "string", withTimezone: true }),
    retiredAt: timestamp({ mode: "string", withTimezone: true }),
    createdById: integer()
      .references(() => usersTable.id)
      .notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (t) => [
    check("studies_slug_shape", sql`${t.slug} ~ '^[a-z0-9][a-z0-9_-]*$'`),
    check("studies_title_nonblank", sql`btrim(${t.title}) <> ''`),
    check(
      "studies_presentation",
      sql`${t.presentation} IN ('legacy', 'simple')`
    ),
    check(
      "studies_window_ordered",
      sql`${t.opensAt} IS NULL OR ${t.closesAt} IS NULL OR ${t.closesAt} > ${t.opensAt}`
    ),
    index("studies_community_idx").on(t.communityId)
  ]
)

// Exclusion intervals retain the reason and attribution after restoration.
// They affect one study, without changing the underlying vocabulary record.
export const studyDefinitionExclusionsTable = pgTable(
  "study_definition_exclusions",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    studyId: integer()
      .notNull()
      .references(() => studiesTable.id),
    definitionId: integer()
      .notNull()
      .references(() => definitionsTable.id),
    reason: text().notNull(),
    excludedById: integer()
      .notNull()
      .references(() => usersTable.id),
    excludedAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    restoredById: integer().references(() => usersTable.id),
    restoredAt: timestamp({ mode: "string", withTimezone: true }),
    restorationReason: text()
  },
  (t) => [
    uniqueIndex("study_definition_exclusions_active_unique")
      .on(t.studyId, t.definitionId)
      .where(sql`${t.restoredAt} IS NULL`),
    index("study_definition_exclusions_study_idx").on(t.studyId),
    index("study_definition_exclusions_definition_idx").on(t.definitionId),
    check(
      "study_definition_exclusions_reason_valid",
      sql`length(btrim(${t.reason})) BETWEEN 1 AND 1000`
    ),
    check(
      "study_definition_exclusions_restoration_valid",
      sql`
      (${t.restoredAt} IS NULL AND ${t.restoredById} IS NULL AND ${t.restorationReason} IS NULL)
      OR (${t.restoredAt} IS NOT NULL AND ${t.restoredById} IS NOT NULL
        AND ${t.restorationReason} IS NOT NULL
        AND length(btrim(${t.restorationReason})) BETWEEN 1 AND 1000
        AND ${t.restoredAt} >= ${t.excludedAt})`
    )
  ]
)

// --- SURVEY WALKTHROUGH ---
// The survey is a walkthrough: an ordered set of steps that takes a
// participant through the term set of a study, define first, then comment
// and vote, with per-participant completion. Steps snapshot the collection
// when a steward generates them, so a term added to the collection later
// does not lengthen a walkthrough someone has started, and completions are
// the whole progress record. The rules are in lib/surveys.ts.
//
// An act taken inside a step is the ordinary application write with the
// step as its context: definitionRevisions, voteEvents and comments name it
// in surveyStepId. The study is reachable through the step and is not
// stored twice, and drizzle/invariants.sql proves the step fits the act.
//
// Nothing here reaches a graph. Who completed what is the participation of
// the cohort, and the cohort stays unpublished.

export const surveyStepKindEnum = pgEnum("survey_step_kind", [
  "instructions",
  "define",
  "review",
  "question"
])

export const surveyResponseKindEnum = pgEnum("survey_response_kind", [
  "text",
  "scale"
])

export const surveyPositionKindEnum = pgEnum("survey_position_kind", [
  "accepted",
  "proposed"
])

export const surveyStepCompletionOutcomeEnum = pgEnum(
  "survey_step_completion_outcome",
  ["completed", "skipped"]
)

export type SurveyStep = typeof surveyStepsTable.$inferSelect
export const surveyStepsTable = pgTable(
  "surveySteps",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    studyId: integer()
      .references(() => studiesTable.id)
      .notNull(),
    // One-based order within the study, contiguous from 1, which
    // drizzle/invariants.sql proves. Resumption is the lowest position the
    // participant has not completed, so there is no status column.
    position: integer().notNull(),
    kind: surveyStepKindEnum().notNull(),
    // The term a define or review step is about. Required for those two
    // kinds and absent for the other two, by CHECK.
    termId: integer().references(() => termsTable.id),
    // The instructions text, a nudge for a define or review step, or the
    // question text. Plain text, as the study welcome is. Required where the
    // step is nothing without it: instructions and question.
    prompt: text(),
    // Present exactly when the step is a question: how it is answered.
    responseKind: surveyResponseKindEnum(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (t) => [
    unique("survey_steps_study_position_unique").on(t.studyId, t.position),
    check("survey_steps_position_positive", sql`${t.position} > 0`),
    check(
      "survey_steps_term_by_kind",
      sql`(${t.kind} IN ('define', 'review')) = (${t.termId} IS NOT NULL)`
    ),
    check(
      "survey_steps_response_by_kind",
      sql`(${t.kind} = 'question') = (${t.responseKind} IS NOT NULL)`
    ),
    check(
      "survey_steps_prompt_by_kind",
      sql`${t.kind} NOT IN ('instructions', 'question')
          OR (${t.prompt} IS NOT NULL AND btrim(${t.prompt}) <> '')`
    ),
    index("survey_steps_term_idx").on(t.termId)
  ]
)

// One participant's completion of one step. The outcome distinguishes an
// ordinary completion from an explicit no-opinion skip; it is not inferred
// from the absence of a Position target because legacy completions and
// administrative purges may also have no surviving target. Whether an
// ordinary step may be pressed through remains a rule over the acts it asked
// for (lib/surveys.ts stepGate).
export type SurveyStepCompletion =
  typeof surveyStepCompletionsTable.$inferSelect
export const surveyStepCompletionsTable = pgTable(
  "surveyStepCompletions",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    stepId: integer()
      .references(() => surveyStepsTable.id)
      .notNull(),
    userId: integer()
      .references(() => usersTable.id)
      .notNull(),
    outcome: surveyStepCompletionOutcomeEnum().default("completed").notNull(),
    // drizzle/invariants.sql proves the person had a live membership episode
    // in the community of the study at this moment.
    completedAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (t) => [
    unique("survey_step_completions_step_user_unique").on(t.stepId, t.userId),
    index("survey_step_completions_user_idx").on(t.userId)
  ]
)

// The exact candidate selected in a Position step. This is deliberately a
// separate row from completion: completion is durable progress, while the
// exceptional administrative purge of a definition removes the contribution
// and this link to it without erasing that the participant completed the step.
// The composite foreign keys prove that the position belongs to both its
// completion and the exact revision of its stable definition.
export type SurveyStepPosition = typeof surveyStepPositionsTable.$inferSelect
export const surveyStepPositionsTable = pgTable(
  "surveyStepPositions",
  {
    stepId: integer()
      .references(() => surveyStepsTable.id)
      .notNull(),
    userId: integer()
      .references(() => usersTable.id)
      .notNull(),
    kind: surveyPositionKindEnum().notNull(),
    definitionId: integer().notNull(),
    revisionId: integer().notNull(),
    recordedAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (t) => [
    primaryKey({
      columns: [t.stepId, t.userId],
      name: "survey_step_positions_step_user_pk"
    }),
    foreignKey({
      columns: [t.stepId, t.userId],
      foreignColumns: [
        surveyStepCompletionsTable.stepId,
        surveyStepCompletionsTable.userId
      ],
      name: "survey_step_positions_completion_fk"
    }),
    foreignKey({
      columns: [t.revisionId, t.definitionId],
      foreignColumns: [
        definitionRevisionsTable.id,
        definitionRevisionsTable.definitionId
      ],
      name: "survey_step_positions_revision_definition_fk"
    }),
    index("survey_step_positions_user_idx").on(t.userId),
    index("survey_step_positions_definition_idx").on(t.definitionId)
  ]
)

// The answer to a question step: exactly one of the two value columns, by
// CHECK, with the scale bounded 1 to 5. Rows rather than jsonb, so the
// savepoint harness can probe each rule. A question is answered once, by
// the unique pair. authorKind marks a simulated answer from the pilot driver
// as the authorKind of a comment does, and its agreement with the account AI
// flag is proven at release, as for comments.
export type SurveyResponse = typeof surveyResponsesTable.$inferSelect
export const surveyResponsesTable = pgTable(
  "surveyResponses",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    stepId: integer()
      .references(() => surveyStepsTable.id)
      .notNull(),
    userId: integer()
      .references(() => usersTable.id)
      .notNull(),
    valueText: text(),
    valueScale: integer(),
    authorKind: actorKindEnum().notNull(),
    // Generation provenance for a simulated text answer, the stamp a
    // simulated comment records (lib/llm/stamp.ts), so the answer is
    // reproducible to its prompt and model from the row. A human answer has
    // none, and the CHECK below holds it to that. A scale answer is a drawn
    // number, not generated text, and has none either.
    promptKey: text(),
    promptHash: text(),
    promptText: text(),
    model: text(),
    inference: jsonb().$type<InferenceMetadata>(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (t) => [
    unique("survey_responses_step_user_unique").on(t.stepId, t.userId),
    check(
      "survey_responses_human_carries_no_stamp",
      sql`${t.authorKind} <> 'human'
          OR (${t.promptKey} IS NULL AND ${t.promptHash} IS NULL
              AND ${t.promptText} IS NULL AND ${t.model} IS NULL)`
    ),
    check(
      "survey_responses_stamp_pair",
      sql`(${t.promptHash} IS NULL) = (${t.promptText} IS NULL)`
    ),
    check(
      "survey_responses_one_value",
      sql`num_nonnulls(${t.valueText}, ${t.valueScale}) = 1`
    ),
    check(
      "survey_responses_scale_range",
      sql`${t.valueScale} IS NULL OR ${t.valueScale} BETWEEN 1 AND 5`
    ),
    check(
      "survey_responses_text_nonblank",
      sql`${t.valueText} IS NULL OR btrim(${t.valueText}) <> ''`
    )
  ]
)

// --- TAG PROPOSALS ---
// A proposed tag, stored before anyone acts on it. A person writes the
// proposal; the model reviews it and records a verdict with its reasons and
// the exact prompt that produced them; a curator decides. The three are
// separate columns rather than one status, because a curator may decide
// without a review and a review may sit undecided, and because the agreement
// between the model verdict and the curator decision is the measurement the
// delegation setting is turned on by.
//
// Same shape as discussionSuggestions: the model's output is persisted before
// the decision, so a browser cannot fabricate an attribution.

export const tagReviewVerdictEnum = pgEnum("tag_review_verdict", [
  "approve",
  "merge",
  "decline"
])

export const tagDecisionEnum = pgEnum("tag_decision", [
  "approved",
  "merged",
  "declined"
])

export type TagSuggestion = typeof tagSuggestionsTable.$inferSelect
export const tagSuggestionsTable = pgTable(
  "tagSuggestions",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    // The proposal, complete at insert.
    proposedById: integer()
      .references(() => usersTable.id)
      .notNull(),
    schemeId: integer()
      .references(() => conceptSchemesTable.id)
      .notNull(),
    label: text().notNull(),
    scopeNote: text(),
    // What the proposer wants filed under it. Mirrors the statements subject
    // columns, so an approved proposal becomes a dcterms:subject row without
    // reinterpretation.
    targetTermId: integer().references(() => termsTable.id),
    targetDefinitionId: integer().references(() => definitionsTable.id),
    // The model's review. All null until it runs; a failure records
    // reviewError and no verdict.
    reviewVerdict: tagReviewVerdictEnum(),
    reviewReasons: text(),
    reviewMergeConceptId: integer().references(() => conceptsTable.id),
    promptKey: text(),
    promptHash: text(),
    promptText: text(),
    model: text(),
    reviewedAt: timestamp({ mode: "string", withTimezone: true }),
    reviewError: text(),
    // The decision. decidedById is the curator, or the AI identity when the
    // approval was delegated.
    decision: tagDecisionEnum(),
    decisionNote: text(),
    decidedById: integer().references(() => usersTable.id),
    decidedAt: timestamp({ mode: "string", withTimezone: true }),
    outcomeConceptId: integer().references(() => conceptsTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .default(sql`now()`)
      .notNull()
  },
  (t) => [
    index("tag_suggestions_proposer_idx").on(t.proposedById, t.createdAt),
    // The curator queue.
    index("tag_suggestions_pending_idx")
      .on(t.createdAt)
      .where(sql`${t.decidedAt} IS NULL`),
    index("tag_suggestions_target_term_idx").on(t.targetTermId),
    index("tag_suggestions_target_definition_idx").on(t.targetDefinitionId),
    // A newly minted concept is the outcome of one proposal. A merge outcome
    // is shared, so the uniqueness is partial.
    uniqueIndex("tag_suggestions_outcome_unique")
      .on(t.outcomeConceptId)
      .where(sql`${t.decision} = 'approved'`),
    check(
      "tag_suggestions_one_target",
      sql`num_nonnulls(${t.targetTermId}, ${t.targetDefinitionId}) = 1`
    ),
    check(
      "tag_suggestions_nonblank_content",
      sql`btrim(${t.label}) <> ''
          AND (${t.scopeNote} IS NULL OR btrim(${t.scopeNote}) <> '')`
    ),
    check(
      "tag_suggestions_nonblank_optional_text",
      sql`(${t.reviewReasons} IS NULL OR btrim(${t.reviewReasons}) <> '')
          AND (${t.decisionNote} IS NULL OR btrim(${t.decisionNote}) <> '')
          AND (${t.reviewError} IS NULL OR btrim(${t.reviewError}) <> '')`
    ),
    // A verdict and the stamp that produced it arrive together, or not at all.
    check(
      "tag_suggestions_review_pair",
      sql`(${t.reviewedAt} IS NULL
           AND ${t.reviewVerdict} IS NULL
           AND ${t.model} IS NULL
           AND ${t.promptHash} IS NULL
           AND ${t.promptText} IS NULL)
          OR (${t.reviewedAt} IS NOT NULL
              AND ${t.model} IS NOT NULL AND btrim(${t.model}) <> ''
              AND ${t.promptHash} IS NOT NULL
              AND ${t.promptText} IS NOT NULL
              AND (${t.reviewVerdict} IS NOT NULL) <> (${t.reviewError} IS NOT NULL))`
    ),
    check(
      "tag_suggestions_merge_target",
      sql`${t.reviewMergeConceptId} IS NULL OR ${t.reviewVerdict} = 'merge'`
    ),
    check(
      "tag_suggestions_decision_pair",
      sql`num_nonnulls(${t.decision}, ${t.decidedById}, ${t.decidedAt}) IN (0, 3)`
    ),
    check(
      "tag_suggestions_outcome_pair",
      sql`(${t.decision} IS NULL AND ${t.outcomeConceptId} IS NULL)
          OR (${t.decision} = 'declined' AND ${t.outcomeConceptId} IS NULL)
          OR (${t.decision} IN ('approved', 'merged')
              AND ${t.outcomeConceptId} IS NOT NULL)`
    )
  ]
)

export const tagSuggestionsTableRelations = relations(
  tagSuggestionsTable,
  ({ one }) => ({
    proposer: one(usersTable, {
      fields: [tagSuggestionsTable.proposedById],
      references: [usersTable.id],
      relationName: "tagSuggestionProposer"
    }),
    scheme: one(conceptSchemesTable, {
      fields: [tagSuggestionsTable.schemeId],
      references: [conceptSchemesTable.id]
    }),
    targetTerm: one(termsTable, {
      fields: [tagSuggestionsTable.targetTermId],
      references: [termsTable.id]
    }),
    targetDefinition: one(definitionsTable, {
      fields: [tagSuggestionsTable.targetDefinitionId],
      references: [definitionsTable.id]
    }),
    reviewMergeConcept: one(conceptsTable, {
      fields: [tagSuggestionsTable.reviewMergeConceptId],
      references: [conceptsTable.id],
      relationName: "tagSuggestionMergeTarget"
    }),
    decidedBy: one(usersTable, {
      fields: [tagSuggestionsTable.decidedById],
      references: [usersTable.id],
      relationName: "tagSuggestionDecider"
    }),
    outcomeConcept: one(conceptsTable, {
      fields: [tagSuggestionsTable.outcomeConceptId],
      references: [conceptsTable.id],
      relationName: "tagSuggestionOutcome"
    })
  })
)

// --- TAGS ---
// legacy: dropped in 0030. Declared so drizzle-kit does not emit the drops
// early; app code reads and writes the knowledge-organization tables above.
// SKOS mapping relations a tag may assert toward an external ontology class
export const skosMatchEnum = pgEnum("skos_match", [
  "exactMatch",
  "closeMatch",
  "broadMatch",
  "narrowMatch",
  "relatedMatch"
])

export type Tag = typeof tagsTable.$inferSelect
export const tagsTable = pgTable("tags", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  name: text().notNull(),
  // Optional knowledge-organization layer, curated after the fact; plain
  // tags keep working untouched. `scheme` groups curated facet tags (e.g.
  // "facet"); a mapping asserts a SKOS match to a class in an external
  // ontology such as EMMO or PMDco, and flows into the SKOS export.
  scheme: text(),
  mappingIri: text(),
  mappingRelation: skosMatchEnum()
})

export const tagsTableRelations = relations(tagsTable, ({ many }) => ({
  definitions: many(tagsToDefinitions)
}))

export const tagsToDefinitions = pgTable(
  "tagsToTerms",
  {
    definitionId: integer()
      .references(() => definitionsTable.id)
      .notNull(),
    tagId: integer()
      .references(() => tagsTable.id)
      .notNull()
  },
  (table) => [primaryKey({ columns: [table.tagId, table.definitionId] })]
)

export const tagsToTermsRelations = relations(tagsToDefinitions, ({ one }) => ({
  definition: one(definitionsTable, {
    fields: [tagsToDefinitions.definitionId],
    references: [definitionsTable.id]
  }),
  tag: one(tagsTable, {
    fields: [tagsToDefinitions.tagId],
    references: [tagsTable.id]
  })
}))

export const chatTypeEnum = pgEnum("chat_type", ["system", "user"])

export const chatsTable = pgTable("chats", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  termId: integer()
    .references(() => termsTable.id)
    .notNull(),
  role: chatTypeEnum().notNull(),
  // Author of "user" rows; null on "system" rows and on user rows that
  // predate tracking (except where backfilled from a mirrored comment)
  userId: integer().references(() => usersTable.id),
  message: text().notNull(),
  // Generation provenance, set only on AI ("system") rows: which prompt and
  // model produced this output. promptKey is null when SYSTEM_PROMPT raw text
  // was used; promptHash/promptText always identify the exact prompt sent.
  promptKey: text(),
  promptHash: text(),
  promptText: text(),
  model: text(),
  inference: jsonb().$type<InferenceMetadata>(),
  createdAt: timestamp({ mode: "string", withTimezone: true })
    .default(sql`now()`)
    .notNull()
})

export const chatsTableRelations = relations(chatsTable, ({ one }) => ({
  term: one(termsTable, {
    fields: [chatsTable.termId],
    references: [termsTable.id]
  }),
  author: one(usersTable, {
    fields: [chatsTable.userId],
    references: [usersTable.id]
  })
}))

// Small contribution files stay in the same backup/restore boundary as their
// immutable revision evidence. Ordinary queries explicitly omit the bytes.
const contributionFileBytes = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea"
  }
})
// Private account drafts are deliberately separate from published concepts.
// Published rows retain only a retry receipt; no draft reaches public graphs.
export const termDraftsTable = pgTable(
  "termDrafts",
  {
    id: uuid().primaryKey(),
    ownerId: integer()
      .notNull()
      .references(() => usersTable.id),
    version: integer().notNull().default(1),
    payload:
      jsonb().$type<import("../lib/term-draft-types").TermDraftPayload>(),
    lastMutationId: uuid(),
    lastMutationHash: text(),
    creationHash: text().notNull(),
    // Receipt identity survives an administrator's later contribution purge.
    publishedDefinitionId: integer(),
    publishedVersion: integer(),
    publication: jsonb().$type<{
      term: Term
      definition: Definition
      walkthrough: null
    }>(),
    publishedAt: timestamp({ mode: "string", withTimezone: true }),
    deletedAt: timestamp({ mode: "string", withTimezone: true }),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    index("term_drafts_owner_updated_idx").on(t.ownerId, t.updatedAt),
    check("term_drafts_positive_version", sql`${t.version} > 0`),
    check(
      "term_drafts_lifecycle",
      sql`(${t.payload} IS NOT NULL AND ${t.publishedDefinitionId} IS NULL AND ${t.publishedAt} IS NULL AND ${t.publishedVersion} IS NULL AND ${t.publication} IS NULL AND ${t.deletedAt} IS NULL) OR (${t.payload} IS NULL AND ${t.publishedDefinitionId} IS NOT NULL AND ${t.publishedAt} IS NOT NULL AND ${t.publishedVersion} IS NOT NULL AND ${t.publication} IS NOT NULL AND ${t.deletedAt} IS NULL) OR (${t.payload} IS NULL AND ${t.publishedDefinitionId} IS NULL AND ${t.publishedAt} IS NULL AND ${t.publishedVersion} IS NULL AND ${t.publication} IS NULL AND ${t.deletedAt} IS NOT NULL)`
    ),
    check(
      "term_drafts_payload_size",
      sql`${t.payload} IS NULL OR (jsonb_typeof(${t.payload}) = 'object' AND octet_length(${t.payload}::text) <= 1048576)`
    )
  ]
)

// Immutable account-owned bytes, shared by separate draft/revision bindings.
export const contributionSourceAssetsTable = pgTable(
  "contributionSourceAssets",
  {
    id: uuid().primaryKey().defaultRandom(),
    ownerId: integer()
      .notNull()
      .references(() => usersTable.id),
    mediaType: text().notNull(),
    byteSize: integer().notNull(),
    contentHash: text().notNull(),
    bytes: contributionFileBytes().notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    index("contribution_source_assets_owner_idx").on(t.ownerId),
    check(
      "contribution_source_assets_size",
      sql`${t.byteSize} > 0 AND ${t.byteSize} <= 5242880 AND octet_length(${t.bytes}) = ${t.byteSize}`
    ),
    check(
      "contribution_source_assets_hash",
      sql`${t.contentHash} ~ '^[a-f0-9]{64}$'`
    ),
    check(
      "contribution_source_assets_media_type",
      sql`${t.mediaType} IN ('application/pdf', 'image/png', 'image/jpeg', 'text/plain', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')`
    )
  ]
)

export const contributionFilesTable = pgTable(
  "contributionFiles",
  {
    id: uuid().primaryKey().defaultRandom(),
    uploadedById: integer()
      .notNull()
      .references(() => usersTable.id),
    // Nullable solely for legacy insertion compatibility; promoted lazily.
    assetId: uuid().references(() => contributionSourceAssetsTable.id),
    termText: text().notNull(),
    vocabularySlug: text()
      .notNull()
      .references(() => vocabulariesTable.slug),
    filename: text().notNull(),
    mediaType: text().notNull(),
    byteSize: integer().notNull(),
    contentHash: text().notNull(),
    bytes: contributionFileBytes(),
    role: text().$type<"example" | "source">().notNull(),
    title: text().notNull(),
    caption: text().notNull(),
    citation: text(),
    page: text(),
    origin: text().$type<"upload" | "paste">().notNull().default("upload"),
    contributorCited: boolean().notNull().default(true),
    sourceExtractionId: uuid(),
    publishedExtractionId: uuid(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    publishedRevisionId: integer().references(
      () => definitionRevisionsTable.id
    ),
    exampleId: integer().references(() => definitionExamplesTable.id),
    publishedAt: timestamp({ mode: "string", withTimezone: true })
  },
  (t) => [
    index("contribution_files_owner_pending_idx")
      .on(t.uploadedById, t.createdAt)
      .where(sql`${t.publishedRevisionId} IS NULL`),
    index("contribution_files_revision_idx").on(t.publishedRevisionId),
    index("contribution_files_asset_idx").on(t.assetId),
    index("contribution_files_example_idx").on(t.exampleId),
    check(
      "contribution_files_size",
      sql`${t.byteSize} > 0 AND ${t.byteSize} <= 5242880 AND ((${t.assetId} IS NULL AND ${t.bytes} IS NOT NULL AND octet_length(${t.bytes}) = ${t.byteSize}) OR (${t.assetId} IS NOT NULL AND ${t.bytes} IS NULL))`
    ),
    check(
      "contribution_files_media_type",
      sql`${t.mediaType} IN ('application/pdf', 'image/png', 'image/jpeg', 'text/plain', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')`
    ),
    check("contribution_files_role", sql`${t.role} IN ('example', 'source')`),
    check("contribution_files_hash", sql`${t.contentHash} ~ '^[a-f0-9]{64}$'`),
    check(
      "contribution_files_metadata",
      sql`btrim(${t.title}) <> '' AND char_length(${t.title}) <= 200 AND btrim(${t.caption}) <> '' AND char_length(${t.caption}) <= 2000 AND char_length(${t.filename}) BETWEEN 1 AND 180 AND char_length(${t.termText}) BETWEEN 1 AND 200 AND (${t.citation} IS NULL OR char_length(${t.citation}) <= 1000) AND (${t.page} IS NULL OR char_length(${t.page}) <= 100)`
    ),
    check(
      "contribution_files_publication",
      sql`(${t.publishedRevisionId} IS NULL AND ${t.publishedAt} IS NULL AND ${t.exampleId} IS NULL) OR (${t.publishedRevisionId} IS NOT NULL AND ${t.publishedAt} IS NOT NULL AND ${t.publishedAt} >= ${t.createdAt} AND ((${t.role} = 'source' AND ${t.exampleId} IS NULL) OR (${t.role} = 'example' AND ${t.exampleId} IS NOT NULL)))`
    )
  ]
)

export const sourceExtractionsTable = pgTable(
  "sourceExtractions",
  {
    id: uuid().primaryKey().defaultRandom(),
    fileId: uuid().references(() => contributionFilesTable.id, {
      onDelete: "set null"
    }),
    assetId: uuid().references(() => contributionSourceAssetsTable.id, {
      onDelete: "cascade"
    }),
    status: text()
      .$type<"queued" | "processing" | "ready" | "failed">()
      .notNull()
      .default("queued"),
    forceOcr: boolean().notNull().default(false),
    parentExtractionId: uuid().references(
      (): AnyPgColumn => sourceExtractionsTable.id,
      { onDelete: "cascade" }
    ),
    correctedById: integer().references(() => usersTable.id),
    text: text(),
    textHash: text(),
    pages: jsonb().$type<import("../lib/source-document-types").SourcePage[]>(),
    hasOcr: boolean().notNull().default(false),
    method: text(),
    parserVersion: text(),
    error: text(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp({ mode: "string", withTimezone: true }),
    completedAt: timestamp({ mode: "string", withTimezone: true })
  },
  (t) => [
    index("source_extractions_file_idx").on(t.fileId, t.createdAt),
    index("source_extractions_asset_idx").on(t.assetId, t.createdAt),
    check(
      "source_extractions_input",
      sql`${t.fileId} IS NOT NULL OR ${t.assetId} IS NOT NULL`
    ),
    index("source_extractions_queue_idx").on(t.status, t.createdAt),
    check(
      "source_extractions_status",
      sql`${t.status} IN ('queued','processing','ready','failed')`
    ),
    check(
      "source_extractions_size",
      sql`${t.text} IS NULL OR char_length(${t.text}) <= 200000`
    ),
    check(
      "source_extractions_result",
      sql`${t.status} <> 'ready' OR (${t.text} IS NOT NULL AND btrim(${t.text}) <> '' AND ${t.textHash} ~ '^[a-f0-9]{64}$' AND ${t.pages} IS NOT NULL AND ${t.completedAt} IS NOT NULL)`
    )
  ]
)

export const sourceChecksTable = pgTable(
  "sourceChecks",
  {
    id: uuid().primaryKey().defaultRandom(),
    extractionId: uuid()
      .notNull()
      .references(() => sourceExtractionsTable.id, { onDelete: "cascade" }),
    requestedById: integer()
      .notNull()
      .references(() => usersTable.id),
    term: text().notNull(),
    aliases: jsonb().$type<string[]>().notNull(),
    matches: jsonb()
      .$type<import("../lib/source-document-types").SourceMatch[]>()
      .notNull(),
    passages: jsonb()
      .$type<import("../lib/source-document-types").SourcePassage[]>()
      .notNull(),
    matcherVersion: text().notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [index("source_checks_extraction_idx").on(t.extractionId)]
)

// A short reservation bridges source validation and the persisted suggestion.
// It prevents cleanup from deleting input while a provider call is in flight.
export const sourceLeasesTable = pgTable(
  "sourceLeases",
  {
    requestId: uuid().notNull(),
    fileId: uuid()
      .notNull()
      .references(() => contributionFilesTable.id, { onDelete: "cascade" }),
    expiresAt: timestamp({ mode: "string", withTimezone: true }).notNull()
  },
  (t) => [
    primaryKey({ columns: [t.requestId, t.fileId] }),
    index("source_leases_file_idx").on(t.fileId)
  ]
)

export const termDraftFilesTable = pgTable(
  "termDraftFiles",
  {
    draftId: uuid()
      .notNull()
      .references(() => termDraftsTable.id, { onDelete: "cascade" }),
    fileId: uuid()
      .notNull()
      .references(() => contributionFilesTable.id, { onDelete: "cascade" })
  },
  (t) => [
    primaryKey({ columns: [t.draftId, t.fileId] }),
    index("term_draft_files_file_idx").on(t.fileId)
  ]
)

// --- COMMUNITY METADATA FIELDS ---
// A community's own record fields, such as the columns of a lab run sheet.
// Each one is published at /communities/<slug>/metadata#<key> and can be the
// object of describesMetadataField or usedAsValueFor. A field is retired, not
// deleted, because published assertions may still name it.
export const communityMetadataFieldDatatypes = [
  "decimal",
  "integer",
  "string",
  "dateTime",
  "boolean"
] as const
export type CommunityMetadataFieldDatatype =
  (typeof communityMetadataFieldDatatypes)[number]
export const communityMetadataFieldsTable = pgTable(
  "communityMetadataFields",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    communityId: integer()
      .references(() => communitiesTable.id)
      .notNull(),
    // The name the community's records use, kept verbatim as the IRI fragment.
    key: text().notNull(),
    label: text().notNull(),
    description: text(),
    datatype: text().$type<CommunityMetadataFieldDatatype>().notNull(),
    // A UCUM code, such as Cel for degrees Celsius.
    unit: text(),
    createdById: integer()
      .references(() => usersTable.id)
      .notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .defaultNow()
      .notNull(),
    retiredAt: timestamp({ mode: "string", withTimezone: true }),
    retiredById: integer().references(() => usersTable.id)
  },
  (t) => [
    unique("community_metadata_field_key").on(t.communityId, t.key),
    check(
      "community_metadata_field_key_shape",
      sql`${t.key} ~ '^[A-Za-z_][A-Za-z0-9_.-]{0,127}$'`
    ),
    check(
      "community_metadata_field_label",
      sql`btrim(${t.label}) <> '' AND char_length(${t.label}) <= 200`
    ),
    check(
      "community_metadata_field_description",
      sql`${t.description} IS NULL OR char_length(${t.description}) <= 2000`
    ),
    check(
      "community_metadata_field_datatype",
      sql`${t.datatype} IN ('decimal', 'integer', 'string', 'dateTime', 'boolean')`
    ),
    check(
      "community_metadata_field_unit",
      sql`${t.unit} IS NULL OR ${t.unit} ~ '^[!-~]{1,64}$'`
    ),
    check(
      "community_metadata_field_retirement_pair",
      sql`(${t.retiredAt} IS NULL) = (${t.retiredById} IS NULL)`
    )
  ]
)
export type CommunityMetadataField =
  typeof communityMetadataFieldsTable.$inferSelect

// --- DICTIONARY METADATA ASSERTIONS ---
// These describe a dictionary entry or one exact definition revision. They
// never capture a dataset's field values. Source attestations and contributors
// remain separate even when their visible values agree.
export const termMetadataAssertionsTable = pgTable(
  "termMetadataAssertions",
  {
    id: uuid().primaryKey().defaultRandom(),
    termId: integer()
      .references(() => termsTable.id)
      .notNull(),
    definitionRevisionId: integer().references(
      () => definitionRevisionsTable.id
    ),
    fieldKey: text()
      .$type<
        | "alternateLabel"
        | "usageNote"
        | "usedAsValueFor"
        | "describesMetadataField"
        | "relatedConcept"
      >()
      .notNull(),
    valueType: text().$type<"text" | "iri">().notNull(),
    value: text().notNull(),
    language: text(),
    sourceIri: text(),
    sourceLabel: text(),
    sourceVersion: text(),
    assertedById: integer()
      .references(() => usersTable.id)
      .notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .defaultNow()
      .notNull(),
    status: text()
      .$type<"proposed" | "accepted" | "rejected">()
      .notNull()
      .default("proposed"),
    reviewedById: integer().references(() => usersTable.id),
    reviewedAt: timestamp({ mode: "string", withTimezone: true }),
    retractedById: integer().references(() => usersTable.id),
    retractedAt: timestamp({ mode: "string", withTimezone: true })
  },
  (t) => [
    check(
      "term_metadata_field_shape",
      sql`(${t.fieldKey} IN ('alternateLabel', 'usageNote') AND ${t.valueType} = 'text') OR (${t.fieldKey} IN ('usedAsValueFor', 'describesMetadataField', 'relatedConcept') AND ${t.valueType} = 'iri')`
    ),
    check(
      "term_metadata_value_nonblank",
      sql`btrim(${t.value}) <> '' AND char_length(${t.value}) <= 4000`
    ),
    check(
      "term_metadata_value_iri",
      sql`${t.valueType} <> 'iri' OR (${t.value} ~ '^https?://[^[:space:][:cntrl:]<>"{}|^\`\\\\]+$' AND char_length(${t.value}) <= 2048)`
    ),
    check(
      "term_metadata_language",
      sql`${t.language} IS NULL OR (${t.valueType} = 'text' AND ${t.language} ~ '^[a-z]{2,8}(-[a-z0-9]{1,8})*$' AND char_length(${t.language}) <= 64)`
    ),
    check(
      "term_metadata_source_iri",
      sql`${t.sourceIri} IS NULL OR (${t.sourceIri} ~ '^https?://[^[:space:][:cntrl:]<>"{}|^\`\\\\]+$' AND char_length(${t.sourceIri}) <= 2048)`
    ),
    check(
      "term_metadata_source_text",
      sql`(${t.sourceLabel} IS NULL OR (btrim(${t.sourceLabel}) <> '' AND char_length(${t.sourceLabel}) <= 200)) AND (${t.sourceVersion} IS NULL OR (btrim(${t.sourceVersion}) <> '' AND char_length(${t.sourceVersion}) <= 200 AND (${t.sourceLabel} IS NOT NULL OR ${t.sourceIri} IS NOT NULL)))`
    ),
    check(
      "term_metadata_review",
      sql`(${t.status} = 'proposed' AND ${t.reviewedById} IS NULL AND ${t.reviewedAt} IS NULL) OR (${t.status} IN ('accepted', 'rejected') AND ${t.reviewedById} IS NOT NULL AND ${t.reviewedAt} IS NOT NULL AND ${t.reviewedAt} >= ${t.createdAt})`
    ),
    check(
      "term_metadata_retraction",
      sql`(${t.retractedById} IS NULL AND ${t.retractedAt} IS NULL) OR (${t.retractedById} IS NOT NULL AND ${t.retractedAt} IS NOT NULL AND ${t.retractedAt} >= ${t.createdAt})`
    ),
    uniqueIndex("term_metadata_active_author_claim_unique")
      .on(
        t.termId,
        sql`coalesce(${t.definitionRevisionId}, 0)`,
        t.fieldKey,
        t.valueType,
        sql`md5(${t.value})`,
        sql`coalesce(${t.language}, '')`,
        t.assertedById,
        sql`md5(coalesce(${t.sourceIri}, ''))`,
        sql`md5(coalesce(${t.sourceLabel}, ''))`,
        sql`md5(coalesce(${t.sourceVersion}, ''))`
      )
      .where(
        sql`${t.retractedAt} IS NULL AND ${t.status} IN ('proposed', 'accepted')`
      ),
    index("term_metadata_term_idx").on(t.termId, t.createdAt),
    index("term_metadata_revision_idx").on(t.definitionRevisionId),
    index("term_metadata_author_idx").on(t.assertedById)
  ]
)
export type TermMetadataAssertion =
  typeof termMetadataAssertionsTable.$inferSelect

// Private import originals and row associations never enter public serializers.
export const importBatchesTable = pgTable(
  "importBatches",
  {
    id: uuid().primaryKey(),
    ownerId: integer()
      .notNull()
      .references(() => usersTable.id),
    name: text().notNull(),
    creationHash: text().notNull(),
    inputHash: text().notNull(),
    parserVersion: text().notNull(),
    encoding: text().notNull().default("utf-8"),
    format: text().$type<"csv" | "tsv">().notNull(),
    originalText: text(),
    vocabularySlug: text()
      .notNull()
      .references(() => vocabulariesTable.slug),
    collectionId: integer().references(() => collectionsTable.id),
    ignoredColumns: jsonb().$type<string[]>().notNull().default([]),
    archivedAt: timestamp({ mode: "string", withTimezone: true }),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    index("import_batches_owner_created_idx").on(t.ownerId, t.createdAt),
    check(
      "import_batches_original_bound",
      sql`${t.originalText} IS NULL OR octet_length(${t.originalText}) <= 1000000`
    )
  ]
)
export const importRowsTable = pgTable(
  "importRows",
  {
    id: uuid().primaryKey(),
    batchId: uuid()
      .notNull()
      .references(() => importBatchesTable.id, { onDelete: "cascade" }),
    rowIdentity: text().notNull(),
    recordNumber: integer().notNull(),
    sourceLine: integer().notNull(),
    rowHash: text().notNull(),
    original: jsonb().$type<Record<string, string>>(),
    decision: text().$type<"selected" | "skipped">().notNull(),
    draftId: uuid().references(() => termDraftsTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex("import_rows_batch_identity_idx").on(t.batchId, t.rowIdentity),
    uniqueIndex("import_rows_draft_idx").on(t.draftId),
    check(
      "import_rows_original_bound",
      sql`${t.original} IS NULL OR octet_length(${t.original}::text) <= 1000000`
    )
  ]
)
export const importPublicationReviewsTable = pgTable(
  "importPublicationReviews",
  {
    id: uuid().primaryKey(),
    batchId: uuid()
      .notNull()
      .references(() => importBatchesTable.id, { onDelete: "cascade" }),
    ownerId: integer()
      .notNull()
      .references(() => usersTable.id),
    selection: jsonb()
      .$type<{ id: string; expectedVersion: number }[]>()
      .notNull(),
    evidenceHash: text().notNull(),
    publication: jsonb().$type<{
      publications: { term: Term; definition: Definition; walkthrough: null }[]
      // Owner-only review history survives draft payload clearing. Public
      // origin serializers never read this private group receipt.
      reviewedEvidence?: {
        draftId: string
        version: number
        importEvidence: import("../lib/import-draft-types").ImportEvidence
      }[]
    }>(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp({ mode: "string", withTimezone: true }).notNull()
  },
  (t) => [index("import_reviews_batch_idx").on(t.batchId)]
)
// Exact-revision public snapshots deliberately have no FK to private batches:
// deleting the remainder of an import cannot erase published attribution.
export const revisionImportOriginsTable = pgTable("revisionImportOrigins", {
  revisionId: integer()
    .primaryKey()
    .references(() => definitionRevisionsTable.id, { onDelete: "cascade" }),
  importedById: integer()
    .notNull()
    .references(() => usersTable.id),
  receipt: jsonb()
    .$type<import("../lib/import-draft-types").RevisionImportReceipt>()
    .notNull(),
  createdAt: timestamp({ mode: "string", withTimezone: true })
    .notNull()
    .defaultNow()
})
export const revisionManualCitationsTable = pgTable(
  "revisionManualCitations",
  {
    id: uuid().primaryKey().defaultRandom(),
    revisionId: integer()
      .notNull()
      .references(() => definitionRevisionsTable.id, { onDelete: "cascade" }),
    assertedById: integer()
      .notNull()
      .references(() => usersTable.id),
    citationIdentity: text().notNull(),
    declaration: jsonb()
      .$type<import("../lib/import-draft-types").DeclaredImportSource>()
      .notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex("revision_manual_citations_identity_idx").on(
      t.revisionId,
      t.citationIdentity
    )
  ]
)

// MatCore specifications are separate from metadata ABOUT dictionary entries.
// A source baseline never changes when a contributor publishes a local proposal.
export const matcoreSourceReleasesTable = pgTable(
  "matcoreSourceReleases",
  {
    id: text().primaryKey(),
    version: text().notNull(),
    source: jsonb()
      .$type<import("../lib/matcore-workflow-types").MatcoreSourceRelease>()
      .notNull(),
    profiles: jsonb().$type<unknown[]>().notNull(),
    manifestHash: text().notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    check("matcore_release_hash", sql`${t.manifestHash} ~ '^[a-f0-9]{64}$'`)
  ]
)

export const matcoreSourceOccurrencesTable = pgTable(
  "matcoreSourceOccurrences",
  {
    id: text().primaryKey(),
    releaseId: text()
      .notNull()
      .references(() => matcoreSourceReleasesTable.id),
    sourceFieldId: text().notNull(),
    profileKey: text().notNull(),
    source: jsonb()
      .$type<import("../lib/matcore-workflow-types").MatcoreSourceOccurrence>()
      .notNull(),
    baseline: jsonb()
      .$type<import("../lib/matcore-workflow-types").MatcoreDraftPayload>()
      .notNull()
  },
  (t) => [index("matcore_source_release_idx").on(t.releaseId, t.profileKey)]
)

// A stored source is available only in explicitly provisioned vocabularies.
// Ordinary members cannot grant a community access to another source corpus.
export const vocabularyMatcoreSourcesTable = pgTable(
  "vocabularyMatcoreSources",
  {
    vocabularySlug: text()
      .notNull()
      .references(() => vocabulariesTable.slug),
    releaseId: text()
      .notNull()
      .references(() => matcoreSourceReleasesTable.id),
    grantedById: integer()
      .notNull()
      .references(() => usersTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    primaryKey({ columns: [t.vocabularySlug, t.releaseId] }),
    index("vocabulary_matcore_source_release").on(t.releaseId),
    index("vocabulary_matcore_source_grantor").on(t.grantedById)
  ]
)

export const matcoreFieldsTable = pgTable(
  "matcoreFields",
  {
    id: uuid().primaryKey(),
    vocabularySlug: text()
      .notNull()
      .references(() => vocabulariesTable.slug),
    sourceFieldId: text(),
    termId: integer().references(() => termsTable.id),
    label: text().notNull(),
    createdById: integer()
      .notNull()
      .references(() => usersTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex("matcore_field_source_identity").on(
      t.vocabularySlug,
      t.sourceFieldId
    ),
    uniqueIndex("matcore_field_term_identity").on(t.termId),
    index("matcore_field_creator_idx").on(t.createdById)
  ]
)

export const matcoreSpecRevisionsTable = pgTable(
  "matcoreSpecRevisions",
  {
    id: uuid().primaryKey(),
    fieldId: uuid()
      .notNull()
      .references(() => matcoreFieldsTable.id),
    occurrenceKey: text().notNull(),
    profileKey: text(),
    profileReleaseId: text().references(() => matcoreSourceReleasesTable.id),
    sourceOccurrenceId: text().references(
      () => matcoreSourceOccurrencesTable.id
    ),
    version: integer().notNull(),
    previousRevisionId: uuid().references(
      (): AnyPgColumn => matcoreSpecRevisionsTable.id
    ),
    definitionRevisionId: integer().references(
      () => definitionRevisionsTable.id
    ),
    payload: jsonb()
      .$type<import("../lib/matcore-workflow-types").MatcoreDraftPayload>()
      .notNull(),
    createdById: integer()
      .notNull()
      .references(() => usersTable.id),
    policyVersion: text().notNull(),
    authority: text().notNull().default("matsci_sam_proposal"),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex("matcore_revision_number").on(
      t.fieldId,
      t.occurrenceKey,
      t.version
    ),
    index("matcore_revision_source_idx").on(t.sourceOccurrenceId),
    index("matcore_revision_profile_release_idx").on(t.profileReleaseId),
    index("matcore_revision_definition_idx").on(t.definitionRevisionId),
    index("matcore_revision_author_idx").on(t.createdById),
    index("matcore_revision_previous_idx").on(t.previousRevisionId),
    check(
      "matcore_revision_profile_pair",
      sql`(${t.profileKey} IS NULL) = (${t.profileReleaseId} IS NULL) AND (${t.sourceOccurrenceId} IS NULL OR ${t.profileKey} IS NOT NULL)`
    ),
    check("matcore_revision_positive", sql`${t.version} > 0`),
    check(
      "matcore_revision_predecessor",
      sql`(${t.version} = 1 AND ${t.previousRevisionId} IS NULL) OR (${t.version} > 1 AND ${t.previousRevisionId} IS NOT NULL)`
    ),
    check(
      "matcore_revision_authority",
      sql`${t.authority} = 'matsci_sam_proposal'`
    ),
    check(
      "matcore_revision_payload_size",
      sql`jsonb_typeof(${t.payload}) = 'object' AND octet_length(${t.payload}::text) <= 400000`
    )
  ]
)

export const matcoreSpecDraftsTable = pgTable(
  "matcoreSpecDrafts",
  {
    id: uuid().primaryKey(),
    ownerId: integer()
      .notNull()
      .references(() => usersTable.id),
    fieldId: uuid()
      .notNull()
      .references(() => matcoreFieldsTable.id),
    occurrenceKey: text().notNull(),
    profileKey: text(),
    profileReleaseId: text().references(() => matcoreSourceReleasesTable.id),
    sourceOccurrenceId: text().references(
      () => matcoreSourceOccurrencesTable.id
    ),
    // An import receipt survives publication, so retrying never seeds it twice.
    importKey: text(),
    baseRevisionId: uuid().references(() => matcoreSpecRevisionsTable.id),
    payload: jsonb()
      .$type<import("../lib/matcore-workflow-types").MatcoreDraftPayload>()
      .notNull(),
    version: integer().notNull().default(1),
    lastMutationId: uuid(),
    lastMutationHash: text(),
    creationHash: text().notNull(),
    publishedRevisionId: uuid().references(() => matcoreSpecRevisionsTable.id),
    publication:
      jsonb().$type<
        import("../lib/matcore-workflow-types").MatcorePublication
      >(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex("matcore_draft_import_receipt").on(t.ownerId, t.importKey),
    index("matcore_draft_owner_updated_idx").on(t.ownerId, t.updatedAt),
    index("matcore_draft_field_idx").on(t.fieldId),
    index("matcore_draft_source_idx").on(t.sourceOccurrenceId),
    index("matcore_draft_profile_release_idx").on(t.profileReleaseId),
    index("matcore_draft_base_idx").on(t.baseRevisionId),
    index("matcore_draft_publication_idx").on(t.publishedRevisionId),
    check(
      "matcore_draft_profile_pair",
      sql`(${t.profileKey} IS NULL) = (${t.profileReleaseId} IS NULL) AND (${t.sourceOccurrenceId} IS NULL OR ${t.profileKey} IS NOT NULL)`
    ),
    check("matcore_draft_positive_version", sql`${t.version} > 0`),
    check(
      "matcore_draft_publication_shape",
      sql`(${t.publishedRevisionId} IS NULL) = (${t.publication} IS NULL)`
    ),
    check(
      "matcore_draft_payload_size",
      sql`jsonb_typeof(${t.payload}) = 'object' AND octet_length(${t.payload}::text) <= 400000`
    )
  ]
)

export const matcoreWorkflowEventsTable = pgTable(
  "matcoreWorkflowEvents",
  {
    id: integer().primaryKey().generatedAlwaysAsIdentity(),
    fieldId: uuid()
      .notNull()
      .references(() => matcoreFieldsTable.id),
    draftId: uuid().references(() => matcoreSpecDraftsTable.id),
    revisionId: uuid().references(() => matcoreSpecRevisionsTable.id),
    actorId: integer()
      .notNull()
      .references(() => usersTable.id),
    action: text()
      .$type<
        | "imported"
        | "created"
        | "saved"
        | "published"
        | "reviewed"
        | "revision_started"
        | "withdrawn"
        | "commented"
      >()
      .notNull(),
    detail: jsonb()
      .$type<import("../lib/matcore-workflow-types").MatcoreEventDetail>()
      .notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    index("matcore_event_field_time_idx").on(t.fieldId, t.createdAt),
    index("matcore_event_draft_idx").on(t.draftId),
    index("matcore_event_revision_idx").on(t.revisionId),
    index("matcore_event_actor_idx").on(t.actorId),
    check(
      "matcore_event_action",
      sql`${t.action} IN ('imported','created','saved','published','reviewed','revision_started','withdrawn','commented')`
    )
  ]
)

// Immutable community releases pin both the reference and accepted field revisions.
export const communityStandardReleasesTable = pgTable(
  "communityStandardReleases",
  {
    id: uuid().primaryKey(),
    vocabularySlug: text()
      .notNull()
      .references(() => vocabulariesTable.slug),
    name: text().notNull(),
    referenceReleaseId: text().references(() => matcoreSourceReleasesTable.id),
    parentId: uuid().references(
      (): AnyPgColumn => communityStandardReleasesTable.id
    ),
    snapshot: jsonb()
      .$type<import("../lib/community-standard-types").StandardSnapshot>()
      .notNull(),
    fingerprint: text().notNull(),
    note: text().notNull(),
    createdById: integer()
      .notNull()
      .references(() => usersTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex("community_standard_release_name").on(
      t.vocabularySlug,
      sql`lower(${t.name})`
    ),
    index("community_standard_release_workspace").on(
      t.vocabularySlug,
      t.createdAt
    ),
    check(
      "community_standard_release_hash",
      sql`${t.fingerprint} ~ '^[a-f0-9]{64}$'`
    ),
    check(
      "community_standard_release_size",
      sql`jsonb_typeof(${t.snapshot}) = 'object' AND octet_length(${t.snapshot}::text) <= 20000000`
    )
  ]
)

// Capabilities are scoped to the vocabulary, including standalone vocabularies.
// Disabling creation never removes access to existing field records or drafts.
export const vocabularyWorkspaceSettingsTable = pgTable(
  "vocabularyWorkspaceSettings",
  {
    vocabularySlug: text()
      .primaryKey()
      .references(() => vocabulariesTable.slug),
    metadataEnabled: boolean().notNull().default(false),
    matcoreEnabled: boolean().notNull().default(false),
    updatedById: integer().references(() => usersTable.id),
    updatedAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    check(
      "workspace_matcore_requires_metadata",
      sql`NOT ${t.matcoreEnabled} OR ${t.metadataEnabled}`
    )
  ]
)

// Review rounds retain exact targets and response meanings independently of surveys.
export const communityReviewRoundsTable = pgTable(
  "communityReviewRounds",
  {
    id: uuid().primaryKey(),
    communityId: integer()
      .notNull()
      .references(() => communitiesTable.id),
    name: text().notNull(),
    area: text(),
    datasetExercise:
      jsonb().$type<
        import("../lib/community-review-exercise-types").ReviewExerciseConfig
      >(),
    style: text()
      .$type<import("../lib/community-review-types").ReviewStyle>()
      .notNull(),
    createdById: integer()
      .notNull()
      .references(() => usersTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    closedAt: timestamp({ mode: "string", withTimezone: true })
  },
  (t) => [
    index("community_review_round_scope").on(t.communityId, t.createdAt),
    check(
      "community_review_style",
      sql.raw("\"style\" IN ('assessment', 'up_down')")
    )
  ]
)

export const communityReviewItemsTable = pgTable(
  "communityReviewItems",
  {
    id: uuid().primaryKey(),
    roundId: uuid()
      .notNull()
      .references(() => communityReviewRoundsTable.id),
    position: integer().notNull(),
    kind: text()
      .$type<import("../lib/community-review-types").ReviewKind>()
      .notNull(),
    sourceOccurrenceId: text().references(
      () => matcoreSourceOccurrencesTable.id
    ),
    proposalRevisionId: uuid().references(() => matcoreSpecRevisionsTable.id),
    definitionRevisionId: integer().references(
      () => definitionRevisionsTable.id
    ),
    snapshot: jsonb()
      .$type<import("../lib/community-review-types").ReviewSnapshot>()
      .notNull(),
    preset: jsonb()
      .$type<import("../lib/community-review-types").ReviewPreset>()
      .notNull()
  },
  (t) => [
    unique("community_review_item_position").on(t.roundId, t.position),
    unique("community_review_source_once").on(t.roundId, t.sourceOccurrenceId),
    unique("community_review_proposal_once").on(
      t.roundId,
      t.proposalRevisionId
    ),
    unique("community_review_definition_once").on(
      t.roundId,
      t.definitionRevisionId
    ),
    check(
      "community_review_target",
      sql.raw(
        '("kind"=\'reference\' AND "sourceOccurrenceId" IS NOT NULL AND "proposalRevisionId" IS NULL AND "definitionRevisionId" IS NULL) OR ("kind"=\'proposal\' AND "sourceOccurrenceId" IS NULL AND "proposalRevisionId" IS NOT NULL AND "definitionRevisionId" IS NULL) OR ("kind"=\'definition\' AND "sourceOccurrenceId" IS NULL AND "proposalRevisionId" IS NULL AND "definitionRevisionId" IS NOT NULL)'
      )
    )
  ]
)

export const communityReviewResponsesTable = pgTable(
  "communityReviewResponses",
  {
    itemId: uuid()
      .notNull()
      .references(() => communityReviewItemsTable.id),
    userId: integer()
      .notNull()
      .references(() => usersTable.id),
    response:
      text().$type<import("../lib/community-review-types").ReviewResponse>(),
    comment: text().notNull().default(""),
    datasetExerciseRevisionId: uuid().references(
      (): AnyPgColumn => communityReviewExerciseEventsTable.id
    ),
    version: integer().notNull(),
    updatedAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.userId] }),
    index("community_review_responder").on(t.userId),
    check(
      "community_review_response",
      sql.raw(
        "\"response\" IS NULL OR \"response\" IN ('support', 'revise', 'unsure')"
      )
    ),
    check("community_review_response_version", sql.raw('"version" > 0')),
    check("community_review_comment_size", sql.raw('length("comment") <= 4000'))
  ]
)

export const communityReviewEventsTable = pgTable(
  "communityReviewEvents",
  {
    id: uuid().primaryKey(),
    itemId: uuid()
      .notNull()
      .references(() => communityReviewItemsTable.id),
    userId: integer()
      .notNull()
      .references(() => usersTable.id),
    mutationId: uuid().notNull(),
    inputHash: text().notNull(),
    response:
      text().$type<import("../lib/community-review-types").ReviewResponse>(),
    comment: text().notNull(),
    datasetExerciseRevisionId: uuid().references(
      (): AnyPgColumn => communityReviewExerciseEventsTable.id
    ),
    version: integer().notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    unique("community_review_mutation_once").on(t.userId, t.mutationId),
    unique("community_review_event_version").on(t.itemId, t.userId, t.version)
  ]
)

// Exercise revisions are append-only. A field response pins the revision the
// contributor had saved at that time, even if they later revise their dataset.
export const communityReviewExerciseEventsTable = pgTable(
  "communityReviewExerciseEvents",
  {
    id: uuid().primaryKey(),
    roundId: uuid()
      .notNull()
      .references(() => communityReviewRoundsTable.id),
    userId: integer()
      .notNull()
      .references(() => usersTable.id),
    mutationId: uuid().notNull(),
    inputHash: text().notNull(),
    payload: jsonb()
      .$type<
        import("../lib/community-review-exercise-types").ReviewExercisePayload
      >()
      .notNull(),
    xmlStatus: text()
      .$type<
        import("../lib/community-review-exercise-types").ReviewExerciseXmlStatus
      >()
      .notNull(),
    version: integer().notNull(),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    unique("community_review_exercise_mutation_once").on(
      t.userId,
      t.mutationId
    ),
    unique("community_review_exercise_event_version").on(
      t.roundId,
      t.userId,
      t.version
    ),
    unique("community_review_exercise_event_identity").on(
      t.id,
      t.roundId,
      t.userId,
      t.version
    ),
    check("community_review_exercise_version", sql.raw('"version" > 0')),
    check(
      "community_review_exercise_xml_status",
      sql.raw("\"xmlStatus\" IN ('empty', 'template', 'well_formed')")
    ),
    check(
      "community_review_exercise_payload_size",
      sql.raw('octet_length("payload"::text) <= 1500000')
    )
  ]
)

export const communityReviewExercisesTable = pgTable(
  "communityReviewExercises",
  {
    roundId: uuid()
      .notNull()
      .references(() => communityReviewRoundsTable.id),
    userId: integer()
      .notNull()
      .references(() => usersTable.id),
    revisionId: uuid().notNull(),
    version: integer().notNull(),
    updatedAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    primaryKey({ columns: [t.roundId, t.userId] }),
    foreignKey({
      name: "community_review_exercise_current_revision",
      columns: [t.revisionId, t.roundId, t.userId, t.version],
      foreignColumns: [
        communityReviewExerciseEventsTable.id,
        communityReviewExerciseEventsTable.roundId,
        communityReviewExerciseEventsTable.userId,
        communityReviewExerciseEventsTable.version
      ]
    })
  ]
)

export const communityReviewInvitationsTable = pgTable(
  "communityReviewInvitations",
  {
    id: uuid().primaryKey(),
    roundId: uuid()
      .notNull()
      .references(() => communityReviewRoundsTable.id),
    tokenHash: text().notNull().unique(),
    createdById: integer()
      .notNull()
      .references(() => usersTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp({ mode: "string", withTimezone: true }).notNull(),
    revokedAt: timestamp({ mode: "string", withTimezone: true })
  }
)
export const communityReviewAdmissionsTable = pgTable(
  "communityReviewAdmissions",
  {
    invitationId: uuid()
      .notNull()
      .references(() => communityReviewInvitationsTable.id),
    userId: integer()
      .notNull()
      .references(() => usersTable.id),
    createdAt: timestamp({ mode: "string", withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [primaryKey({ columns: [t.invitationId, t.userId] })]
)
