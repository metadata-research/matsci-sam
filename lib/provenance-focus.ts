import type { ProvEdge, ProvNode } from "./provenance"

export type ProvenanceFocus = {
  key: string
  label: string
  nodes: ProvNode[]
  edges: ProvEdge[]
  publicationComparison?: {
    activity: string
    draft?: string
    published?: string
  }
}

// Focus views select from the same public graph as Full Graph. Absence of a
// recorded relation leaves that part of the view unavailable.
export function provenanceFocusViews(nodes: ProvNode[], edges: ProvEdge[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const outgoing = new Map<string, ProvEdge[]>()
  const incoming = new Map<string, ProvEdge[]>()
  for (const edge of edges) {
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, [])
    if (!incoming.has(edge.target)) incoming.set(edge.target, [])
    outgoing.get(edge.source)!.push(edge)
    incoming.get(edge.target)!.push(edge)
  }

  const views: ProvenanceFocus[] = []
  function add(
    key: string,
    label: string,
    selected: ProvEdge[],
    labels?: Map<string, string>,
    publicationComparison?: ProvenanceFocus["publicationComparison"]
  ) {
    const ids = new Set(selected.flatMap((e) => [e.source, e.target]))
    views.push({
      key,
      label,
      nodes: [...ids].map((id) => {
        const node = byId.get(id)!
        return labels?.has(id) ? { ...node, label: labels.get(id)! } : node
      }),
      edges: [...new Set(selected)],
      publicationComparison
    })
  }

  const modelDrafts = new Map<string, ProvEdge>()
  const generations = new Set<string>()
  for (const node of nodes) {
    if (node.type !== "entity" || node.publicResource?.specializationOf)
      continue
    const links = outgoing.get(node.id) ?? []
    const produced = links.find((e) => e.rel === "wasGeneratedBy")
    if (
      produced &&
      links.some(
        (e) =>
          e.rel === "wasAttributedTo" && byId.get(e.target)?.type === "software"
      )
    ) {
      modelDrafts.set(node.id, produced)
      generations.add(produced.target)
    }
  }

  // A published draft is identified by its recorded derivation and use at
  // publication. Later requests link to that exact revision, even on a branch.
  type PublishedDraft = {
    publication: ProvEdge
    derivation: ProvEdge
    input: ProvEdge
    generation: ProvEdge
  }
  const published = new Map<string, PublishedDraft[]>()

  for (const revision of nodes) {
    if (!revision.publicResource?.specializationOf) continue
    const links = outgoing.get(revision.id) ?? []
    const produced = links.find((e) => e.rel === "wasGeneratedBy")
    if (!produced) continue
    const publication = outgoing.get(produced.target) ?? []
    const draftInputs = publication.filter(
      (e) => e.rel === "used" && modelDrafts.has(e.target)
    )
    const inputIds = new Set(draftInputs.map((e) => e.target))
    const derivations = links.filter(
      (e) => e.rel === "wasDerivedFrom" && inputIds.has(e.target)
    )
    if (!derivations.length) continue

    published.set(
      revision.id,
      derivations.map((derivation) => ({
        publication: produced,
        derivation,
        input: draftInputs.find((edge) => edge.target === derivation.target)!,
        generation: modelDrafts.get(derivation.target)!
      }))
    )

    add("publication-" + revision.id, "Publication · " + revision.label, [
      produced,
      ...derivations,
      ...draftInputs,
      ...links.filter((e) => e.rel === "wasAttributedTo"),
      ...publication.filter((e) => e.rel === "wasAssociatedWith")
    ])

    const reuse = (incoming.get(revision.id) ?? []).filter(
      (e) => e.rel === "used" && generations.has(e.source)
    )
    if (reuse.length) {
      const prompts = reuse.flatMap((e) =>
        (outgoing.get(e.source) ?? []).filter(
          (input) =>
            input.rel === "used" &&
            input.target.startsWith("ai_contribution_user_prompt_")
        )
      )
      add("reuse-" + revision.id, "Reuse · " + revision.label, [
        ...derivations,
        ...reuse,
        ...prompts
      ])
    }
  }
  function roundEvidence(
    round: PublishedDraft,
    number: number,
    labels: Map<string, string>
  ) {
    const { generation } = round
    const selected = [generation]
    const inputs = (outgoing.get(generation.target) ?? []).filter(
      (edge) => edge.rel === "used"
    )
    const sources = new Set(inputs.map((edge) => edge.target))
    const messages = inputs.filter((edge) =>
      edge.target.startsWith("ai_contribution_user_prompt_")
    )
    const comments = new Set<string>()
    labels.set(generation.target, `Generate draft · round ${number}`)
    labels.set(generation.source, `Model draft · round ${number}`)
    for (const input of inputs) {
      const id = input.target
      if (byId.get(id)?.publicResource?.specializationOf) {
        selected.push(input)
      } else if (id.startsWith("ai_contribution_user_prompt_")) {
        selected.push(input)
        labels.set(id, `User message · round ${number}`)
      } else if (id.startsWith("ai_contribution_feedback_")) {
        const citations = (outgoing.get(id) ?? []).filter(
          (edge) =>
            edge.rel === "references" && edge.target.startsWith("comment_")
        )
        if (!citations.length) continue
        selected.push(input, ...citations)
        labels.set(id, `Revision feedback · round ${number}`)
        for (const citation of citations) {
          comments.add(citation.target)
          labels.set(
            citation.target,
            "Comment " + citation.target.slice("comment_".length)
          )
          selected.push(
            ...(outgoing.get(citation.target) ?? []).filter(
              (edge) =>
                edge.rel === "wasAttributedTo" ||
                (edge.rel === "wasDerivedFrom" && sources.has(edge.target))
            )
          )
        }
      }
    }
    if (comments.size === 1) {
      const [id] = comments
      const comment = byId.get(id)!
      const name = labels.get(id)!.toLowerCase()
      for (const { target } of messages) {
        const message = byId.get(target)?.detail
        if (!message) continue
        if (comment.detail && message.includes(comment.detail)) {
          labels.set(target, `User message · round ${number}\nQuotes ${name}`)
        } else if (message.includes(`#${id}>`)) {
          labels.set(
            target,
            `User message · round ${number}\nCites ${name} by ID`
          )
        }
      }
    }
    return selected
  }

  for (const [revision, outputs] of published) {
    for (const last of outputs) {
      const inputs = outgoing.get(last.generation.target) ?? []
      for (const source of inputs.filter((edge) => edge.rel === "used")) {
        for (const first of published.get(source.target) ?? []) {
          if (
            revision === source.target ||
            first.generation.target === last.generation.target
          )
            continue
          const labels = new Map<string, string>()
          const history = [
            ...roundEvidence(first, 1, labels),
            first.derivation,
            ...roundEvidence(last, 2, labels),
            last.input,
            last.publication,
            ...(outgoing.get(revision) ?? []).filter(
              (edge) => edge.rel === "wasAttributedTo"
            ),
            ...(outgoing.get(last.publication.target) ?? []).filter(
              (edge) => edge.rel === "wasAssociatedWith"
            )
          ]
          // Metadata statements on the published revision, such as the record
          // field it describes, with the person who made each one.
          for (const statement of (incoming.get(revision) ?? []).filter(
            (edge) =>
              edge.rel === "references" && edge.source.startsWith("metadata_")
          )) {
            history.push(
              statement,
              ...(outgoing.get(statement.source) ?? []).filter(
                (edge) => edge.rel === "wasAttributedTo"
              )
            )
            const fieldKey = byId.get(statement.source)?.meta?.fieldKey
            labels.set(
              statement.source,
              fieldKey === "describesMetadataField"
                ? "Metadata statement\nDescribes a record field"
                : "Metadata statement"
            )
          }
          const draft = byId.get(last.input.target)?.detail
          const publishedText = byId.get(revision)?.detail
          if (draft !== undefined && publishedText !== undefined) {
            labels.set(
              last.publication.target,
              draft === publishedText
                ? "Publish model draft verbatim"
                : "Publish edited model draft"
            )
          }
          const intermediate = byId.get(source.target)!
          if (
            intermediate.detail !== undefined &&
            intermediate.detail === byId.get(first.input.target)?.detail
          ) {
            labels.set(
              source.target,
              intermediate.label.replace(/ \(current\)$/, "") +
                "\nFirst draft verbatim"
            )
          }
          const label = `Two-Round History · ${byId.get(source.target)!.label} → ${byId.get(revision)!.label}`
          add(
            `history-${first.derivation.target}-${source.target}-${last.derivation.target}-${revision}`,
            label,
            history,
            labels,
            {
              activity: last.publication.target,
              draft,
              published: publishedText
            }
          )
        }
      }
    }
  }
  return views
}
