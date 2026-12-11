\set ON_ERROR_STOP on

DO $validation$
BEGIN
  IF to_regclass('public."vocabularyMatcoreSources"') IS NOT NULL THEN
    IF to_regprocedure('study_content_scope_valid(integer,integer,integer)') IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM "studies" s WHERE NOT study_content_scope_valid(s."communityId",s."collectionId",s.id)) THEN
        RAISE EXCEPTION 'survey content crosses its community visibility scope';
      END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM "vocabularyMatcoreSources" g
      LEFT JOIN communities c ON c."vocabularySlug"=g."vocabularySlug"
      WHERE c.visibility IS DISTINCT FROM 'members') THEN
      RAISE EXCEPTION 'protected source entitlement is outside a members-only community';
    END IF;
    IF EXISTS (SELECT 1 FROM "matcoreFields" f
      LEFT JOIN communities c ON c."vocabularySlug"=f."vocabularySlug"
      WHERE c.visibility IS DISTINCT FROM 'members' AND (
        f."sourceFieldId" IS NOT NULL
        OR EXISTS (SELECT 1 FROM "matcoreSpecDrafts" d WHERE d."fieldId"=f.id AND d."profileReleaseId" IS NOT NULL)
        OR EXISTS (SELECT 1 FROM "matcoreSpecRevisions" r WHERE r."fieldId"=f.id AND r."profileReleaseId" IS NOT NULL))) THEN
      RAISE EXCEPTION 'protected source pins are outside a members-only community';
    END IF;
    IF EXISTS (SELECT 1 FROM "communityAccessRequests" r
      LEFT JOIN "communityMembers" m ON m.id=r."membershipId"
      WHERE r.status='approved' AND (m.id IS NULL OR m."communityId"<>r."communityId" OR m."userId"<>r."requesterId")) THEN
      RAISE EXCEPTION 'approved access request differs from its membership episode';
    END IF;
  END IF;
  IF to_regclass('public."contributionSourceAssets"') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM "contributionFiles" f JOIN "contributionSourceAssets" a ON a.id=f."assetId"
      WHERE f."uploadedById"<>a."ownerId" OR f."contentHash"<>a."contentHash"
        OR f."mediaType"<>a."mediaType" OR f."byteSize"<>a."byteSize" OR f.bytes IS NOT NULL
    ) THEN RAISE EXCEPTION 'source binding does not match immutable owned asset'; END IF;
    IF EXISTS (
      SELECT 1 FROM "contributionFiles" f LEFT JOIN "sourceExtractions" e ON e.id=f."publishedExtractionId"
      WHERE f."publishedExtractionId" IS NOT NULL AND (e.id IS NULL OR e.status<>'ready'
        OR NOT coalesce(e."fileId"=f.id OR e."assetId"=f."assetId",false))
    ) THEN RAISE EXCEPTION 'published source does not identify its exact ready extraction'; END IF;
  END IF;
  IF to_regclass('public."revisionImportOrigins"') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM "revisionImportOrigins" i JOIN "definitionRevisions" r ON r.id=i."revisionId"
        JOIN definitions d ON d.id=r."definitionId"
      WHERE i."importedById"<>d."authorId" OR i.receipt->>'schemaVersion'<>'1'
    ) THEN RAISE EXCEPTION 'published import receipt does not identify its contributor'; END IF;
    IF EXISTS (
      SELECT 1 FROM "importRows" r JOIN "importBatches" b ON b.id=r."batchId" JOIN "termDrafts" d ON d.id=r."draftId"
      WHERE d."ownerId"<>b."ownerId"
    ) THEN RAISE EXCEPTION 'import row and private draft have different owners'; END IF;
  END IF;
  IF to_regclass('public."termVisibilityEvents"') IS NOT NULL THEN
    -- Visibility is a reversible decision backed by one durable event per
    -- state change. The version is the number of decisions, not a wall clock.
    IF EXISTS (
      SELECT 1
      FROM "terms" t
      LEFT JOIN (
        SELECT "termId", count(*) AS decisions
        FROM "termVisibilityEvents"
        GROUP BY "termId"
      ) history ON history."termId" = t.id
      WHERE t."visibilityVersion" <> COALESCE(history.decisions, 0)
    ) THEN
      RAISE EXCEPTION 'term visibility version differs from its decision history';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM "terms" t
      LEFT JOIN LATERAL (
        SELECT action, reason, "actorId", "createdAt"
        FROM "termVisibilityEvents"
        WHERE "termId" = t.id
        ORDER BY id DESC
        LIMIT 1
      ) latest ON true
      WHERE (t."hiddenAt" IS NOT NULL) IS DISTINCT FROM
              COALESCE(latest.action = 'hide', false)
         OR (t."hiddenAt" IS NOT NULL AND (
              t."hiddenAt" IS DISTINCT FROM latest."createdAt"
              OR t."hiddenById" IS DISTINCT FROM latest."actorId"
              OR t."hiddenReason" IS DISTINCT FROM latest.reason
            ))
    ) THEN
      RAISE EXCEPTION 'term visibility state differs from its latest decision';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM (
        SELECT action,
          lag(action) OVER (PARTITION BY "termId" ORDER BY id) AS previous_action
        FROM "termVisibilityEvents"
      ) history
      WHERE action = previous_action
         OR (previous_action IS NULL AND action <> 'hide')
    ) THEN
      RAISE EXCEPTION 'term visibility history does not alternate hide and restore';
    END IF;
  END IF;

  IF to_regclass('public.vocabularies') IS NOT NULL THEN
    -- The legacy root namespace has exactly one owner. Its stable slug keeps
    -- every identifier published before community vocabularies unchanged.
    IF (SELECT count(*) FROM "vocabularies" WHERE "isDefault") <> 1
       OR NOT EXISTS (
         SELECT 1 FROM "vocabularies"
         WHERE "slug" = 'matsci-sam' AND "isDefault"
       ) THEN
      RAISE EXCEPTION 'default MatSci-SAM vocabulary is missing or ambiguous';
    END IF;

    -- A community owns the vocabulary at its own slug. Existing collection
    -- memberships may reference concepts elsewhere and do not affect this.
    IF EXISTS (
      SELECT 1
      FROM "communities" c
      JOIN "vocabularies" v ON v."slug" = c."vocabularySlug"
      WHERE c."vocabularySlug" <> c."slug"
         OR v."isDefault"
         OR c."retiredAt" IS DISTINCT FROM v."retiredAt"
    ) THEN
      RAISE EXCEPTION 'community vocabulary identity or lifecycle mismatch';
    END IF;

    -- The one-segment route is shared by default terms and community
    -- vocabularies. No slug may make that public identifier ambiguous.
    IF EXISTS (
      SELECT 1
      FROM "terms" t
      JOIN "vocabularies" v ON v."slug" = t."slug"
      WHERE t."vocabularySlug" = 'matsci-sam' AND NOT v."isDefault"
    ) THEN
      RAISE EXCEPTION 'default term route collides with a vocabulary route';
    END IF;

    IF to_regclass('public."vocabularyRootRoutes"') IS NOT NULL THEN
      -- The allocation table makes the shared root namespace safe under
      -- concurrent writes. It must be an exact projection of canonical root
      -- terms, permanent aliases from the default vocabulary, and community
      -- vocabularies. Keep the pre-0050 form usable during migration rehearsal.
      IF to_regclass('public."termRouteAliases"') IS NOT NULL THEN
        IF EXISTS (
          SELECT "slug", "ownerKind"
          FROM (
            SELECT "slug", 'default_term'::text AS "ownerKind"
            FROM "terms"
            WHERE "vocabularySlug" = 'matsci-sam'
            UNION ALL
            SELECT "termSlug", 'default_alias'::text AS "ownerKind"
            FROM "termRouteAliases"
            WHERE "vocabularySlug" = 'matsci-sam'
            UNION ALL
            SELECT "slug", 'vocabulary'::text AS "ownerKind"
            FROM "vocabularies"
            WHERE NOT "isDefault"
          ) expected("slug", "ownerKind")
          EXCEPT
          SELECT "slug", "ownerKind" FROM "vocabularyRootRoutes"
        ) OR EXISTS (
          SELECT "slug", "ownerKind" FROM "vocabularyRootRoutes"
          EXCEPT
          SELECT "slug", "ownerKind"
          FROM (
            SELECT "slug", 'default_term'::text AS "ownerKind"
            FROM "terms"
            WHERE "vocabularySlug" = 'matsci-sam'
            UNION ALL
            SELECT "termSlug", 'default_alias'::text AS "ownerKind"
            FROM "termRouteAliases"
            WHERE "vocabularySlug" = 'matsci-sam'
            UNION ALL
            SELECT "slug", 'vocabulary'::text AS "ownerKind"
            FROM "vocabularies"
            WHERE NOT "isDefault"
          ) expected("slug", "ownerKind")
        ) THEN
          RAISE EXCEPTION 'vocabulary root route allocation mismatch';
        END IF;
      ELSE
        IF EXISTS (
          SELECT "slug", "ownerKind"
          FROM (
            SELECT "slug", 'default_term'::text AS "ownerKind"
            FROM "terms"
            WHERE "vocabularySlug" = 'matsci-sam'
            UNION ALL
            SELECT "slug", 'vocabulary'::text AS "ownerKind"
            FROM "vocabularies"
            WHERE NOT "isDefault"
          ) expected
          EXCEPT
          SELECT "slug", "ownerKind" FROM "vocabularyRootRoutes"
        ) OR EXISTS (
          SELECT "slug", "ownerKind" FROM "vocabularyRootRoutes"
          EXCEPT
          SELECT "slug", "ownerKind"
          FROM (
            SELECT "slug", 'default_term'::text AS "ownerKind"
            FROM "terms"
            WHERE "vocabularySlug" = 'matsci-sam'
            UNION ALL
            SELECT "slug", 'vocabulary'::text AS "ownerKind"
            FROM "vocabularies"
            WHERE NOT "isDefault"
          ) expected
        ) THEN
          RAISE EXCEPTION 'vocabulary root route allocation mismatch';
        END IF;
      END IF;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM "terms"
      WHERE "vocabularySlug" <> 'matsci-sam'
        AND "slug" IN ('activity', 'definitions', 'provenance', 'rank')
    ) THEN
      RAISE EXCEPTION 'community term slug collides with a static route';
    END IF;

    IF to_regclass('public."termRouteAliases"') IS NOT NULL THEN
      IF EXISTS (
        SELECT 1
        FROM "termRouteAliases" alias
        JOIN "terms" canonical
          ON canonical."vocabularySlug" = alias."vocabularySlug"
         AND canonical."slug" = alias."termSlug"
      ) THEN
        RAISE EXCEPTION 'term alias route collides with a canonical term route';
      END IF;

      IF EXISTS (
        SELECT 1
        FROM "termRouteAliases" alias
        JOIN "terms" target ON target.id = alias."termId"
        WHERE target."vocabularySlug" = alias."vocabularySlug"
          AND target."slug" = alias."termSlug"
      ) THEN
        RAISE EXCEPTION 'term alias repeats its target canonical route';
      END IF;

      IF EXISTS (
        SELECT 1
        FROM "termRouteAliases"
        WHERE "vocabularySlug" <> 'matsci-sam'
          AND "termSlug" IN ('activity', 'definitions', 'provenance', 'rank')
      ) THEN
        RAISE EXCEPTION 'community term alias collides with a static route';
      END IF;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_name = 'aiContributionSuggestions'
        AND column_name = 'vocabularySlug'
    ) THEN
      -- A persisted model draft stays attached to the namespace it was
      -- requested for. A historical accepted/discarded suggestion remains
      -- valid after its term moves when a permanent alias proves that the
      -- original vocabulary route belonged to the same term.
      IF to_regclass('public."termRouteAliases"') IS NOT NULL THEN
        IF EXISTS (
          SELECT 1
          FROM "aiContributionSuggestions" suggestion
          LEFT JOIN "definitions" target
            ON target.id = suggestion."definitionId"
          LEFT JOIN "terms" target_term ON target_term.id = target."termId"
          LEFT JOIN "definitions" output
            ON output.id = suggestion."outputDefinitionId"
          LEFT JOIN "terms" output_term ON output_term.id = output."termId"
          WHERE (
              target_term."vocabularySlug" IS NOT NULL
              AND target_term."vocabularySlug" <> suggestion."vocabularySlug"
              AND (
                suggestion.status = 'generated'
                OR NOT EXISTS (
                  SELECT 1
                  FROM "termRouteAliases" alias
                  WHERE alias."vocabularySlug" = suggestion."vocabularySlug"
                    AND alias."termId" = target_term.id
                )
              )
            )
            OR (
              output_term."vocabularySlug" IS NOT NULL
              AND output_term."vocabularySlug" <> suggestion."vocabularySlug"
              AND (
                suggestion.status = 'generated'
                OR NOT EXISTS (
                  SELECT 1
                  FROM "termRouteAliases" alias
                  WHERE alias."vocabularySlug" = suggestion."vocabularySlug"
                    AND alias."termId" = output_term.id
                )
              )
            )
        ) THEN
          RAISE EXCEPTION 'language model draft vocabulary mismatch';
        END IF;
      ELSIF EXISTS (
          SELECT 1
          FROM "aiContributionSuggestions" suggestion
          LEFT JOIN "definitions" target
            ON target.id = suggestion."definitionId"
          LEFT JOIN "terms" target_term ON target_term.id = target."termId"
          LEFT JOIN "definitions" output
            ON output.id = suggestion."outputDefinitionId"
          LEFT JOIN "terms" output_term ON output_term.id = output."termId"
          WHERE (target_term."vocabularySlug" IS NOT NULL
                 AND target_term."vocabularySlug" <> suggestion."vocabularySlug")
             OR (output_term."vocabularySlug" IS NOT NULL
                 AND output_term."vocabularySlug" <> suggestion."vocabularySlug")
        ) THEN
          RAISE EXCEPTION 'language model draft vocabulary mismatch';
      END IF;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "definitions"
    WHERE "currentRevisionId" IS NULL
  ) THEN
    RAISE EXCEPTION 'definition without a revision head';
  END IF;

  -- Replacement proposals are separate candidates of the same vocabulary
  -- term. The self-FK proves the target exists; this cross-row rule proves a
  -- proposal cannot claim to replace a definition of another term.
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'definitions' AND column_name = 'replacesDefinitionId'
  ) THEN
    IF EXISTS (
      SELECT 1
      FROM "definitions" proposal
      JOIN "definitions" target
        ON target.id = proposal."replacesDefinitionId"
      WHERE proposal."termId" <> target."termId"
    ) THEN
      RAISE EXCEPTION 'replacement proposal target belongs to another term';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "definitions" d
    LEFT JOIN "definitionRevisions" r ON r.id = d."currentRevisionId"
    WHERE r.id IS NULL OR r."definitionId" <> d.id
  ) THEN
    RAISE EXCEPTION 'revision head scope mismatch';
  END IF;

  -- The stable columns on "definitions" mirror the content of the current
  -- revision. How a revision stores that content changed in migration 0028,
  -- which renamed "definition"/"example" to "definitionDiff"/"exampleDiff" and
  -- converted both from text to a jsonb diff array.
  --
  -- One release runs this file against both schemas: once against the scratch
  -- database restored from live (pre-migration), and again after the migration
  -- rehearsal applies 0028. So it must detect the shape rather than assume it.
  -- PL/pgSQL resolves column references when a statement first executes, not
  -- when the block is compiled, so the branch not taken is never resolved.
  --
  -- The post-0028 reconstruction mirrors validate_definition_current_revision()
  -- as replaced by that migration: the current text is the concatenation of
  -- diff parts whose operation is 0 or 1, in array order. Keep the two in step.
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'definitionRevisions'
      AND column_name = 'definitionDiff'
  ) THEN
    IF EXISTS (
      SELECT 1
      FROM "definitions" d
      JOIN "definitionRevisions" r ON r.id = d."currentRevisionId"
      WHERE d.definition IS DISTINCT FROM (
             SELECT string_agg(part.value ->> 1, '' ORDER BY part.ordinality)
             FROM jsonb_array_elements(r."definitionDiff")
               WITH ORDINALITY AS part(value, ordinality)
             WHERE (part.value ->> 0)::integer IN (0, 1)
           )
         OR d.example IS DISTINCT FROM (
             CASE
               WHEN r."exampleDiff" IS NULL THEN NULL
               ELSE (
                 SELECT string_agg(part.value ->> 1, '' ORDER BY part.ordinality)
                 FROM jsonb_array_elements(r."exampleDiff")
                   WITH ORDINALITY AS part(value, ordinality)
                 WHERE (part.value ->> 0)::integer IN (0, 1)
               )
             END
           )
         OR d.model IS DISTINCT FROM r.model
         OR d.prompt IS DISTINCT FROM r.prompt
    ) THEN
      RAISE EXCEPTION 'stable definition mirror mismatch';
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1
      FROM "definitions" d
      JOIN "definitionRevisions" r ON r.id = d."currentRevisionId"
      WHERE d.definition IS DISTINCT FROM r.definition
         OR d.example IS DISTINCT FROM r.example
         OR d.model IS DISTINCT FROM r.model
         OR d.prompt IS DISTINCT FROM r.prompt
    ) THEN
      RAISE EXCEPTION 'stable definition mirror mismatch';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "definitions"
    WHERE "definitionNumber" IS NULL OR "definitionNumber" <= 0
  ) THEN
    RAISE EXCEPTION 'invalid public definition number';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "definitions"
    GROUP BY "termId", "definitionNumber"
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'duplicate public definition number within a term';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "terms" t
    LEFT JOIN (
      SELECT "termId", max("definitionNumber") AS maximum_definition_number
      FROM "definitions"
      GROUP BY "termId"
    ) d ON d."termId" = t.id
    WHERE t."nextDefinitionNumber" <=
      COALESCE(d.maximum_definition_number, 0)
  ) THEN
    RAISE EXCEPTION 'public definition number allocator is not ahead of assigned numbers';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'definitions'
      AND column_name = 'reusedExampleId'
  ) THEN
    IF EXISTS (
      SELECT 1 FROM definitions proposal
      JOIN "definitionExamples" example ON example.id = proposal."reusedExampleId"
      JOIN definitions origin ON origin.id = example."definitionId"
      WHERE origin."termId" <> proposal."termId" OR origin.id = proposal.id
    ) THEN
      RAISE EXCEPTION 'reused example must originate on another definition of the same term';
    END IF;
  END IF;

  -- Independent examples (migration 0044). Shape-detected because the
  -- restore rehearsal runs this file once before and once after the migration.
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_name = 'definitionExamples'
  ) THEN
    -- The source revision and every feature decision are scoped to the same
    -- stable definition as the example. Composite foreign keys enforce this
    -- online; this query makes drift visible in restore and upgrade checks.
    IF EXISTS (
      SELECT 1
      FROM "definitionExamples" e
      LEFT JOIN "definitionRevisions" r ON r.id = e."sourceRevisionId"
      WHERE r.id IS NULL OR r."definitionId" <> e."definitionId"
    ) THEN
      RAISE EXCEPTION 'definition example source revision scope mismatch';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM "definitionExampleSelections" s
      LEFT JOIN "definitionExamples" e ON e.id = s."exampleId"
      WHERE e.id IS NULL OR e."definitionId" <> s."definitionId"
    ) THEN
      RAISE EXCEPTION 'definition example selection scope mismatch';
    END IF;

    -- A definition with any active example has exactly one active featured
    -- selection, and that selection cannot point to a withdrawn example.
    IF EXISTS (
      SELECT e."definitionId"
      FROM "definitionExamples" e
      WHERE e."withdrawnAt" IS NULL
      GROUP BY e."definitionId"
      HAVING (
        SELECT count(*)
        FROM "definitionExampleSelections" s
        WHERE s."definitionId" = e."definitionId" AND s."endedAt" IS NULL
      ) <> 1
    ) THEN
      RAISE EXCEPTION 'definition with active examples does not have exactly one active selection';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM "definitionExampleSelections" s
      JOIN "definitionExamples" e ON e.id = s."exampleId"
      WHERE s."endedAt" IS NULL AND e."withdrawnAt" IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'active definition example selection points to a withdrawn example';
    END IF;

    -- Allocation is monotonic: numbers are permanent and never reused after
    -- withdrawal, so the stored next number must remain above every row.
    IF EXISTS (
      SELECT 1
      FROM "definitions" d
      LEFT JOIN (
        SELECT "definitionId", max("exampleNumber") AS maximum_example_number
        FROM "definitionExamples"
        GROUP BY "definitionId"
      ) e ON e."definitionId" = d.id
      WHERE d."nextExampleNumber" <= COALESCE(e.maximum_example_number, 0)
    ) THEN
      RAISE EXCEPTION 'definition example number allocator is not ahead of assigned numbers';
    END IF;

    -- The recorded actor category agrees with the account. Model and
    -- simulated are both AI identities; the model profile distinguishes them.
    IF EXISTS (
      SELECT 1
      FROM "definitionExamples" e
      JOIN "users" u ON u.id = e."authorId"
      WHERE e."actorKind" IS NOT NULL
        AND ((e."actorKind" = 'human') <> (NOT u."isAi"))
    ) THEN
      RAISE EXCEPTION 'definition example actorKind disagrees with the account AI flag';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "votes" v
    LEFT JOIN "definitionRevisions" r ON r.id = v."revisionId"
    WHERE r.id IS NULL OR r."definitionId" <> v."definitionId"
  ) THEN
    RAISE EXCEPTION 'vote revision scope mismatch';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "comments" c
    LEFT JOIN "definitionRevisions" r ON r.id = c."revisionId"
    WHERE r.id IS NULL OR r."definitionId" <> c."definitionId"
  ) THEN
    RAISE EXCEPTION 'comment revision scope mismatch';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "users"
    WHERE email IS NOT NULL AND NOT "isAi"
    GROUP BY lower(email)
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'duplicate normalized human email';
  END IF;

  -- Knowledge-organization statement ledger (migration 0029). Shape-detected
  -- like the 0028 block above: one release runs this file against the
  -- pre-migration restore, where none of these tables exist. Every rule here
  -- is one a CHECK constraint cannot express because it spans rows.
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_name = 'statements'
  ) THEN
    -- skos:broader / skos:related between concepts stays inside one scheme.
    IF EXISTS (
      SELECT 1
      FROM "statements" s
      JOIN "concepts" a ON a.id = s."subjectConceptId"
      JOIN "concepts" b ON b.id = s."objectConceptId"
      WHERE s."retractedAt" IS NULL
        AND s.predicate IN ('skos:broader', 'skos:related')
        AND a."schemeId" <> b."schemeId"
    ) THEN
      RAISE EXCEPTION 'concept relation crosses concept schemes';
    END IF;

    -- The term hierarchy is local to one vocabulary for the same reason.
    -- Cross-vocabulary connections are mappings or collection references.
    IF EXISTS (
      SELECT 1
      FROM "statements" s
      JOIN "terms" a ON a.id = s."subjectTermId"
      JOIN "terms" b ON b.id = s."objectTermId"
      WHERE s."retractedAt" IS NULL
        AND s.predicate IN ('skos:broader', 'skos:related')
        AND a."vocabularySlug" <> b."vocabularySlug"
    ) THEN
      RAISE EXCEPTION 'term relation crosses vocabularies';
    END IF;

    -- Retirement preserves a collection and its membership history, but no
    -- assertion remains current for a container that is no longer active.
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_name = 'collections' AND column_name = 'retiredAt'
    ) THEN
      IF EXISTS (
        SELECT 1
        FROM "statements" s
        JOIN "collections" c ON c.id = s."subjectCollectionId"
        WHERE s.predicate = 'skos:member'
          AND s."retractedAt" IS NULL
          AND c."retiredAt" IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'retired collection has active membership';
      END IF;
    END IF;

    -- A concept attaches at the level its scheme states, and at no other.
    -- 0034 replaced the `curated` boolean with explicit policy columns, so the
    -- same rule is expressed against whichever shape the database has. As
    -- above, PL/pgSQL resolves column references only when a statement first
    -- executes, so the branch not taken is never resolved.
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_name = 'conceptSchemes' AND column_name = 'attachesAt'
    ) THEN
      IF EXISTS (
        SELECT 1
        FROM "statements" s
        JOIN "concepts" c ON c.id = s."objectConceptId"
        JOIN "conceptSchemes" cs ON cs.id = c."schemeId"
        WHERE s."retractedAt" IS NULL
          AND s.predicate = 'dcterms:subject'
          AND ((s."subjectDefinitionId" IS NOT NULL AND cs."attachesAt" <> 'definition')
            OR (s."subjectTermId" IS NOT NULL AND cs."attachesAt" <> 'term'))
      ) THEN
        RAISE EXCEPTION 'dcterms:subject attaches at the wrong level for its concept scheme';
      END IF;
    ELSE
      IF EXISTS (
        SELECT 1
        FROM "statements" s
        JOIN "concepts" c ON c.id = s."objectConceptId"
        JOIN "conceptSchemes" cs ON cs.id = c."schemeId"
        WHERE s."retractedAt" IS NULL
          AND s.predicate = 'dcterms:subject'
          AND ((s."subjectDefinitionId" IS NOT NULL AND cs.curated)
            OR (s."subjectTermId" IS NOT NULL AND NOT cs.curated))
      ) THEN
        RAISE EXCEPTION 'dcterms:subject attaches at the wrong level for its concept scheme';
      END IF;
    END IF;

    -- A retired concept receives no active statement, as subject or object.
    IF EXISTS (
      SELECT 1
      FROM "statements" s
      JOIN "concepts" c
        ON c.id = s."subjectConceptId" OR c.id = s."objectConceptId"
      WHERE s."retractedAt" IS NULL
        AND c.status = 'retired'
    ) THEN
      RAISE EXCEPTION 'active statement on a retired concept';
    END IF;

    -- replacedById is a single hop.
    IF EXISTS (
      SELECT 1
      FROM "concepts" a
      JOIN "concepts" b ON b.id = a."replacedById"
      WHERE b."replacedById" IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'concept replacement chain longer than one hop';
    END IF;

    -- No skos:broader cycle between concepts (depth bounded at 64).
    IF EXISTS (
      WITH RECURSIVE walk(start_id, node_id, depth) AS (
        SELECT s."subjectConceptId", s."objectConceptId", 1
        FROM "statements" s
        WHERE s."retractedAt" IS NULL
          AND s.predicate = 'skos:broader'
          AND s."subjectConceptId" IS NOT NULL
        UNION ALL
        SELECT w.start_id, s."objectConceptId", w.depth + 1
        FROM walk w
        JOIN "statements" s ON s."subjectConceptId" = w.node_id
        WHERE s."retractedAt" IS NULL
          AND s.predicate = 'skos:broader'
          AND w.depth < 64
      )
      SELECT 1 FROM walk WHERE node_id = start_id
    ) THEN
      RAISE EXCEPTION 'skos:broader cycle between concepts';
    END IF;

    -- No skos:broader cycle between terms.
    IF EXISTS (
      WITH RECURSIVE walk(start_id, node_id, depth) AS (
        SELECT s."subjectTermId", s."objectTermId", 1
        FROM "statements" s
        WHERE s."retractedAt" IS NULL
          AND s.predicate = 'skos:broader'
          AND s."subjectTermId" IS NOT NULL
        UNION ALL
        SELECT w.start_id, s."objectTermId", w.depth + 1
        FROM walk w
        JOIN "statements" s ON s."subjectTermId" = w.node_id
        WHERE s."retractedAt" IS NULL
          AND s.predicate = 'skos:broader'
          AND w.depth < 64
      )
      SELECT 1 FROM walk WHERE node_id = start_id
    ) THEN
      RAISE EXCEPTION 'skos:broader cycle between terms';
    END IF;

    -- SKOS S27: skos:related is disjoint with skos:broaderTransitive. No
    -- active related pair joined by an active broader path in either
    -- direction, for concepts and for terms.
    IF EXISTS (
      WITH RECURSIVE up(start_id, node_id, depth) AS (
        SELECT s."subjectConceptId", s."objectConceptId", 1
        FROM "statements" s
        WHERE s."retractedAt" IS NULL
          AND s.predicate = 'skos:broader'
          AND s."subjectConceptId" IS NOT NULL
        UNION ALL
        SELECT u.start_id, s."objectConceptId", u.depth + 1
        FROM up u
        JOIN "statements" s ON s."subjectConceptId" = u.node_id
        WHERE s."retractedAt" IS NULL
          AND s.predicate = 'skos:broader'
          AND u.depth < 64
      )
      SELECT 1
      FROM "statements" r
      WHERE r."retractedAt" IS NULL
        AND r.predicate = 'skos:related'
        AND r."subjectConceptId" IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM up
          WHERE (up.start_id = r."subjectConceptId" AND up.node_id = r."objectConceptId")
             OR (up.start_id = r."objectConceptId" AND up.node_id = r."subjectConceptId")
        )
    ) THEN
      RAISE EXCEPTION 'skos:related between concepts joined by skos:broader (S27)';
    END IF;

    IF EXISTS (
      WITH RECURSIVE up(start_id, node_id, depth) AS (
        SELECT s."subjectTermId", s."objectTermId", 1
        FROM "statements" s
        WHERE s."retractedAt" IS NULL
          AND s.predicate = 'skos:broader'
          AND s."subjectTermId" IS NOT NULL
        UNION ALL
        SELECT u.start_id, s."objectTermId", u.depth + 1
        FROM up u
        JOIN "statements" s ON s."subjectTermId" = u.node_id
        WHERE s."retractedAt" IS NULL
          AND s.predicate = 'skos:broader'
          AND u.depth < 64
      )
      SELECT 1
      FROM "statements" r
      WHERE r."retractedAt" IS NULL
        AND r.predicate = 'skos:related'
        AND r."subjectTermId" IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM up
          WHERE (up.start_id = r."subjectTermId" AND up.node_id = r."objectTermId")
             OR (up.start_id = r."objectTermId" AND up.node_id = r."subjectTermId")
        )
    ) THEN
      RAISE EXCEPTION 'skos:related between terms joined by skos:broader (S27)';
    END IF;

    -- SKOS S46: skos:exactMatch is disjoint with skos:broadMatch and
    -- skos:relatedMatch. No subject asserts both toward one IRI.
    IF EXISTS (
      SELECT 1
      FROM "statements" a
      JOIN "statements" b
        ON b."objectIri" = a."objectIri"
       AND coalesce(b."subjectTermId", 0) = coalesce(a."subjectTermId", 0)
       AND coalesce(b."subjectConceptId", 0) = coalesce(a."subjectConceptId", 0)
      WHERE a."retractedAt" IS NULL
        AND b."retractedAt" IS NULL
        AND a.predicate = 'skos:exactMatch'
        AND b.predicate IN ('skos:broadMatch', 'skos:relatedMatch')
    ) THEN
      RAISE EXCEPTION 'skos:exactMatch together with broadMatch or relatedMatch to one IRI (S46)';
    END IF;

    -- A concept bridged to a term is that term, so a definition of the term
    -- cannot also be filed under the concept: the statement would say the
    -- definition is about itself. None of the CHECK constraints can catch
    -- this, because a bridge row leaves subjectTermId and objectConceptId
    -- null and statements_no_self_relation compares only those pairs. The
    -- LEFT JOIN and coalesce cover the definition-level topic and the
    -- term-level facet in one clause.
    IF EXISTS (
      SELECT 1
      FROM "statements" s
      LEFT JOIN "definitions" d ON d.id = s."subjectDefinitionId"
      JOIN "statements" link
        ON link."subjectConceptId" = s."objectConceptId"
       AND link."objectTermId" = coalesce(d."termId", s."subjectTermId")
      WHERE s."retractedAt" IS NULL
        AND s.predicate = 'dcterms:subject'
        AND link."retractedAt" IS NULL
        AND link.predicate = 'skos:exactMatch'
    ) THEN
      RAISE EXCEPTION 'definition classified under the tag that is its own term';
    END IF;

    -- The bridge asserts that a tag and a term are the same concept. A facet
    -- classifies a term rather than being one, so only a concept in an open
    -- scheme may carry it.
    -- Same rule against either shape: before 0034 a curated scheme could not
    -- bridge, and after it the scheme says so directly.
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_name = 'conceptSchemes' AND column_name = 'bridgeable'
    ) THEN
      IF EXISTS (
        SELECT 1
        FROM "statements" s
        JOIN "concepts" c ON c.id = s."subjectConceptId"
        JOIN "conceptSchemes" cs ON cs.id = c."schemeId"
        WHERE s."retractedAt" IS NULL
          AND s.predicate = 'skos:exactMatch'
          AND s."objectTermId" IS NOT NULL
          AND NOT cs."bridgeable"
      ) THEN
        RAISE EXCEPTION 'concept from a non-bridgeable scheme bridged to a term';
      END IF;
    ELSE
      IF EXISTS (
        SELECT 1
        FROM "statements" s
        JOIN "concepts" c ON c.id = s."subjectConceptId"
        JOIN "conceptSchemes" cs ON cs.id = c."schemeId"
        WHERE s."retractedAt" IS NULL
          AND s.predicate = 'skos:exactMatch'
          AND s."objectTermId" IS NOT NULL
          AND cs.curated
      ) THEN
        RAISE EXCEPTION 'facet bridged to a term';
      END IF;
    END IF;

    -- While the legacy tables still exist (dropped in 0030): every
    -- tagsToTerms row whose tag has a non-blank name has a dcterms:subject
    -- statement, active or retracted, from the same definition to the concept
    -- that tag became or to that concept's replacement. Blank-named tags were
    -- skipped by 0029 on purpose. Drop this clause with the tables.
    IF EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_name = 'tagsToTerms'
    ) THEN
      IF EXISTS (
        SELECT 1
        FROM "tagsToTerms" tt
        JOIN "tags" t ON t.id = tt."tagId"
        WHERE btrim(t.name) <> ''
          AND NOT EXISTS (
            SELECT 1
            FROM "statements" s
            JOIN "concepts" c ON c."legacyTagId" = tt."tagId"
            WHERE s.predicate = 'dcterms:subject'
              AND s."subjectDefinitionId" = tt."definitionId"
              AND (s."objectConceptId" = c.id OR s."objectConceptId" = c."replacedById")
          )
      ) THEN
        RAISE EXCEPTION 'legacy tag link without a dcterms:subject statement';
      END IF;
    END IF;
  END IF;

  -- Communities (migration 0037). Shape-detected like the blocks above,
  -- because a release runs this file against the pre-migration restore too.
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_name = 'communityMembers'
  ) THEN
    -- A person's active community is one they are still in, and one that is
    -- still live. Removing a member and retiring a community each clear the
    -- pointer in the same transaction, so a surviving pointer means one of
    -- those paths wrote without clearing.
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_name = 'users' AND column_name = 'activeCommunityId'
    ) THEN
      IF EXISTS (
        SELECT 1
        FROM "users" u
        WHERE u."activeCommunityId" IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
            FROM "communityMembers" m
            JOIN "communities" c ON c.id = m."communityId"
            WHERE m."communityId" = u."activeCommunityId"
              AND m."userId" = u.id
              AND m."removedAt" IS NULL
              AND c."retiredAt" IS NULL
          )
      ) THEN
        RAISE EXCEPTION 'active community without a live membership';
      END IF;
    END IF;

    -- Membership episodes for one person in one community do not overlap.
    -- The partial unique index only stops two open episodes; two closed ones
    -- could still overlap, and then "were they a member when they voted" has
    -- more than one answer.
    IF EXISTS (
      SELECT 1
      FROM "communityMembers" a
      JOIN "communityMembers" b
        ON b."communityId" = a."communityId"
       AND b."userId" = a."userId"
       AND b.id > a.id
      WHERE tstzrange(a."addedAt", coalesce(a."removedAt", 'infinity'), '[)')
         && tstzrange(b."addedAt", coalesce(b."removedAt", 'infinity'), '[)')
    ) THEN
      RAISE EXCEPTION 'overlapping community membership episodes';
    END IF;
  END IF;

  -- An act's recorded kind agrees with the standing of the account that
  -- performed it: human acts come from human accounts, model and simulated
  -- acts from AI-flag accounts. Row-local CHECKs cannot see users, so the
  -- agreement is proven here. Shape-detected because one release runs this
  -- file against the pre-0040 restore.
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'comments' AND column_name = 'authorKind'
  ) THEN
    IF EXISTS (
      SELECT 1
      FROM "comments" c
      JOIN "users" u ON u.id = c."userId"
      WHERE (c."authorKind" = 'human') <> (NOT u."isAi")
    ) THEN
      RAISE EXCEPTION 'comment authorKind disagrees with the account AI flag';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_name = 'voteEvents'
  ) THEN
    IF EXISTS (
      SELECT 1
      FROM "voteEvents" e
      JOIN "users" u ON u.id = e."userId"
      WHERE (e."actorKind" = 'human') <> (NOT u."isAi")
    ) THEN
      RAISE EXCEPTION 'vote event actorKind disagrees with the account AI flag';
    END IF;

    -- A withdrawal event needs a preceding cast by the same person on the
    -- same revision. The tally is deliberately not cross-checked against
    -- events, which begin at 0040; ordering within the record is checkable.
    IF EXISTS (
      SELECT 1
      FROM "voteEvents" w
      WHERE w.kind IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM "voteEvents" c
          WHERE c."userId" = w."userId"
            AND c."revisionId" = w."revisionId"
            AND c.kind IS NOT NULL
            AND (c."createdAt", c.id) < (w."createdAt", w.id)
        )
    ) THEN
      RAISE EXCEPTION 'vote withdrawal without a preceding cast';
    END IF;
  END IF;

  -- The legacy vote backfill (migration 0043). From it forward every
  -- current vote has an event for its (revision, user) pair: the 0043 row
  -- for a vote cast before the record began, a castVote row for any other.
  -- Shape-detected on the column the migration added, because a release
  -- runs this file against the pre-migration restore too.
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_name = 'voteEvents' AND column_name = 'backfilled'
  ) THEN
    IF EXISTS (
      SELECT 1
      FROM "votes" v
      WHERE NOT EXISTS (
        SELECT 1
        FROM "voteEvents" e
        WHERE e."revisionId" = v."revisionId" AND e."userId" = v."userId"
      )
    ) THEN
      RAISE EXCEPTION 'current vote without a vote event';
    END IF;

    -- The backfill wrote one row per vote, and no write path sets the flag.
    IF EXISTS (
      SELECT 1
      FROM "voteEvents"
      WHERE "backfilled"
      GROUP BY "revisionId", "userId"
      HAVING count(*) > 1
    ) THEN
      RAISE EXCEPTION 'more than one backfilled vote event for one vote';
    END IF;

    -- A backfilled event is the vote at the time of the vote. castVote
    -- keeps the time of a votes row it changes, and a withdrawal deletes
    -- the row, so while the backfilled event is the only event of its pair
    -- the two times agree. Once the voter acts again the current row may
    -- be a later cast with a time of its own, and the comparison no longer
    -- means anything.
    IF EXISTS (
      SELECT 1
      FROM "voteEvents" e
      JOIN "votes" v
        ON v."revisionId" = e."revisionId" AND v."userId" = e."userId"
      WHERE e."backfilled"
        AND e."createdAt" <> v."createdAt"
        AND NOT EXISTS (
          SELECT 1
          FROM "voteEvents" later
          WHERE later."revisionId" = e."revisionId"
            AND later."userId" = e."userId"
            AND later.id <> e.id
        )
    ) THEN
      RAISE EXCEPTION 'backfilled vote event time disagrees with its vote';
    END IF;
  END IF;

  -- Survey walkthrough (migration 0041). Shape-detected like the blocks
  -- above, because a release runs this file against the pre-migration
  -- restore too. A step is context on an act, and the context must fit the
  -- act: each rule here spans the step, the act and the definition, which a
  -- row-local CHECK cannot see.
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_name = 'surveySteps'
  ) THEN
    -- A study comment names its definition's term. ID4 also permits comments
    -- in Position because its repeat Review round is omitted.
    IF EXISTS (
      SELECT 1
      FROM "comments" c
      JOIN "surveySteps" s ON s.id = c."surveyStepId"
      JOIN "definitions" d ON d.id = c."definitionId"
      JOIN "studies" st ON st.id = s."studyId"
      WHERE (s.kind <> 'review' AND NOT (s.kind = 'define' AND st.slug = 'id4_round_two'))
         OR s."termId" IS DISTINCT FROM d."termId"
    ) THEN
      RAISE EXCEPTION 'comment step does not permit discussion on the term of its definition';
    END IF;

    -- A voting act inside a step was taken inside the define step of the
    -- term, where an upvote accepts a candidate as the voter's position, or
    -- inside its review step.
    IF EXISTS (
      SELECT 1
      FROM "voteEvents" e
      JOIN "surveySteps" s ON s.id = e."surveyStepId"
      JOIN "definitions" d ON d.id = e."definitionId"
      WHERE s.kind NOT IN ('define', 'review')
         OR s."termId" IS DISTINCT FROM d."termId"
    ) THEN
      RAISE EXCEPTION 'vote event step is not a define or review step on the term of its definition';
    END IF;

    -- A voting act inside a define step is the accepting upvote: a downvote
    -- or a withdrawal takes no position, and the router refuses either.
    IF EXISTS (
      SELECT 1
      FROM "voteEvents" e
      JOIN "surveySteps" s ON s.id = e."surveyStepId"
      WHERE s.kind = 'define' AND e.kind IS DISTINCT FROM 'up'
    ) THEN
      RAISE EXCEPTION 'vote event inside a define step is not an upvote';
    END IF;

    -- One act per person per define step: the upvote that accepts a
    -- candidate or the initial revision that proposes one, not both and not
    -- two of either. A participant takes one position on a term.
    IF EXISTS (
      SELECT 1
      FROM (
        SELECT e."surveyStepId" AS step_id, e."userId" AS person_id
        FROM "voteEvents" e
        JOIN "surveySteps" s ON s.id = e."surveyStepId"
        WHERE s.kind = 'define'
        UNION ALL
        SELECT r."surveyStepId", r."editorId"
        FROM "definitionRevisions" r
        JOIN "surveySteps" s ON s.id = r."surveyStepId"
        WHERE s.kind = 'define'
      ) acts
      GROUP BY step_id, person_id
      HAVING count(*) > 1
    ) THEN
      RAISE EXCEPTION 'more than one act by one person inside a define step';
    END IF;

    -- A voting act inside a step happened in the community running the
    -- study of that step, whatever community the voter's header pointed at.
    IF EXISTS (
      SELECT 1
      FROM "voteEvents" e
      JOIN "surveySteps" s ON s.id = e."surveyStepId"
      JOIN "studies" st ON st.id = s."studyId"
      WHERE e."communityId" IS DISTINCT FROM st."communityId"
    ) THEN
      RAISE EXCEPTION 'vote event community is not the community of the study of its step';
    END IF;

    -- A revision written inside a step is the initial revision of a
    -- definition of the term of a define step. Later revisions are edits,
    -- and an edit is not what the step asked for.
    IF EXISTS (
      SELECT 1
      FROM "definitionRevisions" r
      JOIN "surveySteps" s ON s.id = r."surveyStepId"
      JOIN "definitions" d ON d.id = r."definitionId"
      WHERE s.kind <> 'define'
         OR r.version <> 1
         OR s."termId" IS DISTINCT FROM d."termId"
    ) THEN
      RAISE EXCEPTION 'revision step is not a define step on the term of its definition, or the revision is not the first';
    END IF;

    -- Migration 0053 repeats the immutable first revision's study-creation
    -- context on the stable definition. The duplicate is intentional: a
    -- partial unique index cannot inspect the revision table when deciding
    -- whether an independent study proposal is an ordinary original. Keep the
    -- two values exact so the index exemption cannot drift from provenance.
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_name = 'definitions'
        AND column_name = 'creationSurveyStepId'
    ) THEN
      IF EXISTS (
        SELECT 1
        FROM "definitions" d
        JOIN "definitionRevisions" r
          ON r."definitionId" = d.id AND r.version = 1
        WHERE d."creationSurveyStepId" IS DISTINCT FROM r."surveyStepId"
      ) THEN
        RAISE EXCEPTION 'definition creation step differs from its first revision step';
      END IF;
    END IF;

    -- The explicit Position target (migration 0051) names one exact revision
    -- of a candidate for the term of a define step. Shape-detected separately
    -- so this invariant file still runs against a pre-0051 restore.
    IF EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_name = 'surveyStepPositions'
    ) THEN
      IF EXISTS (
        SELECT 1
        FROM "surveyStepPositions" p
        JOIN "surveySteps" s ON s.id = p."stepId"
        JOIN "definitions" d ON d.id = p."definitionId"
        WHERE s.kind <> 'define'
           OR s."termId" IS DISTINCT FROM d."termId"
      ) THEN
        RAISE EXCEPTION 'survey position is not on the term of a define step';
      END IF;

      -- New positions are recorded with their completion in one transaction;
      -- conservative migration and legacy recovery carry the completion time
      -- onto the retained target. Either way, the two rows describe one act.
      IF EXISTS (
        SELECT 1
        FROM "surveyStepPositions" p
        JOIN "surveyStepCompletions" c
          ON c."stepId" = p."stepId" AND c."userId" = p."userId"
        WHERE p."recordedAt" <> c."completedAt"
      ) THEN
        RAISE EXCEPTION 'survey position and completion were not recorded together';
      END IF;

      -- Acceptance preserves or creates an upvote. It therefore has an
      -- accepting event on that exact revision no later than the position,
      -- even when that event predates and is not scoped to the study.
      IF EXISTS (
        SELECT 1
        FROM "surveyStepPositions" p
        WHERE p.kind = 'accepted'
          AND NOT EXISTS (
            SELECT 1
            FROM "voteEvents" e
            WHERE e."definitionId" = p."definitionId"
              AND e."revisionId" = p."revisionId"
              AND e."userId" = p."userId"
              AND e.kind = 'up'
              AND e."createdAt" <= p."recordedAt"
          )
      ) THEN
        RAISE EXCEPTION 'accepted survey position has no preceding upvote';
      END IF;

      -- A proposed position is the participant's first revision written in
      -- this same step, not a later edit or another person's contribution.
      IF EXISTS (
        SELECT 1
        FROM "surveyStepPositions" p
        JOIN "definitionRevisions" r
          ON r.id = p."revisionId" AND r."definitionId" = p."definitionId"
        WHERE p.kind = 'proposed'
          AND (r.version <> 1
            OR r."surveyStepId" IS DISTINCT FROM p."stepId"
            OR r."editorId" IS DISTINCT FROM p."userId"
            OR r."createdAt" > p."recordedAt")
      ) THEN
        RAISE EXCEPTION 'proposed survey position is not its participant initial revision in the step';
      END IF;
    END IF;

    -- Migration 0054 makes a participant's no-opinion choice explicit on the
    -- completion itself. Shape-detect the column so this file still verifies
    -- a restore taken before that migration.
    IF EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_name = 'surveyStepCompletions'
        AND column_name = 'outcome'
    ) THEN
      -- Only the term-bearing Position and Review steps may be skipped.
      IF EXISTS (
        SELECT 1
        FROM "surveyStepCompletions" c
        JOIN "surveySteps" s ON s.id = c."stepId"
        WHERE c.outcome = 'skipped'
          AND s.kind NOT IN ('define', 'review')
      ) THEN
        RAISE EXCEPTION 'skipped completion is not a Position or Review step';
      END IF;

      -- Skip is one term-level decision. Its Position and Review rows are
      -- recorded for the same person in the same transaction and therefore
      -- share PostgreSQL transaction now().
      IF EXISTS (
        SELECT 1
        FROM "surveyStepCompletions" c
        JOIN "surveySteps" s ON s.id = c."stepId"
        WHERE c.outcome = 'skipped'
          AND NOT EXISTS (
            SELECT 1
            FROM "surveyStepCompletions" paired
            JOIN "surveySteps" paired_step ON paired_step.id = paired."stepId"
            WHERE paired."userId" = c."userId"
              AND paired.outcome = 'skipped'
              AND paired."completedAt" = c."completedAt"
              AND paired_step."studyId" = s."studyId"
              AND paired_step."termId" = s."termId"
              AND paired_step.kind = CASE
                WHEN s.kind = 'define' THEN 'review'::survey_step_kind
                ELSE 'define'::survey_step_kind
              END
          )
      ) THEN
        RAISE EXCEPTION 'term skip does not pair its Position and Review completions';
      END IF;

      -- A skipped step is a no-opinion record, never a vocabulary act.
      IF EXISTS (
        SELECT 1
        FROM "surveyStepCompletions" c
        WHERE c.outcome = 'skipped'
          AND (
            EXISTS (
              SELECT 1 FROM "voteEvents" e
              WHERE e."surveyStepId" = c."stepId" AND e."userId" = c."userId"
            )
            OR EXISTS (
              SELECT 1 FROM "definitionRevisions" r
              WHERE r."surveyStepId" = c."stepId" AND r."editorId" = c."userId"
            )
            OR EXISTS (
              SELECT 1 FROM "comments" comment_row
              WHERE comment_row."surveyStepId" = c."stepId"
                AND comment_row."userId" = c."userId"
            )
          )
      ) THEN
        RAISE EXCEPTION 'skipped completion has a vote, revision or comment act';
      END IF;

      -- Conversely, an exact Position target always belongs to an ordinary
      -- completion, never to a skip.
      IF EXISTS (
        SELECT 1
        FROM "surveyStepPositions" p
        JOIN "surveyStepCompletions" c
          ON c."stepId" = p."stepId" AND c."userId" = p."userId"
        WHERE c.outcome <> 'completed'
      ) THEN
        RAISE EXCEPTION 'survey position belongs to a skipped completion';
      END IF;
    END IF;

    -- A response answers a question step in the form the step asked for,
    -- and the step is complete for the person who answered: the two rows
    -- are written in one transaction.
    IF EXISTS (
      SELECT 1
      FROM "surveyResponses" a
      JOIN "surveySteps" s ON s.id = a."stepId"
      WHERE s.kind <> 'question'
         OR (a."valueText" IS NOT NULL) <> (s."responseKind" = 'text')
         OR (a."valueScale" IS NOT NULL) <> (s."responseKind" = 'scale')
         OR NOT EXISTS (
           SELECT 1
           FROM "surveyStepCompletions" c
           WHERE c."stepId" = a."stepId" AND c."userId" = a."userId"
         )
    ) THEN
      RAISE EXCEPTION 'response does not answer a question step in its response kind with a completion';
    END IF;

    -- A simulated or model answer comes from an AI-flag account and a human
    -- answer from a human one, the rule comments and vote events follow.
    IF EXISTS (
      SELECT 1
      FROM "surveyResponses" a
      JOIN "users" u ON u.id = a."userId"
      WHERE (a."authorKind" = 'human') <> (NOT u."isAi")
    ) THEN
      RAISE EXCEPTION 'survey response authorKind disagrees with the account AI flag';
    END IF;

    -- A text answer from an AI-flag account is generated text and records
    -- the prompt and model that produced it. The row CHECK keeps a stamp off
    -- a human answer; a scale answer is a drawn number and has none.
    IF EXISTS (
      SELECT 1
      FROM "surveyResponses" a
      JOIN "users" u ON u.id = a."userId"
      WHERE u."isAi"
        AND a."valueText" IS NOT NULL
        AND (a."promptHash" IS NULL OR a."model" IS NULL)
    ) THEN
      RAISE EXCEPTION 'simulated or model text answer without its generation stamp';
    END IF;

    -- A completion is by a person who was a member of the community of the
    -- study when it was recorded. Episodes close and reopen, so the test is
    -- against the episode covering the moment, not the live row.
    IF EXISTS (
      SELECT 1
      FROM "surveyStepCompletions" c
      JOIN "surveySteps" s ON s.id = c."stepId"
      JOIN "studies" st ON st.id = s."studyId"
      WHERE NOT EXISTS (
        SELECT 1
        FROM "communityMembers" m
        WHERE m."communityId" = st."communityId"
          AND m."userId" = c."userId"
          AND m."addedAt" <= c."completedAt"
          AND (m."removedAt" IS NULL OR c."completedAt" < m."removedAt")
      )
    ) THEN
      RAISE EXCEPTION 'completion by a person without a membership episode covering it';
    END IF;

    -- The pairing in the other direction: a question step is complete for
    -- a person only with their answer, which answerQuestion writes in the
    -- same transaction. Define steps have no such rule, because the
    -- administrative purge of a definition leaves its completion standing.
    IF EXISTS (
      SELECT 1
      FROM "surveyStepCompletions" c
      JOIN "surveySteps" s ON s.id = c."stepId"
      WHERE s.kind = 'question'
        AND NOT EXISTS (
          SELECT 1
          FROM "surveyResponses" a
          WHERE a."stepId" = c."stepId" AND a."userId" = c."userId"
        )
    ) THEN
      RAISE EXCEPTION 'question step completion without its response';
    END IF;

    -- The positions of a study run from 1 with no gaps. Positions are
    -- positive and unique per study by constraint, so a count equal to the
    -- maximum means exactly 1..n.
    IF EXISTS (
      SELECT 1
      FROM "surveySteps"
      GROUP BY "studyId"
      HAVING min("position") <> 1 OR count(*) <> max("position")
    ) THEN
      RAISE EXCEPTION 'survey step positions of a study do not run from 1 without gaps';
    END IF;
  END IF;
END
$validation$;

-- MatCore's current source, local proposals and vocabulary definitions retain
-- separate identities. Historical definition votes cannot select a spec.
DO $matcore_validation$
BEGIN
  IF to_regclass('public."matcoreSpecRevisions"') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM "matcoreSpecRevisions" r
      JOIN "matcoreFields" f ON f.id=r."fieldId"
      JOIN "definitionRevisions" dr ON dr.id=r."definitionRevisionId"
      JOIN definitions d ON d.id=dr."definitionId"
      JOIN terms t ON t.id=d."termId"
      WHERE t.id IS DISTINCT FROM f."termId" OR t."vocabularySlug"<>f."vocabularySlug"
    ) THEN RAISE EXCEPTION 'MatCore proposal pins a definition outside its field'; END IF;
    IF EXISTS (
      SELECT 1 FROM "matcoreSpecRevisions" r JOIN "matcoreSpecRevisions" p ON p.id=r."previousRevisionId"
      WHERE p."fieldId"<>r."fieldId" OR p."occurrenceKey"<>r."occurrenceKey" OR p."profileKey" IS DISTINCT FROM r."profileKey" OR p."profileReleaseId" IS DISTINCT FROM r."profileReleaseId" OR p."sourceOccurrenceId" IS DISTINCT FROM r."sourceOccurrenceId" OR p.version<>r.version-1
    ) THEN RAISE EXCEPTION 'MatCore revision chain crosses scope or skips a version'; END IF;
    IF EXISTS (
      SELECT 1 FROM "matcoreSpecDrafts" d JOIN "matcoreSpecRevisions" r ON r.id=d."publishedRevisionId"
      WHERE d."fieldId"<>r."fieldId" OR d."occurrenceKey"<>r."occurrenceKey" OR d."ownerId"<>r."createdById" OR d.payload<>r.payload
    ) THEN RAISE EXCEPTION 'MatCore published receipt differs from its proposal'; END IF;
    IF EXISTS (
      SELECT 1 FROM "matcoreSpecRevisions" r JOIN "matcoreFields" f ON f.id=r."fieldId"
      JOIN "matcoreSourceOccurrences" s ON s.id=r."sourceOccurrenceId"
      WHERE s."sourceFieldId" IS DISTINCT FROM f."sourceFieldId" OR s."profileKey" IS DISTINCT FROM r."profileKey" OR s."releaseId" IS DISTINCT FROM r."profileReleaseId" OR s.id<>r."occurrenceKey"
    ) THEN RAISE EXCEPTION 'MatCore source baseline does not belong to proposal profile'; END IF;
  END IF;
END
$matcore_validation$;


DO $metadata_workspace_validation$
BEGIN
  IF to_regclass('public."vocabularyWorkspaceSettings"') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM (
        SELECT "profileKey", "profileReleaseId", "sourceOccurrenceId" FROM "matcoreSpecDrafts"
        UNION ALL
        SELECT "profileKey", "profileReleaseId", "sourceOccurrenceId" FROM "matcoreSpecRevisions"
      ) entry WHERE ("profileKey" IS NULL) <> ("profileReleaseId" IS NULL)
        OR ("sourceOccurrenceId" IS NOT NULL AND "profileKey" IS NULL)
    ) THEN RAISE EXCEPTION 'Metadata field has an incomplete or missing source profile'; END IF;
    IF EXISTS (SELECT 1 FROM "vocabularyWorkspaceSettings" WHERE "matcoreEnabled" AND NOT "metadataEnabled")
      THEN RAISE EXCEPTION 'MatCore capability requires metadata fields'; END IF;
  END IF;
END
$metadata_workspace_validation$;

DO $review_exercise_validation$
BEGIN
  IF to_regclass('public."communityReviewExerciseEvents"') IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM (
        SELECT "itemId", "userId", "datasetExerciseRevisionId" FROM "communityReviewResponses"
        UNION ALL
        SELECT "itemId", "userId", "datasetExerciseRevisionId" FROM "communityReviewEvents"
      ) feedback
      JOIN "communityReviewItems" item ON item.id=feedback."itemId"
      JOIN "communityReviewExerciseEvents" exercise ON exercise.id=feedback."datasetExerciseRevisionId"
      WHERE exercise."roundId"<>item."roundId" OR exercise."userId"<>feedback."userId"
    ) THEN RAISE EXCEPTION 'Review feedback pins an exercise outside its round or author'; END IF;
    IF EXISTS (
      SELECT 1 FROM "communityReviewExerciseEvents" exercise
      JOIN "communityReviewRounds" round ON round.id=exercise."roundId"
      WHERE round."datasetExercise" IS NULL
    ) THEN RAISE EXCEPTION 'Dataset exercise has no configured review'; END IF;
  END IF;
END
$review_exercise_validation$;
