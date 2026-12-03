import type { ProvEdge, ProvNode } from "./provenance"

export type ProvenanceFocus = {
  key: string
  label: string
  nodes: ProvNode[]
  edges: ProvEdge[]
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
  function add(key: string, label: string, selected: ProvEdge[]) {
    const ids = new Set(selected.flatMap((e) => [e.source, e.target]))
    views.push({
      key,
      label,
      nodes: [...ids].map((id) => byId.get(id)!),
      edges: selected
    })
  }

  const modelDrafts = new Set<string>()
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
      modelDrafts.add(node.id)
      generations.add(produced.target)
    }
  }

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
  return views
}
