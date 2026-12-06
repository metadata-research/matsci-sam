import { currentContentViewer } from "@/lib/content-access"
import { communityMetadataTurtle } from "@/lib/community-metadata"
import { findVocabulary } from "@/app/vocabulary/_data"
import { communityPath } from "@/lib/public-identifiers"

// /metadata/profiles/<vocabulary>.ttl is a community's record fields and the
// dictionary statements that describe them. The profile IRI itself, without
// .ttl, serves the same Turtle to an RDF client and sends a browser to the
// community page that lists the fields.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ document: string }> }
) {
  const { document } = await params
  const turtleDocument = document.endsWith(".ttl")
  const slug = turtleDocument ? document.slice(0, -".ttl".length) : document
  const viewerId = await currentContentViewer()
  const wantsTurtle =
    turtleDocument ||
    /text\/turtle|application\/x-turtle/.test(
      request.headers.get("accept") ?? ""
    )

  if (!wantsTurtle) {
    const vocabulary = await findVocabulary(slug, viewerId)
    if (!vocabulary?.community)
      return new Response("Not found", { status: 404 })
    return Response.redirect(
      new URL(
        communityPath(vocabulary.community.slug) +
          "?view=overview#metadata-fields",
        request.url
      ),
      303
    )
  }

  const turtle = await communityMetadataTurtle(slug, viewerId)
  if (turtle === null) return new Response("Not found", { status: 404 })
  return new Response(turtle, {
    headers: {
      "Cache-Control": "private, no-store",
      Vary: "Cookie, Accept",
      "Content-Type": "text/turtle; charset=utf-8"
    }
  })
}
