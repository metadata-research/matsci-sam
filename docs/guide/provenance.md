# Provenance

In the Simple view of a term, **How these definitions developed** lists each
definition, comment, AI suggestion and revision recorded for the term, oldest
first. **Open the provenance page** opens the full record. The provenance page
also has Simple and Advanced views under **View**. Simple shows the timeline.
Advanced adds the contribution graph, a **PROV-O Turtle** download of the graph,
and the sources and AI assistance behind each revision. In Advanced, select a
graph node for details. Use a revision link to open the exact definition text
recorded at that point.

For a revision linked to an accepted model draft, **Graph View** offers a
**Publication** view of the draft, publication activity, and attributed people
or models. A **Reuse** view is available if a later recorded generation used
the published revision. Select the node of the user message to read the submitted
text when it is available. **Full Graph** restores the term history.

A new revision preserves earlier text of the same definition. An alternative
is a separate definition linked to its source revision. A replacement
identifies the candidate it should supersede. The record includes editors,
publication times, and change notes when available.

## People and models

Definitions, examples, and other contributions identify their authors. Names
remain attributed even when a profile is private. The term provenance view
labels votes "A community member". See the
[provenance model](/docs/reference/provenance-model#people-and-models) for voter
visibility in data exports.

A definition based on an applied model draft credits both the contributor and
model, including when the contributor edits the draft before publication.
Model profiles list recorded configurations and definitions attributed directly
to the model.

## References and AI assistance

A published record distinguishes the sources attached as citations from
reference material sent to an assistant.

Expand a revision under **Sources and AI assistance** to see its uploaded and
pasted sources. The citation count includes files, pasted text, lookup references
and declared references cited by the contributor. **Used by assistant** identifies
a source sent with the accepted request. It does not add a citation. The
uploaded and pasted inputs sent to the assistant appear separately from lookup
references.
Open **Text sent to the assistant** to inspect the saved input, or follow the
source link for its text and processing record.

| Evidence                         | Meaning                                                     |
| -------------------------------- | ----------------------------------------------------------- |
| Cited reference                  | A source the contributor attached to the published revision |
| Source supplied to the model     | Material included in the accepted model request             |
| Source reported by the assistant | A link returned in the assistant answer                     |

Select sources for citation separately from links returned by an assistant.
The recorded request lists the submitted inputs. Check those sources and the
facts in the response before publication. Accepted model work retains the
original answer separately from the text published by the contributor.

An uploaded or pasted source used for an accepted suggestion retains the
submitted text and its connection to the original source. The record includes
text extraction, OCR when used, contributor corrections, term checking, and
text selection. Readers can inspect these details from the published source.
See [Files and examples](/docs/files-and-examples#choose-files-for-publication).

Wolfram lookup and Wolfram Agent One have separate roles. The lookup provides
reference material. Agent One drafts definitions when available. See
[References](/docs/references) and [AI assistance](/docs/ai-refinement).

Unused lookups and discarded suggestions remain private. Citations and public
relationships require a separate contribution. Cited lookup references retain
the saved source text and available source information. Declared references
retain the source details supplied by the contributor.

The history covers contributions recorded in MatSci-SAM. Text pasted from an
external AI tool does not automatically record its identity, request or
output history. Copying reference text without attaching a citation does not
establish its source in the published revision. Private lookup and copy records
can show an interaction with a source, but do not prove that its text was used
in the final definition.

## Votes, comments, and examples

Votes and comments identify the displayed revision. A new revision starts a
new vote tally. Vote changes and withdrawals remain in the history. Study
contributions also identify their study context.

An example identifies its contributor and the revision shown when added.
The history of featured examples records who selected each one and when. A
different featured example leaves definition text and votes unchanged. Current
example lists may include contributions added after an earlier definition
revision.

A published example file has its own attribution. A published source file
supports the exact revision to which it was attached. See
[Files and examples](/docs/files-and-examples).

## Metadata history

Open **Usage & metadata** from the Advanced view of the term to inspect
descriptions of its use. Each addition has a scope, author, and date, with
optional source information. Accepted additions become visible to people with
access to the term. Withdrawal removes a current description and keeps its
history under **Metadata history**.

A description attached to one revision stays with that text. A link to a
related concept is a separate contribution with its own evidence and review.
See [Term metadata](/docs/term-metadata).

## Imported records

Some imported records lack editors, change notes, or example authorship and dates.
Earlier comments and votes can have inferred revision associations. A recorded
standing vote may be the earliest available event even if voting began before
that record.

The interface labels these limitations and leaves unknown values empty.
[Metadata access](/docs/metadata-access) lists downloads, and the
[provenance model](/docs/reference/provenance-model) explains their meaning.
