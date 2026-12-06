import { identifierBaseUrl } from "./public-identifiers"

// Identifiers of community record fields. Kept apart from the server module so
// input validation in the browser can recognise them.

const base = () => identifierBaseUrl.replace(/\/+$/, "")

export const communityMetadataProfilePath = (vocabularySlug: string) =>
  `/metadata/profiles/${encodeURIComponent(vocabularySlug)}`
export const communityMetadataProfileIri = (vocabularySlug: string) =>
  `${base()}${communityMetadataProfilePath(vocabularySlug)}`
export const communityMetadataFieldIri = (
  vocabularySlug: string,
  key: string
) => `${communityMetadataProfileIri(vocabularySlug)}#${key}`

const FIELD_IRI =
  /^\/metadata\/profiles\/([A-Za-z0-9][A-Za-z0-9_-]*)#([A-Za-z_][A-Za-z0-9_.-]{0,127})$/

/** The vocabulary and key a community field IRI names, if it has that shape. */
export function parseCommunityMetadataFieldIri(iri: string) {
  const prefix = base()
  if (!iri.startsWith(prefix)) return null
  const match = FIELD_IRI.exec(iri.slice(prefix.length))
  return match ? { vocabularySlug: match[1], key: match[2] } : null
}
