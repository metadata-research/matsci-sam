"use client"

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { useCommittedTermDraftPayload } from "./use-committed-term-draft-payload"
import {
  ReferenceCitations,
  ReferenceStatus,
  ReferenceTools,
  useTermReferenceWorkspace,
  selectedModelReferenceIds,
  selectedRevisionReferences,
  type DraftReferenceSelection
} from "./chebi-reference-panel"
import { useForm, useWatch } from "react-hook-form"
import {
  ModelReferenceEvidence,
  modelPromptEvidenceSummary
} from "./model-reference-evidence"
import { ModelDraftingStatus } from "./model-drafting-status"
import {
  ModelPromptInputs,
  type ModelPromptInputItem
} from "./model-prompt-inputs"
import {
  DefinitionAssistantSelector,
  useDefinitionAssistant
} from "./definition-assistant-selector"
import { referenceLookups } from "./term-reference-workspace"
import {
  ContributionFiles,
  ContributionFilesReview,
  selectedFilePublications,
  type DraftContributionFile
} from "./contribution-files"
import type { SourceContextSelection } from "@/lib/source-document-types"
import {
  SourceInputEvidence,
  type SourceContextPreview
} from "./source-document-context"
import { OntologyContextPanel } from "@/components/ontology-context-panel"
import {
  AddDefinitionWorkspace,
  DefinitionToolbox,
  toolLabel,
  toolPanelId,
  type DefinitionView,
  type DefinitionTool
} from "./add-definition-workspace"
import { ContributionWorkspace } from "./contribution-workspace"
import {
  usePresentedView,
  useViewPreference
} from "@/components/interface-view"
import type { ReferenceProvider } from "@/lib/reference-types"
import { zodResolver } from "@hookform/resolvers/zod"
import {
  CircleAlertIcon,
  CircleCheckIcon,
  PlusCircleIcon,
  SendIcon,
  SparklesIcon,
  Undo2Icon,
  XIcon
} from "lucide-react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import { CommunityWorkReturnLink } from "@/components/community-work-return-link"
import { TermAutocomplete } from "@/components/term-autocomplete"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle
} from "@/components/ui/card"
import { cn } from "@/lib/utils"
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage
} from "@/components/ui/form"
import { FieldSet, FieldLegend } from "@/components/ui/field"
import { Textarea } from "@/components/ui/textarea"
import { DefineTerm, DefineTermSchema } from "@/lib/schemas/terms"
import { trpc } from "@/trpc/client"
import type { RouterOutput } from "@/trpc/trpc-helpers"
import {
  DEFINITION_MAX_LENGTH,
  EXAMPLE_MAX_LENGTH,
  TERM_MAX_LENGTH
} from "@/lib/input-limits"
import { definitionPath, termPath } from "@/lib/public-identifiers"
import { loginToast } from "@/components/login-toast"
import {
  type MutationActivityCallbacks,
  useMutationActivity
} from "@/components/use-mutation-activity"
import {
  emptyTermDraftPayload,
  type TermDraftEditorState,
  type TermDraftPayload
} from "@/lib/term-draft-types"
import { compactTermDraftPayload } from "@/lib/term-draft-persistence"
import { ImportEvidenceEditor } from "./import-evidence-editor"
import type { ImportEvidence } from "@/lib/import-draft-types"
import {
  DraftSaveStatus,
  useTermDraft,
  type SavedTermDraft,
  type TermDraftController
} from "./term-draft-controller"
import {
  withCommunityWorkReturn,
  type WorkReturnLink
} from "@/lib/community-work-return"

function TermGuidance({
  normalizedTerm,
  isLoading,
  existingTerm,
  otherMatches,
  targetVocabulary
}: {
  normalizedTerm: string
  isLoading: boolean
  existingTerm?: {
    slug: string
    vocabularySlug: string
    vocabularyTitle: string
  }
  otherMatches: { vocabularySlug: string; vocabularyTitle: string }[]
  targetVocabulary?: { slug: string; title: string }
}) {
  if (!normalizedTerm) return <>Enter a new vocabulary term.</>

  if (isLoading) return <>Checking the vocabulary…</>

  if (existingTerm)
    return (
      <span className="inline-flex items-start gap-1.5">
        <CircleCheckIcon
          className="mt-0.5 size-3.5 shrink-0 text-primary"
          aria-hidden
        />
        <span>
          This term already exists in {existingTerm.vocabularyTitle}.{" "}
          <Link
            href={termPath(existingTerm.slug, existingTerm.vocabularySlug)}
            className="font-medium text-primary underline"
          >
            Open it
          </Link>{" "}
          to suggest an alternative, propose a replacement, comment, or add an
          example.
        </span>
      </span>
    )

  if (otherMatches.length > 0 && targetVocabulary)
    return (
      <span className="inline-flex items-start gap-1.5">
        <PlusCircleIcon
          className="mt-0.5 size-3.5 shrink-0 text-primary"
          aria-hidden
        />
        <span>
          This label exists in{" "}
          {otherMatches.map((match) => match.vocabularyTitle).join(", ")}. A
          term published here will be a separate concept in{" "}
          {targetVocabulary.title}.
        </span>
      </span>
    )

  return (
    <span className="inline-flex items-start gap-1.5">
      <PlusCircleIcon
        className="mt-0.5 size-3.5 shrink-0 text-primary"
        aria-hidden
      />
      New term. Publishing creates a concept in{" "}
      {targetVocabulary?.title ?? "the selected vocabulary"}.
    </span>
  )
}

export type PublishedDefinition = RouterOutput["definitions"]["create"]

type Step = "confirm" | "write" | "review"
type WritingSnapshot = {
  definition: string
  references: DraftReferenceSelection[]
}
type ModelDraft = RouterOutput["aiAssist"]["suggestNewTerm"] & {
  term: string
  contextKey: string
  baseline: WritingSnapshot
  promptInputs: ModelPromptInputItem[]
}
type UndoPoint = WritingSnapshot & {
  kind: "source" | "model"
  appliedDraft: ModelDraft | null
  label: string
}
type ConfirmedTerm = {
  term: string
  vocabularySlug?: string
  vocabularyTitle?: string
}

const copySelections = (selections: DraftReferenceSelection[]) =>
  selections.map((selection) => ({
    ...selection,
    citedReferenceIds: [...selection.citedReferenceIds],
    modelReferenceIds: [...selection.modelReferenceIds]
  }))

type DefinitionFormProps = {
  reusableExamples?: ReadonlyArray<{
    id: number
    originalDefinitionNumber: number
    exampleNumber: number
    text: string
    author: { name: string | null } | null
  }>
  initialTerm?: string
  /** Explicit destination for a new term; inherited actions keep their source. */
  vocabularySlug?: string
  initialDefinition?: string
  lockedTerm?: string
  surveyStepId?: number
  expectedInstructions?: string | null
  derivedFromRevisionId?: number
  replacesDefinitionId?: number
  onPublished?: (published: PublishedDefinition) => void
  onBusyChange?: (busy: boolean) => void
  draftId?: string
  ownerId?: number
  reviewOnLoad?: boolean
  setupReturnTo?: string
  draftReturn?: WorkReturnLink
  onDraftController?: (controller: TermDraftController | null) => void
} & MutationActivityCallbacks

/** A new inherited action gets its own editor, receipt and model state. */
export function DefinitionForm(props: DefinitionFormProps) {
  if (props.lockedTerm === undefined && props.ownerId)
    return <SavedNewTermForm {...props} ownerId={props.ownerId} />
  return (
    <DefinitionFormOwner
      key={JSON.stringify([
        props.vocabularySlug ?? null,
        props.lockedTerm ?? null,
        props.surveyStepId ?? null,
        props.derivedFromRevisionId ?? null,
        props.replacesDefinitionId ?? null
      ])}
      {...props}
    />
  )
}

function SavedNewTermForm(props: DefinitionFormProps & { ownerId: number }) {
  const router = useRouter()
  const [restoration, setRestoration] = useState(0)
  const draft = useTermDraft({
    draftId: props.draftId,
    ownerId: props.ownerId,
    initialPayload: {
      ...emptyTermDraftPayload(props.vocabularySlug ?? null),
      term: props.initialTerm ?? "",
      definition: props.initialDefinition ?? ""
    },
    onRestore: () => setRestoration((value) => value + 1),
    onSaved: (saved) => {
      // Native history preserves the mounted editor and all unsaved controls.
      if (window.location.pathname !== "/add") return
      const url = new URL(window.location.href)
      url.searchParams.set("draftId", saved.id)
      window.history.replaceState(
        window.history.state,
        "",
        `${url.pathname}${url.search}${url.hash}`
      )
    }
  })
  const onDraftController = props.onDraftController
  useEffect(() => {
    onDraftController?.(draft)
    return () => onDraftController?.(null)
  }, [onDraftController, draft])
  if (draft.loading || draft.loadError)
    return <DraftSaveStatus draft={draft} returnLink={props.draftReturn} />
  const published = draft.record?.publication
  if (published)
    return (
      <div className="space-y-3">
        <p>This draft has already been published.</p>
        <Button asChild>
          <Link
            href={definitionPath(
              published.term.slug,
              published.definition.definitionNumber,
              published.term.vocabularySlug
            )}
          >
            View published term
          </Link>
        </Button>
        <CommunityWorkReturnLink
          href={props.draftReturn?.href ?? "/profile/drafts"}
          className="ml-3 underline"
        >
          {props.draftReturn?.label ?? "My drafts"}
        </CommunityWorkReturnLink>
      </div>
    )
  return (
    <div className="flex flex-col gap-3">
      <DraftSaveStatus draft={draft} returnLink={props.draftReturn} />
      {draft.record?.importBatchId ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
          <span>This term belongs to a private import.</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={draft.publishing}
            onClick={async () => {
              try {
                await draft.flush()
                router.push(
                  withCommunityWorkReturn(
                    `/profile/drafts/imports/${draft.record!.importBatchId}`,
                    props.draftReturn?.href
                  )
                )
              } catch {
                /* The draft save status offers recovery without losing writing. */
              }
            }}
          >
            Save and return to import
          </Button>
        </div>
      ) : null}
      {props.setupReturnTo && (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={draft.publishing}
          onClick={async () => {
            try {
              const saved = await draft.flush()
              const target = new URL(
                props.setupReturnTo!,
                window.location.origin
              )
              if (saved) target.searchParams.set("draftId", saved.id)
              router.push(`${target.pathname}${target.search}`)
            } catch {
              /* The save status explains why navigation paused. */
            }
          }}
        >
          Return to guided setup
        </Button>
      )}
      <DefinitionFormOwner
        key={restoration}
        {...props}
        initialTerm={draft.payload.term}
        initialDefinition={draft.payload.definition}
        vocabularySlug={draft.payload.vocabularySlug ?? props.vocabularySlug}
        savedDraft={
          draft.record?.payload
            ? (draft.record as SavedTermDraft & { payload: TermDraftPayload })
            : undefined
        }
        draftController={draft}
      />
    </div>
  )
}

/** Shared contribution flow. Inherited actions retain their source/study semantics. */
const DefinitionFormOwner = ({
  initialTerm = "",
  vocabularySlug,
  initialDefinition = "",
  lockedTerm,
  surveyStepId,
  expectedInstructions,
  derivedFromRevisionId,
  replacesDefinitionId,
  reusableExamples,
  onPublished,
  onBusyChange,
  onMutationStart,
  onMutationEnd,
  savedDraft,
  draftController,
  reviewOnLoad,
  draftReturn
}: DefinitionFormProps & {
  savedDraft?: SavedTermDraft & { payload: TermDraftPayload }
  draftController?: TermDraftController
}) => {
  const router = useRouter()
  const isAdd = lockedTerm === undefined
  const [pinnedVocabulary, setPinnedVocabulary] = useState(vocabularySlug)
  const explicitVocabularySlug = isAdd
    ? (pinnedVocabulary ?? vocabularySlug)
    : undefined
  const saved = savedDraft?.payload.editorState
  // Only a restored draft needs draft-scoped vocabulary access. Adding the ID
  // returned by the first autosave changes the query key, clears the loaded
  // destination and can disable/move Confirm term during a pointer click.
  // Explicit restoration remounts this editor and captures the restored ID.
  const [restoredDraftId] = useState(savedDraft?.id)
  const [importEvidence, setImportEvidence] = useState<
    ImportEvidence | undefined
  >(savedDraft?.payload.importEvidence)
  const importBatchId = savedDraft?.importBatchId
  const savedConfirmationMatches =
    !saved?.confirmed ||
    (saved.confirmed.term.trim().toLowerCase() ===
      initialTerm.trim().toLowerCase() &&
      saved.confirmed.vocabularySlug === explicitVocabularySlug)
  const [restoringReferences, setRestoringReferences] = useState(!!savedDraft)
  const [reusedExampleId, setReusedExampleId] = useState<number>()
  const reusedExample = reusableExamples?.find(
    (example) => example.id === reusedExampleId
  )
  // Only Add offers Simple and Advanced. Other actions keep their full editor.
  const viewPreference = useViewPreference()
  const view: DefinitionView = isAdd ? viewPreference.view : "simple"
  const setView = viewPreference.setView
  const simpleAdd = isAdd && view === "simple"
  // An inherited action follows the page or study that opened it.
  const presented = usePresentedView()
  const simpleLocked = !isAdd && presented === "simple"
  const simple = simpleAdd || simpleLocked
  const [activeTool, setActiveTool] = useState<DefinitionTool | null>(null)
  const [exampleOpen, setExampleOpen] = useState(
    saved?.exampleOpen ?? !!savedDraft?.payload.initialExample
  )
  const [files, setFiles] = useState<DraftContributionFile[]>(
    () =>
      savedDraft?.payload.files.flatMap((selection) => {
        const file = savedDraft.files.find(
          (item) => item.id === selection.fileId
        )
        return file ? [{ ...file, publish: selection.publish }] : []
      }) ?? []
  )
  const [unavailableFiles, setUnavailableFiles] = useState(
    () =>
      savedDraft?.payload.files.filter(
        (selection) =>
          !savedDraft.files.some((file) => file.id === selection.fileId)
      ) ?? []
  )
  const [sourceSelections, setSourceSelections] = useState<
    SourceContextSelection[]
  >(savedDraft?.payload.sources ?? [])
  const [sourcePreviews, setSourcePreviews] = useState<
    Record<string, SourceContextPreview>
  >({})
  const updateSourcePreview = useCallback((preview: SourceContextPreview) => {
    setSourcePreviews((current) =>
      JSON.stringify(current[preview.fileId]) === JSON.stringify(preview)
        ? current
        : { ...current, [preview.fileId]: preview }
    )
  }, [])
  const [filesBusy, setFilesBusy] = useState(false)
  const assistant = useDefinitionAssistant({
    enabled: lockedTerm === undefined,
    initialProfile: saved?.assistantProfile
  })
  const [submittedAssistant, setSubmittedAssistant] = useState<
    string | undefined
  >(saved?.preview?.assistantLabel)
  const modelContextRef = useRef<HTMLDivElement>(null)
  const activity = useMutationActivity({
    onBusyChange,
    onMutationStart,
    onMutationEnd
  })
  const term = lockedTerm ?? initialTerm
  const acceptsInitialExample =
    derivedFromRevisionId === undefined &&
    (lockedTerm === undefined ||
      replacesDefinitionId !== undefined ||
      surveyStepId !== undefined)
  const form = useForm<DefineTerm>({
    resolver: zodResolver(DefineTermSchema),
    defaultValues: {
      term,
      definition: initialDefinition,
      initialExample: savedDraft?.payload.initialExample ?? ""
    }
  })
  const [step, setStep] = useState<Step>(
    !savedConfirmationMatches
      ? "confirm"
      : saved?.step === "review"
        ? "write"
        : (saved?.step ?? (lockedTerm === undefined ? "confirm" : "write"))
  )
  const [confirmed, setConfirmed] = useState<ConfirmedTerm | null>(
    saved?.confirmed ?? (lockedTerm === undefined ? null : { term: lockedTerm })
  )
  const [entryKey, setEntryKey] = useState(0)
  const [references, setReferences] = useState<DraftReferenceSelection[]>(
    saved?.references ?? []
  )
  const [preview, setPreview] = useState<ModelDraft | null>(
    (saved?.preview as unknown as ModelDraft) ?? null
  )
  const [appliedDraft, setAppliedDraft] = useState<ModelDraft | null>(
    (saved?.appliedDraft as unknown as ModelDraft) ?? null
  )
  const [assistantOpen, setAssistantOpen] = useState(
    saved?.assistantOpen ?? !!saved?.preview
  )
  const [includeDefinition, setIncludeDefinition] = useState(
    saved?.includeDefinition ?? true
  )
  const [includeExample, setIncludeExample] = useState(
    saved?.includeExample ?? false
  )
  const [submittedInputs, setSubmittedInputs] = useState<
    ModelPromptInputItem[]
  >(saved?.preview?.promptInputs ?? [])
  const [undo, setUndo] = useState<UndoPoint | null>(
    (saved?.undo as unknown as UndoPoint) ?? null
  )
  const clearSourceUndo = () =>
    setUndo((current) => (current?.kind === "source" ? null : current))
  const [reworkIntent, setReworkIntent] = useState<"draft" | "term" | null>(
    !savedConfirmationMatches && saved?.appliedDraft ? "term" : null
  )
  const [notice, setNotice] = useState("")
  const [contextOpen, setContextOpen] = useState(false)
  const [provider, setProvider] = useState<ReferenceProvider>("chebi")
  const editorRef = useRef<HTMLTextAreaElement | null>(null)
  const exampleRef = useRef<HTMLTextAreaElement | null>(null)
  const assistantRef = useRef<HTMLDivElement | null>(null)
  const helpButtonRef = useRef<HTMLButtonElement | null>(null)
  const attachButtonRef = useRef<HTMLButtonElement | null>(null)
  const toolboxId = useId()
  const helperId = useId()
  const referencesId = useId()
  const reworkRef = useRef<HTMLDivElement | null>(null)
  const headingRef = useRef<HTMLHeadingElement | null>(null)
  const mounted = useRef(true)
  const generation = useRef(0)
  const modelRequest = useRef<{
    generation: number
    contextKey: string
    baseline: WritingSnapshot
    promptInputs: ModelPromptInputItem[]
  } | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      generation.current += 1
    }
  }, [])

  const {
    data: vocabularyContext,
    isLoading: termsAreLoading,
    error: vocabularyError,
    refetch: refetchVocabulary
  } = trpc.terms.list.useQuery(
    explicitVocabularySlug
      ? {
          vocabularySlug: explicitVocabularySlug,
          ...(restoredDraftId ? { draftId: restoredDraftId } : {})
        }
      : undefined,
    { enabled: lockedTerm === undefined }
  )
  const terms = vocabularyContext?.terms
  const targetVocabulary = vocabularyContext?.targetVocabulary
  const termValue = useWatch({
    control: form.control,
    name: "term",
    defaultValue: term
  })
  const definitionValue = useWatch({
    control: form.control,
    name: "definition",
    defaultValue: initialDefinition
  })
  const exampleValue =
    useWatch({
      control: form.control,
      name: "initialExample",
      defaultValue: savedDraft?.payload.initialExample ?? ""
    }) ?? ""
  const normalizedTerm = termValue.trim().toLowerCase()
  const matchingTerms = useMemo(
    () =>
      (terms ?? []).filter(
        (item) => item.value.trim().toLowerCase() === normalizedTerm
      ),
    [terms, normalizedTerm]
  )
  const existingTerm = matchingTerms.find(
    (item) => item.vocabularySlug === targetVocabulary?.slug
  )
  const otherMatches = useMemo(
    () =>
      Array.from(
        new Map(
          matchingTerms
            .filter((item) => item.vocabularySlug !== targetVocabulary?.slug)
            .map((item) => [item.vocabularySlug, item])
        ).values()
      ),
    [matchingTerms, targetVocabulary?.slug]
  )
  const contextKey = confirmed
    ? [
        confirmed.term.trim().toLowerCase(),
        confirmed.vocabularySlug ?? "inherited",
        surveyStepId ?? "",
        derivedFromRevisionId ?? "",
        replacesDefinitionId ?? ""
      ].join(":")
    : "unconfirmed"
  const workspace = useTermReferenceWorkspace({
    term: confirmed?.term ?? "",
    contextKey,
    enabled: confirmed !== null,
    // Simple shows no references, so the lookup waits for Advanced.
    autoStart: !simple && !restoringReferences,
    restoreSaved: restoringReferences,
    selection: references,
    onSelectionChange: setReferences,
    onSelectionEdit: clearSourceUndo
  })
  const destinationChanged =
    lockedTerm === undefined &&
    confirmed !== null &&
    targetVocabulary !== undefined &&
    confirmed.vocabularySlug !== targetVocabulary.slug

  const mutation = trpc.definitions.create.useMutation({
    onSuccess: (published) => {
      if (onPublished) return onPublished(published)
      router.push(
        definitionPath(
          published.term.slug,
          published.definition.definitionNumber,
          published.term.vocabularySlug
        )
      )
    },
    onSettled: activity.end
  })
  const discardAiDraft = trpc.aiAssist.discard.useMutation({
    onSettled: activity.end
  })
  const suggestAiDraft = trpc.aiAssist.suggestNewTerm.useMutation({
    onSuccess: (suggestion, variables) => {
      const request = modelRequest.current
      if (
        !mounted.current ||
        !request ||
        request.generation !== generation.current
      )
        return
      const promptInputs: ModelPromptInputItem[] = [
        ...(suggestion.requestInputs.definition
          ? [
              {
                id: "definition",
                label: "Definition draft",
                text: suggestion.requestInputs.definition,
                included: true
              }
            ]
          : []),
        ...(suggestion.requestInputs.example
          ? [
              {
                id: "example",
                label: "Example of use",
                text: suggestion.requestInputs.example,
                included: true
              }
            ]
          : []),
        ...suggestion.referenceInputs.map((reference) => ({
          id: reference.referenceId,
          label:
            request.promptInputs.find(
              (item) => item.id === reference.referenceId
            )?.label ?? `${reference.source}: ${reference.term}`,
          text: reference.definition,
          included: true
        })),
        ...(suggestion.sourceInputs ?? []).map((source) => ({
          id: `source:${source.fileId}`,
          label: `Source: ${source.title}`,
          text: source.text,
          included: true
        }))
      ]
      setSubmittedInputs(promptInputs)
      setSubmittedAssistant(suggestion.assistantLabel)
      setPreview({
        ...suggestion,
        term: variables.term.trim().toLowerCase(),
        contextKey: request.contextKey,
        baseline: request.baseline,
        promptInputs
      })
    },
    onError: (error) => {
      if (error.data?.code === "UNAUTHORIZED")
        loginToast("prompt a language model to draft a new-term definition")
    },
    onSettled: activity.end
  })
  const busy =
    !!draftController?.publishing ||
    filesBusy ||
    activity.busy ||
    mutation.isPending ||
    suggestAiDraft.isPending ||
    discardAiDraft.isPending
  const appliedMatches = !appliedDraft || appliedDraft.contextKey === contextKey
  const canUseModel =
    lockedTerm === undefined && !appliedDraft && !destinationChanged

  const draftPayload: TermDraftPayload | null = draftController
    ? compactTermDraftPayload({
        ...draftController.payload,
        term: termValue,
        definition: definitionValue,
        initialExample: exampleValue,
        vocabularySlug:
          explicitVocabularySlug ?? targetVocabulary?.slug ?? null,
        references: selectedRevisionReferences(
          references,
          confirmed?.term ?? termValue
        ),
        files: [
          ...files.map((file) => ({ fileId: file.id, publish: file.publish })),
          ...unavailableFiles
        ],
        sources: sourceSelections,
        ...(importEvidence ? { importEvidence } : {}),
        aiSuggestionId: appliedDraft?.suggestionId ?? null,
        editorState: {
          step,
          confirmed,
          references,
          preview,
          appliedDraft,
          undo,
          includeDefinition,
          includeExample,
          exampleOpen,
          assistantOpen,
          assistantProfile: assistant.profile
        } as unknown as TermDraftEditorState
      })
    : null
  const serializedDraft = JSON.stringify(draftPayload)
  const savePayload = draftController?.setPayload
  useCommittedTermDraftPayload(serializedDraft, savePayload)

  const reviewedRestoration = useRef(false)
  useEffect(() => {
    if (
      (!reviewOnLoad && saved?.step !== "review") ||
      reviewedRestoration.current ||
      termsAreLoading ||
      !targetVocabulary
    )
      return
    let active = true
    void form
      .trigger(["term", "definition", "initialExample"])
      .then((valid) => {
        if (!active) return
        reviewedRestoration.current = true
        if (
          !valid ||
          existingTerm ||
          preview ||
          vocabularyError ||
          !savedConfirmationMatches
        ) {
          setNotice(
            "Review your saved writing and vocabulary before publishing."
          )
          return
        }
        setConfirmed({
          term: form.getValues("term").trim(),
          vocabularySlug: targetVocabulary.slug,
          vocabularyTitle: targetVocabulary.title
        })
        setStep("review")
      })
    return () => {
      active = false
    }
  }, [
    reviewOnLoad,
    saved?.step,
    termsAreLoading,
    targetVocabulary,
    existingTerm,
    preview,
    vocabularyError,
    form,
    savedConfirmationMatches
  ])

  const modelReferenceItems: ModelPromptInputItem[] = (
    ["chebi", "wolfram"] as const
  ).flatMap((sourceProvider) =>
    referenceLookups(workspace.providers[sourceProvider]).flatMap(
      (lookup, index) =>
        lookup.references
          .filter((reference) =>
            references.some(
              (selection) =>
                selection.lookupId === lookup.lookupId &&
                selection.modelReferenceIds.includes(reference.id)
            )
          )
          .map((reference) => ({
            id: reference.id,
            label: `${reference.source}: ${reference.term}${sourceProvider === "wolfram" ? ` · lookup ${index + 1}` : ` · release ${reference.version}`}`,
            text: reference.definition,
            included: true,
            onIncludedChange: (included: boolean) =>
              workspace.changeSelection(
                sourceProvider,
                reference.id,
                "modelReferenceIds",
                included
              )
          }))
    )
  )
  const modelSourceItems: ModelPromptInputItem[] = sourceSelections.map(
    (selection) => ({
      id: `source:${selection.fileId}`,
      label: `Source: ${sourcePreviews[selection.fileId]?.title ?? files.find((file) => file.id === selection.fileId)?.title ?? "attached source"}`,
      text: sourcePreviews[selection.fileId]?.text ?? "",
      included: true,
      onClear: () =>
        setSourceSelections((current) =>
          current.filter((item) => item.fileId !== selection.fileId)
        )
    })
  )
  const sourcesNotReady = sourceSelections.some(
    (selection) => !sourcePreviews[selection.fileId]?.ready
  )
  const optionalPromptInputs: ModelPromptInputItem[] = [
    {
      id: "definition",
      label: "Definition draft",
      text: definitionValue.trim(),
      included: includeDefinition,
      onIncludedChange: setIncludeDefinition
    },
    ...(acceptsInitialExample
      ? [
          {
            id: "example",
            label: "Example of use",
            text: exampleValue.trim(),
            included: includeExample,
            onIncludedChange: setIncludeExample
          }
        ]
      : []),
    ...modelReferenceItems,
    ...modelSourceItems
  ]
  const sourcesTooLong =
    [...modelReferenceItems, ...modelSourceItems].reduce(
      (size, item) => size + item.text.length,
      0
    ) > 24000
  const hasCitations = references.some(
    (selection) => selection.citedReferenceIds.length > 0
  )
  const clearOptionalInputs = () => {
    clearSourceUndo()
    setIncludeDefinition(false)
    setIncludeExample(false)
    setSourceSelections([])
    setReferences((current) =>
      current.map((selection) => ({ ...selection, modelReferenceIds: [] }))
    )
  }
  const focusExample = () => {
    setExampleOpen(true)
    requestAnimationFrame(() => {
      exampleRef.current?.focus()
      exampleRef.current?.scrollIntoView({ block: "nearest" })
    })
  }

  const focusEditor = (start?: number, end?: number) => {
    requestAnimationFrame(() => {
      const editor = editorRef.current
      editor?.focus()
      if (editor && start !== undefined)
        editor.setSelectionRange(start, end ?? start)
      editor?.scrollIntoView({ block: "nearest" })
    })
  }
  const focusHeading = () =>
    requestAnimationFrame(() => {
      headingRef.current?.focus()
      headingRef.current?.scrollIntoView({ block: "nearest" })
    })
  const snapshot = (): WritingSnapshot => ({
    definition: form.getValues("definition"),
    references: copySelections(references)
  })
  const restoreSelections = (saved: DraftReferenceSelection[]) => {
    // Passive arrivals keep their receipt. Undo restores choices for receipts that existed before the edit.
    setReferences((current) =>
      current.map(
        (selection) =>
          saved.find((item) => item.lookupId === selection.lookupId) ??
          selection
      )
    )
  }
  const restoreWriting = (saved: WritingSnapshot) => {
    form.setValue("definition", saved.definition, {
      shouldDirty: true,
      shouldValidate: false
    })
    // An empty working draft is valid here. Validate when entering Review.
    form.clearErrors("definition")
    restoreSelections(saved.references)
  }
  const discardThen = (draft: ModelDraft, next: () => void) => {
    if (busy) return
    const requestGeneration = generation.current
    activity.start()
    discardAiDraft.mutate(
      { suggestionId: draft.suggestionId },
      {
        onSuccess: () => {
          if (mounted.current && requestGeneration === generation.current)
            next()
        }
      }
    )
  }
  const confirmTerm = async () => {
    if (
      busy ||
      termsAreLoading ||
      existingTerm ||
      !targetVocabulary ||
      vocabularyError
    )
      return
    if (!(await form.trigger("term"))) return
    const next = {
      term: termValue.trim(),
      vocabularySlug: targetVocabulary.slug,
      vocabularyTitle: targetVocabulary.title
    }
    // An imported draft can already have sources before its first editor
    // confirmation. Keep those bindings when its saved term is unchanged.
    const previousScope =
      confirmed ??
      (savedDraft
        ? {
            term: savedDraft.payload.term,
            vocabularySlug: savedDraft.payload.vocabularySlug
          }
        : null)
    const changed =
      !previousScope ||
      previousScope.term.trim().toLowerCase() !== next.term.toLowerCase() ||
      previousScope.vocabularySlug !== next.vocabularySlug
    if (changed) {
      if (appliedDraft || preview) return
      generation.current += 1
      setReferences([])
      setFiles([])
      setSourceSelections([])
      setSourcePreviews({})
      setUndo(null)
      setRestoringReferences(false)
      setNotice(
        confirmed
          ? "Term updated. Your writing is preserved. Source and file choices have been cleared."
          : ""
      )
    }
    form.setValue("term", next.term)
    setPinnedVocabulary(next.vocabularySlug)
    setConfirmed(next)
    setStep("write")
    setContextOpen(false)
    setProvider("chebi")
    focusEditor()
  }
  const editTerm = () => {
    if (busy || assistantOpen) return
    if (appliedDraft) {
      setReworkIntent("term")
      requestAnimationFrame(() => {
        reworkRef.current?.focus()
        reworkRef.current?.scrollIntoView({ block: "nearest" })
      })
      return
    }
    setStep("confirm")
    setContextOpen(false)
    focusHeading()
  }
  const returnToEarlierWriting = () => {
    if (!appliedDraft) return
    const intent = reworkIntent
    discardThen(appliedDraft, () => {
      restoreWriting(appliedDraft.baseline)
      setAppliedDraft(null)
      setPreview(null)
      setUndo(null)
      setReworkIntent(null)
      setAssistantOpen(false)
      setNotice(
        "Restored your writing from before the model draft was applied."
      )
      if (intent === "term") {
        setStep("confirm")
        setContextOpen(false)
        focusHeading()
      } else {
        setStep("write")
        focusEditor()
      }
    })
  }
  const undoChange = () => {
    if (!undo || busy || assistantOpen) return
    const saved = undo
    const restore = () => {
      restoreWriting(saved)
      workspace.clearNotices()
      setAppliedDraft(saved.appliedDraft)
      setUndo(null)
      setAssistantOpen(false)
      setContextOpen(false)
      setNotice("Previous writing and attribution restored.")
      focusEditor()
    }
    if (
      appliedDraft &&
      appliedDraft.suggestionId !== saved.appliedDraft?.suggestionId
    )
      discardThen(appliedDraft, restore)
    else restore()
  }
  const addReference = (text: string) => {
    if (busy || assistantOpen || step !== "write") return false
    const before = snapshot()
    const next = before.definition.trim()
      ? `${before.definition}\n\n${text}`
      : text
    if (next.length > DEFINITION_MAX_LENGTH) return false
    setUndo({
      ...before,
      kind: "source",
      appliedDraft,
      label: "Undo source insertion"
    })
    form.setValue("definition", next, {
      shouldDirty: true,
      shouldValidate: true
    })
    setContextOpen(false)
    setNotice(
      "Source text added and its citation attached. You can remove the citation during review."
    )
    focusEditor(next.length - text.length, next.length)
    return true
  }
  const requestModelDraft = () => {
    if (
      !confirmed ||
      !canUseModel ||
      !assistant.available ||
      busy ||
      preview ||
      sourcesTooLong ||
      sourcesNotReady
    )
      return
    const promptInputs = optionalPromptInputs
      .filter((item) => item.included && item.text.trim())
      .map(({ id, label, text, included }) => ({ id, label, text, included }))
    setSubmittedInputs(promptInputs)
    setSubmittedAssistant(assistant.label)
    modelRequest.current = {
      generation: generation.current,
      contextKey,
      baseline: snapshot(),
      promptInputs
    }
    setAssistantOpen(true)
    setActiveTool("assistant")
    setContextOpen(false)
    setNotice("")
    requestAnimationFrame(() => {
      assistantRef.current?.focus()
      assistantRef.current?.scrollIntoView({ block: "nearest" })
    })
    activity.start()
    suggestAiDraft.mutate({
      assistantProfile: assistant.profile,
      term: confirmed.term,
      context: includeDefinition
        ? form.getValues("definition") || undefined
        : undefined,
      example:
        includeExample && acceptsInitialExample
          ? form.getValues("initialExample") || undefined
          : undefined,
      referenceIds: selectedModelReferenceIds(references, confirmed.term),
      sources: sourceSelections,
      expectedVocabularySlug: confirmed.vocabularySlug,
      vocabularySlug: explicitVocabularySlug
    })
  }
  const usePreview = () => {
    if (!preview || preview.contextKey !== contextKey || busy) return
    discardAiDraft.reset()
    const beforeApply = snapshot()
    setUndo({
      ...beforeApply,
      kind: "model",
      appliedDraft,
      label: "Undo model draft"
    })
    form.setValue("definition", preview.definition, {
      shouldDirty: true,
      shouldTouch: true,
      shouldValidate: true
    })
    setAppliedDraft({ ...preview, baseline: beforeApply })
    setPreview(null)
    setAssistantOpen(false)
    if (simpleAdd) setActiveTool(null)
    setContextOpen(false)
    setReferences((current) =>
      current.map((selection) => ({ ...selection, citedReferenceIds: [] }))
    )
    setNotice(
      !simpleAdd
        ? "Model draft applied. Earlier draft citations were cleared. You can attach relevant citations during review. Model attribution stays with this contribution."
        : hasCitations
          ? "Model draft applied. Earlier citations were cleared. Undo restores them, and Advanced can add citations. Model attribution stays with this contribution."
          : "Model draft applied. Model attribution stays with this contribution."
    )
    focusEditor(0, preview.definition.length)
  }
  const keepWriting = () => {
    const close = () => {
      setPreview(null)
      setAssistantOpen(false)
      suggestAiDraft.reset()
      setContextOpen(false)
      focusEditor()
    }
    if (preview) discardThen(preview, close)
    else if (!busy) close()
  }
  const reviewDefinition = async () => {
    if (
      busy ||
      !confirmed ||
      assistantOpen ||
      !appliedMatches ||
      destinationChanged
    )
      return
    if (
      confirmed.term.trim().toLowerCase() !==
      form.getValues("term").trim().toLowerCase()
    ) {
      setStep("confirm")
      setNotice("Confirm the changed term before reviewing this draft.")
      return
    }
    if (!(await form.trigger(["term", "definition", "initialExample"]))) return
    setStep("review")
    setContextOpen(false)
    setNotice("")
    focusHeading()
  }
  const publish = form.handleSubmit(async (data) => {
    if (
      step !== "review" ||
      busy ||
      !confirmed ||
      !appliedMatches ||
      destinationChanged ||
      preview
    )
      return
    if (
      confirmed.term.trim().toLowerCase() !== data.term.trim().toLowerCase()
    ) {
      setStep("confirm")
      setNotice("Confirm the changed term before publishing this draft.")
      return
    }
    activity.start()
    if (draftController && draftPayload) {
      draftController.setPayload({
        ...draftPayload,
        ...data,
        term: confirmed.term
      })
      try {
        if (importBatchId) {
          await draftController.flush()
          router.push(
            withCommunityWorkReturn(
              `/profile/drafts/imports/${importBatchId}?review=${draftController.record?.id ?? savedDraft?.id ?? ""}`,
              draftReturn?.href
            )
          )
          return
        }
        const published = await draftController.publish()
        if (onPublished) onPublished(published)
        else
          router.push(
            definitionPath(
              published.term.slug,
              published.definition.definitionNumber,
              published.term.vocabularySlug
            )
          )
      } catch {
        // Keep the editor and its writing mounted; the shared status offers retry.
      } finally {
        activity.end()
      }
      return
    }
    mutation.mutate({
      ...data,
      term: confirmed.term,
      surveyStepId,
      expectedInstructions,
      derivedFromRevisionId,
      replacesDefinitionId,
      reusedExampleId,
      expectedVocabularySlug:
        lockedTerm === undefined ? confirmed.vocabularySlug : undefined,
      vocabularySlug: explicitVocabularySlug,
      references: selectedRevisionReferences(references, confirmed.term),
      attachments: isAdd ? selectedFilePublications(files) : undefined,
      aiSuggestionId: appliedDraft?.suggestionId
    })
  })
  const openTool = (nextProvider: ReferenceProvider) => {
    // In Add, the reference definitions are the references column, which
    // Advanced already shows.
    if (isAdd && nextProvider === "wolfram") setActiveTool("wolfram")
    setProvider(nextProvider)
    setContextOpen(true)
  }
  const openAssistantContext = () => {
    setActiveTool("assistant")
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        modelContextRef.current?.focus()
        modelContextRef.current?.scrollIntoView({ block: "nearest" })
      })
    )
  }
  const context = confirmed ? (
    <ReferenceTools
      workspace={workspace}
      provider={provider}
      disabled={busy}
      canAdd={step === "write" && !assistantOpen}
      onAdd={addReference}
      allowModelInputs={step === "write" && canUseModel && !assistantOpen}
      onModelInputAdded={() => {
        setContextOpen(false)
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            modelContextRef.current?.focus()
            modelContextRef.current?.scrollIntoView({ block: "nearest" })
          })
        )
      }}
      onBack={() => setContextOpen(false)}
      onProviderChange={setProvider}
    />
  ) : undefined
  const assistantControls =
    lockedTerm === undefined ? (
      <ModelPromptInputs
        embedded={isAdd}
        focusRef={modelContextRef}
        assistantControls={
          <div className="flex min-w-0 flex-col gap-4">
            <DefinitionAssistantSelector
              assistant={assistant}
              disabled={busy || assistantOpen || !!appliedDraft}
            />
            {isAdd && (
              <FieldSet className="gap-2">
                <FieldLegend variant="label">Optional context</FieldLegend>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={includeDefinition}
                    disabled={busy || assistantOpen || !!appliedDraft}
                    onChange={(event) => {
                      clearSourceUndo()
                      setIncludeDefinition(event.target.checked)
                    }}
                  />
                  Use my definition draft
                </label>
                {acceptsInitialExample && (
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={includeExample}
                      disabled={busy || assistantOpen || !!appliedDraft}
                      onChange={(event) => {
                        clearSourceUndo()
                        setIncludeExample(event.target.checked)
                      }}
                    />
                    Use my example
                  </label>
                )}
              </FieldSet>
            )}
          </div>
        }
        assistantLabel={appliedDraft?.assistantLabel ?? submittedAssistant}
        term={confirmed?.term.trim().toLowerCase() ?? normalizedTerm}
        items={
          assistantOpen
            ? submittedInputs
            : appliedDraft
              ? appliedDraft.promptInputs
              : optionalPromptInputs
        }
        submitted={assistantOpen || !!appliedDraft}
        disabled={busy || assistantOpen || !!appliedDraft}
        onClearOptional={clearOptionalInputs}
      >
        {!assistantOpen && !appliedDraft && (
          <>
            {sourcesNotReady && (
              <p role="status" className="text-sm text-muted-foreground">
                Check the selected source text and review any OCR before
                requesting a suggestion. You can remove a source from assistant
                context in Add file or text.
              </p>
            )}
            {sourcesTooLong && (
              <p role="alert" className="text-sm text-destructive">
                The selected sources exceed the model input limit. Remove a
                source before requesting a suggestion.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={
                  busy ||
                  !canUseModel ||
                  !assistant.available ||
                  sourcesTooLong ||
                  sourcesNotReady
                }
                onClick={requestModelDraft}
              >
                <SparklesIcon aria-hidden />
                Suggest a definition
              </Button>
            </div>
          </>
        )}
      </ModelPromptInputs>
    ) : null
  const modelPreview = assistantOpen ? (
    <Card
      ref={assistantRef}
      tabIndex={-1}
      role="region"
      aria-label="Model draft preview"
      className="min-w-0"
    >
      <CardHeader>
        <CardTitle role="heading" aria-level={3}>
          Model suggestion
        </CardTitle>
        <CardDescription>
          {!simpleAdd
            ? "You can keep editing. Choosing Use this draft replaces the text currently in your editor and clears earlier citations. Undo restores both."
            : hasCitations
              ? "Use this draft replaces your writing and clears earlier citations. Undo restores both."
              : "Use this draft replaces your writing. Undo restores it."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
        {suggestAiDraft.isPending ? (
          <ModelDraftingStatus
            key={suggestAiDraft.submittedAt}
            startedAt={suggestAiDraft.submittedAt}
          />
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {preview
              ? "Suggestion ready for review."
              : "A suggestion could not be created."}
          </p>
        )}
        <label htmlFor="new-term-model-preview" className="text-sm font-medium">
          Proposed definition
        </label>
        <Textarea
          id="new-term-model-preview"
          readOnly
          aria-busy={suggestAiDraft.isPending}
          value={preview?.definition ?? ""}
          placeholder="The suggestion will appear here."
          className="h-40 max-h-80 resize-y field-sizing-fixed"
        />
        <div className="flex min-h-16 flex-col gap-2">
          {preview && (
            <>
              <p className="text-xs text-muted-foreground">
                Drafted by {preview.assistantLabel}.
                {(!simpleAdd || !!preview.sourceInputs?.length) &&
                  ` ${modelPromptEvidenceSummary(preview.referenceCount, preview.sourceInputs?.length)}`}
              </p>
              {!simpleAdd && (
                <ModelReferenceEvidence inputs={preview.referenceInputs} />
              )}
              <SourceInputEvidence inputs={preview.sourceInputs ?? []} />
            </>
          )}
          {suggestAiDraft.error && (
            <p role="alert" className="text-sm text-destructive">
              {suggestAiDraft.error.message}
            </p>
          )}
          {discardAiDraft.error && (
            <p role="alert" className="text-sm text-destructive">
              The suggestion could not be dismissed. Your writing is unchanged.{" "}
              {discardAiDraft.error.message}
            </p>
          )}
        </div>
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2">
        <Button
          type="button"
          disabled={busy || !preview || preview.contextKey !== contextKey}
          onClick={usePreview}
        >
          Use this draft
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={keepWriting}
        >
          Keep my writing
        </Button>
        {suggestAiDraft.error && !preview && (
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={requestModelDraft}
          >
            Retry
          </Button>
        )}
      </CardFooter>
    </Card>
  ) : null

  // Simple names what a request sends, from the same inputs the request uses.
  const requestParts = [
    "the term",
    includeDefinition && definitionValue.trim() && "your definition draft",
    includeExample &&
      acceptsInitialExample &&
      exampleValue.trim() &&
      "your example",
    modelReferenceItems.length > 0 &&
      `${modelReferenceItems.length} ${modelReferenceItems.length === 1 ? "reference" : "references"} chosen in Advanced`,
    modelSourceItems.length > 0 &&
      `${modelSourceItems.length} selected ${modelSourceItems.length === 1 ? "document source" : "document sources"}`
  ].filter((part): part is string => typeof part === "string" && part !== "")
  const requestSummary =
    requestParts.length > 1
      ? `${requestParts.slice(0, -1).join(", ")} and ${requestParts.at(-1)}`
      : requestParts[0]
  const helperOpen =
    simpleAdd &&
    (assistantOpen || (activeTool === "assistant" && !appliedDraft))
  const simpleAssistant = (
    <section
      id={helperId}
      aria-label="Help me write with AI"
      className="flex min-w-0 flex-col gap-3 rounded-lg border p-4"
    >
      {!assistantOpen && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <p className="min-w-0 flex-1 text-sm text-muted-foreground">
              {assistant.catalog.isPending
                ? "Loading assistants…"
                : `Sends ${requestSummary} to ${assistant.label}.`}
            </p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setActiveTool(null)
                requestAnimationFrame(() => helpButtonRef.current?.focus())
              }}
            >
              <XIcon aria-hidden />
              Close
            </Button>
          </div>
          {assistant.selected && !assistant.available && (
            <p role="alert" className="text-sm text-destructive">
              {assistant.selected.reason}
            </p>
          )}
          {assistant.catalog.isError && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 text-sm"
            >
              Assistant availability could not be loaded.
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || assistant.catalog.isFetching}
                onClick={() => void assistant.catalog.refetch()}
              >
                Retry
              </Button>
            </div>
          )}
          {sourcesNotReady && (
            <p role="status" className="text-sm text-muted-foreground">
              Check the selected source text and review any OCR before
              requesting a suggestion.
            </p>
          )}
          {sourcesTooLong && (
            <p role="alert" className="text-sm text-destructive">
              The selected sources exceed the model input limit. Select fewer
              passages or remove a source before requesting a suggestion.
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={
              busy ||
              !canUseModel ||
              !assistant.available ||
              sourcesTooLong ||
              sourcesNotReady
            }
            onClick={requestModelDraft}
          >
            <SparklesIcon aria-hidden />
            Suggest a definition
          </Button>
        </>
      )}
      {modelPreview}
    </section>
  )

  const publishLabel = importBatchId
    ? "Save and review import"
    : derivedFromRevisionId
      ? "Publish alternative"
      : replacesDefinitionId
        ? "Publish replacement proposal"
        : surveyStepId !== undefined
          ? "Publish new definition"
          : "Publish new term"

  const editorContent = (
    <Card className="py-0">
      <CardContent className="p-4 sm:p-6">
        <div className="flex flex-col gap-5">
          {isAdd && (
            <div
              role="region"
              aria-label="Contribution destination"
              className="flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-md bg-muted/60 px-3 py-2 text-sm"
            >
              <span className="text-muted-foreground">Vocabulary</span>
              <strong className="break-words font-medium">
                {targetVocabulary?.title ?? "Loading vocabulary…"}
              </strong>
            </div>
          )}
          <ol
            aria-label="Contribution progress"
            className="flex flex-wrap gap-x-4 gap-y-2 border-b pb-4 text-sm"
          >
            {(
              [
                ["confirm", "Confirm term"],
                ["write", "Write definition"],
                ["review", "Review and publish"]
              ] as const
            ).map(([value, label], index) => (
              <li
                key={value}
                aria-current={step === value ? "step" : undefined}
                className={
                  step === value
                    ? "font-semibold text-foreground"
                    : "text-muted-foreground"
                }
              >
                {index + 1}. {label}
              </li>
            ))}
          </ol>

          {confirmed && step !== "confirm" && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-medium">{confirmed.term}</p>
                <p className="text-xs text-muted-foreground">
                  {confirmed.vocabularyTitle ??
                    "Term fixed by this contribution"}
                  {replacesDefinitionId
                    ? " · Replacement proposal"
                    : derivedFromRevisionId
                      ? " · Suggested alternative"
                      : surveyStepId !== undefined
                        ? " · Study contribution"
                        : ""}
                </p>
              </div>
              {lockedTerm === undefined && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy || assistantOpen}
                  onClick={editTerm}
                >
                  Edit term
                </Button>
              )}
            </div>
          )}

          {destinationChanged && step !== "confirm" && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 p-3 text-sm"
            >
              Your destination vocabulary has changed. Confirm the term in the
              current vocabulary before continuing.
              <Button
                type="button"
                variant="link"
                disabled={busy || assistantOpen}
                onClick={editTerm}
              >
                Review term
              </Button>
            </div>
          )}
          {reworkIntent && appliedDraft && (
            <div
              ref={reworkRef}
              tabIndex={-1}
              role="alert"
              className="flex flex-col gap-3 rounded-md border border-ai/30 bg-ai/5 p-4"
            >
              <p className="text-sm">
                This writing includes an applied model draft. Keep this
                contribution, or return to your earlier writing
                {reworkIntent === "term"
                  ? " before changing the term."
                  : " before requesting a new draft."}{" "}
                Your edits to the model draft will be removed only if you choose
                to return.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={returnToEarlierWriting}
                >
                  Return to my earlier writing
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setReworkIntent(null)}
                >
                  Keep this contribution
                </Button>
              </div>
            </div>
          )}
          {discardAiDraft.error && !assistantOpen && (
            <p role="alert" className="text-sm text-destructive">
              The model draft could not be discarded. Your writing and
              attribution are unchanged. {discardAiDraft.error.message}
            </p>
          )}

          {step === "confirm" ? (
            <section className="flex flex-col gap-4" aria-label="Confirm term">
              <h2
                ref={headingRef}
                tabIndex={-1}
                className="text-lg font-semibold"
              >
                Confirm your term
              </h2>
              <FormField
                control={form.control}
                name="term"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Term</FormLabel>
                    <FormControl>
                      <TermAutocomplete
                        key={entryKey}
                        defaultValue={field.value}
                        onValueChange={field.onChange}
                        options={terms ?? []}
                        placeholder="Start typing a materials science term…"
                        maxLength={TERM_MAX_LENGTH}
                        disabled={busy}
                      />
                    </FormControl>
                    <FormDescription aria-live="polite">
                      <TermGuidance
                        normalizedTerm={normalizedTerm}
                        isLoading={termsAreLoading}
                        existingTerm={existingTerm}
                        otherMatches={otherMatches}
                        targetVocabulary={targetVocabulary}
                      />
                    </FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {vocabularyError && (
                <div role="alert" className="text-sm text-destructive">
                  The destination vocabulary could not be loaded.
                  <Button
                    type="button"
                    variant="link"
                    onClick={() => void refetchVocabulary()}
                  >
                    Retry
                  </Button>
                  {draftController && (
                    <Button
                      type="button"
                      variant="link"
                      onClick={async () => {
                        try {
                          const record = await draftController.flush()
                          if (record) router.push(`/setup?draftId=${record.id}`)
                        } catch {
                          /* Preserve writing until it can be saved. */
                        }
                      }}
                    >
                      Choose another vocabulary
                    </Button>
                  )}
                </div>
              )}
              {vocabularyError && draftController && (
                <FormField
                  control={form.control}
                  name="definition"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Saved definition</FormLabel>
                      <FormControl>
                        <Textarea
                          {...field}
                          rows={7}
                          maxLength={DEFINITION_MAX_LENGTH}
                        />
                      </FormControl>
                      <FormDescription>
                        Your private writing remains editable while you choose a
                        destination.
                      </FormDescription>
                    </FormItem>
                  )}
                />
              )}
              {!simpleAdd && (
                <p className="text-sm text-muted-foreground">
                  Confirmation opens the editor and searches the reference
                  ontologies. No source is cited or sent to a model
                  automatically.
                </p>
              )}
              {confirmed && definitionValue.trim() && (
                <p className="text-sm text-muted-foreground">
                  Your earlier writing will be kept. Changing the term clears
                  its source choices.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={
                    busy ||
                    termsAreLoading ||
                    !normalizedTerm ||
                    !!existingTerm ||
                    !targetVocabulary ||
                    !!vocabularyError
                  }
                  onClick={() => void confirmTerm()}
                >
                  {simpleAdd
                    ? "Confirm term"
                    : "Confirm term and find references"}
                </Button>
                {confirmed && (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      form.setValue("term", confirmed.term)
                      setEntryKey((value) => value + 1)
                      setStep("write")
                      focusEditor()
                    }}
                  >
                    Cancel term edit
                  </Button>
                )}
              </div>
            </section>
          ) : (
            <>
              {!isAdd && !simpleLocked && (
                <ReferenceStatus
                  workspace={workspace}
                  onOpen={openTool}
                  disabled={busy || assistantOpen}
                />
              )}
              {importEvidence ? (
                <ImportEvidenceEditor
                  value={importEvidence}
                  onChange={setImportEvidence}
                  files={files}
                  disabled={busy || assistantOpen}
                />
              ) : null}
              <ContributionWorkspace
                context={
                  isAdd || assistantOpen || simpleLocked ? undefined : context
                }
                contextOpen={isAdd || simpleLocked ? false : contextOpen}
                onContextOpenChange={setContextOpen}
                contextTitle={
                  provider === "chebi" ? "Reference lookup" : "Wolfram lookup"
                }
              >
                {step === "write" ? (
                  <section
                    className="flex flex-col gap-4"
                    aria-label="Write definition"
                  >
                    <h2
                      ref={headingRef}
                      tabIndex={-1}
                      className="text-lg font-semibold"
                    >
                      Write your definition
                    </h2>
                    {isAdd && !simpleAdd && (
                      <a
                        href={`#${referencesId}`}
                        className="w-fit text-sm text-primary underline underline-offset-4 @min-[40rem]/add:hidden"
                      >
                        View reference definitions <span aria-hidden>↓</span>
                      </a>
                    )}
                    <div className="@container">
                      <div
                        className={cn(
                          "grid min-w-0 items-start gap-4",
                          !isAdd && assistantOpen && "@min-[48rem]:grid-cols-2"
                        )}
                      >
                        <div className="flex min-w-0 flex-col gap-4">
                          <FormField
                            control={form.control}
                            name="definition"
                            render={({ field }) => (
                              <FormItem>
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <FormLabel>Definition</FormLabel>
                                  {!isAdd &&
                                    lockedTerm === undefined &&
                                    !includeDefinition &&
                                    definitionValue.trim() &&
                                    !appliedDraft && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        disabled={busy || assistantOpen}
                                        onClick={() =>
                                          setIncludeDefinition(true)
                                        }
                                      >
                                        Include my draft in assistant context
                                      </Button>
                                    )}
                                </div>
                                {!isAdd && (
                                  <FormDescription>
                                    Describe what it is, then what sets it
                                    apart.
                                  </FormDescription>
                                )}
                                <FormControl>
                                  <Textarea
                                    {...field}
                                    placeholder="Describe what this term means in the context where you use it."
                                    onChange={(event) => {
                                      clearSourceUndo()
                                      field.onChange(event)
                                      if (form.formState.errors.definition)
                                        void form.trigger("definition")
                                    }}
                                    ref={(node) => {
                                      field.ref(node)
                                      editorRef.current = node
                                    }}
                                    className="h-40 max-h-80 resize-y field-sizing-fixed bg-definition dark:bg-definition"
                                    maxLength={DEFINITION_MAX_LENGTH}
                                    disabled={
                                      mutation.isPending ||
                                      discardAiDraft.isPending
                                    }
                                  />
                                </FormControl>
                                <FormMessage />
                              </FormItem>
                            )}
                          />
                          {!!reusableExamples?.length && (
                            <label className="flex flex-col gap-2 text-sm">
                              <span className="font-medium">
                                Reuse an existing example
                              </span>
                              <select
                                className="w-full rounded-md border bg-background p-2"
                                value={reusedExampleId ?? ""}
                                disabled={busy}
                                onChange={(event) =>
                                  setReusedExampleId(
                                    event.target.value
                                      ? Number(event.target.value)
                                      : undefined
                                  )
                                }
                              >
                                <option value="">None</option>
                                {reusableExamples.map((example) => (
                                  <option key={example.id} value={example.id}>
                                    Definition{" "}
                                    {example.originalDefinitionNumber} · Example{" "}
                                    {example.exampleNumber} ·{" "}
                                    {example.author?.name ??
                                      "Contributor Unrecorded"}
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}
                          {reusedExample && (
                            <p className="whitespace-pre-wrap break-words border-l-2 pl-3 text-sm">
                              {reusedExample.text}
                            </p>
                          )}
                          {isAdd && acceptsInitialExample && (
                            <Button
                              type="button"
                              variant="link"
                              className="self-start px-0"
                              aria-expanded={exampleOpen}
                              onClick={() => setExampleOpen((open) => !open)}
                            >
                              {exampleOpen ? "Hide example" : "Add an example"}
                            </Button>
                          )}
                          {acceptsInitialExample && (!isAdd || exampleOpen) && (
                            <FormField
                              control={form.control}
                              name="initialExample"
                              render={({ field }) => (
                                <FormItem>
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <FormLabel>
                                      Example of use (optional)
                                    </FormLabel>
                                    {!isAdd &&
                                      lockedTerm === undefined &&
                                      !appliedDraft &&
                                      (includeExample && exampleValue.trim() ? (
                                        <span className="text-xs text-muted-foreground">
                                          Included in assistant context
                                        </span>
                                      ) : (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="ghost"
                                          disabled={
                                            busy ||
                                            assistantOpen ||
                                            !exampleValue.trim()
                                          }
                                          onClick={() =>
                                            setIncludeExample(true)
                                          }
                                        >
                                          Include in assistant context
                                        </Button>
                                      ))}
                                  </div>
                                  <FormDescription>
                                    Show how this term is used. The example is
                                    published separately and credited to you.
                                  </FormDescription>
                                  <FormControl>
                                    <Textarea
                                      {...field}
                                      ref={(node) => {
                                        field.ref(node)
                                        exampleRef.current = node
                                      }}
                                      className="h-24 max-h-48 resize-y field-sizing-fixed"
                                      maxLength={EXAMPLE_MAX_LENGTH}
                                      disabled={
                                        mutation.isPending ||
                                        discardAiDraft.isPending
                                      }
                                      placeholder="A sentence or short scenario that illustrates the meaning."
                                    />
                                  </FormControl>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          )}
                          {!isAdd && assistantControls}
                          {simpleAdd && (
                            <div className="flex flex-wrap gap-2">
                              <Button
                                ref={attachButtonRef}
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={assistantOpen}
                                aria-expanded={activeTool === "files"}
                                aria-controls={toolPanelId(toolboxId, "files")}
                                onClick={() =>
                                  setActiveTool(
                                    activeTool === "files" ? null : "files"
                                  )
                                }
                              >
                                {toolLabel("files", "simple")}
                              </Button>
                              <Button
                                ref={helpButtonRef}
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={assistantOpen || !!appliedDraft}
                                aria-expanded={helperOpen}
                                aria-controls={helperId}
                                onClick={() =>
                                  setActiveTool(
                                    activeTool === "assistant"
                                      ? null
                                      : "assistant"
                                  )
                                }
                              >
                                Help me write with AI
                              </Button>
                            </div>
                          )}
                          {helperOpen && simpleAssistant}
                          {isAdd && files.length > 0 && (
                            <p
                              role="status"
                              className="text-sm text-muted-foreground"
                            >
                              {files.length}{" "}
                              {files.length === 1
                                ? "file attached"
                                : "files attached"}
                              . Choose which files to publish during review.
                            </p>
                          )}
                          {!assistantOpen && (
                            <>
                              {lockedTerm === undefined && (
                                <div className="flex flex-col gap-2">
                                  {appliedDraft ? (
                                    <>
                                      <p className="text-xs text-muted-foreground">
                                        Model draft applied from{" "}
                                        {appliedDraft.assistantLabel}.{" "}
                                        {(!simpleAdd ||
                                          !!appliedDraft.sourceInputs
                                            ?.length) &&
                                          `${modelPromptEvidenceSummary(
                                            appliedDraft.referenceCount,
                                            appliedDraft.sourceInputs?.length
                                          )} `}
                                        Model attribution is retained as you
                                        edit.
                                      </p>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        disabled={busy || assistantOpen}
                                        onClick={() => {
                                          setReworkIntent("draft")
                                          requestAnimationFrame(() => {
                                            reworkRef.current?.focus()
                                            reworkRef.current?.scrollIntoView({
                                              block: "nearest"
                                            })
                                          })
                                        }}
                                      >
                                        Rework from my earlier writing
                                      </Button>
                                    </>
                                  ) : null}
                                </div>
                              )}
                              {undo && (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  disabled={busy || assistantOpen}
                                  onClick={undoChange}
                                >
                                  <Undo2Icon aria-hidden />
                                  {undo.label}
                                </Button>
                              )}
                              {notice && (
                                <p
                                  role="status"
                                  className="text-sm text-muted-foreground"
                                >
                                  {notice}
                                </p>
                              )}
                              <Button
                                type="button"
                                disabled={
                                  busy ||
                                  assistantOpen ||
                                  !definitionValue.trim() ||
                                  !appliedMatches ||
                                  destinationChanged
                                }
                                onClick={() => void reviewDefinition()}
                              >
                                Review definition
                              </Button>
                            </>
                          )}
                        </div>
                        {!isAdd && modelPreview}
                      </div>
                    </div>
                  </section>
                ) : (
                  <section
                    className="flex flex-col gap-5"
                    aria-label="Review and publish"
                  >
                    <h2
                      ref={headingRef}
                      tabIndex={-1}
                      className="text-lg font-semibold"
                    >
                      Review your contribution
                    </h2>
                    <div className="flex flex-col gap-2">
                      <p className="font-medium">Definition</p>
                      <p className="rounded-md border bg-definition p-3 whitespace-pre-wrap break-words text-sm leading-relaxed">
                        {definitionValue}
                      </p>
                      <Button
                        type="button"
                        variant="link"
                        className={cn("px-0", isAdd && "self-start")}
                        disabled={busy}
                        onClick={() => {
                          setStep("write")
                          setContextOpen(false)
                          focusEditor()
                        }}
                      >
                        Edit definition
                      </Button>
                    </div>
                    {reusedExample && (
                      <div className="space-y-1 text-sm">
                        <p className="font-medium">
                          Reused from Definition{" "}
                          {reusedExample.originalDefinitionNumber} · Example{" "}
                          {reusedExample.exampleNumber}
                        </p>
                        <p className="whitespace-pre-wrap break-words">
                          {reusedExample.text}
                        </p>
                        <p className="text-muted-foreground">
                          {reusedExample.author?.name
                            ? `Original contributor: ${reusedExample.author.name}`
                            : "Original contributor unrecorded"}
                        </p>
                      </div>
                    )}
                    {acceptsInitialExample &&
                      ((!simple && !reusedExample) || exampleValue.trim()) && (
                        <div className="flex flex-col gap-2">
                          <p className="font-medium">
                            Example of use (optional)
                          </p>
                          <p className="whitespace-pre-wrap break-words text-sm">
                            {exampleValue.trim() || "No example added."}
                          </p>
                          {exampleValue.trim() && (
                            <p className="text-xs text-muted-foreground">
                              Published as your separate example contribution.
                              Model assistance does not rewrite it.
                            </p>
                          )}
                          <Button
                            type="button"
                            variant="link"
                            className={cn("px-0", isAdd && "self-start")}
                            disabled={busy}
                            onClick={() => {
                              setStep("write")
                              setContextOpen(false)
                              focusExample()
                            }}
                          >
                            {exampleValue.trim()
                              ? "Edit example"
                              : "Add an example"}
                          </Button>
                        </div>
                      )}
                    {(!simple || appliedDraft) && (
                      <div className="flex flex-col gap-1 text-sm">
                        <p className="font-medium">Model contribution</p>
                        {appliedDraft && simpleAdd ? (
                          <p className="text-muted-foreground">
                            Drafted with {appliedDraft.assistantLabel}.{" "}
                            {!!appliedDraft.sourceInputs?.length &&
                              `${modelPromptEvidenceSummary(
                                appliedDraft.referenceCount,
                                appliedDraft.sourceInputs.length
                              )} `}
                            Model attribution stays with this contribution.
                          </p>
                        ) : appliedDraft ? (
                          <p className="text-muted-foreground">
                            Drafted with {appliedDraft.assistantLabel}.{" "}
                            {modelPromptEvidenceSummary(
                              appliedDraft.referenceCount,
                              appliedDraft.sourceInputs?.length
                            )}{" "}
                            These model inputs are recorded separately from your
                            citations.
                          </p>
                        ) : (
                          <p className="text-muted-foreground">
                            No model draft is applied to this contribution.
                          </p>
                        )}
                      </div>
                    )}
                    {appliedDraft && !simple && (
                      <>
                        <ModelPromptInputs
                          assistantLabel={appliedDraft.assistantLabel}
                          term={appliedDraft.term}
                          items={appliedDraft.promptInputs}
                          submitted
                        />
                        <ModelReferenceEvidence
                          inputs={appliedDraft.referenceInputs}
                        />
                      </>
                    )}
                    {appliedDraft ? (
                      <SourceInputEvidence
                        inputs={appliedDraft.sourceInputs ?? []}
                      />
                    ) : null}
                    <ReferenceCitations
                      workspace={workspace}
                      disabled={busy}
                      compact={simple}
                      onEmpty={focusHeading}
                    />
                    {isAdd && (
                      <ContributionFilesReview
                        files={files}
                        onFilesChange={setFiles}
                        assistantSourceInputs={appliedDraft?.sourceInputs ?? []}
                        disabled={busy}
                      />
                    )}
                    {mutation.error && (
                      <div
                        role="alert"
                        className="flex items-start gap-2 rounded-md border border-destructive/30 p-3 text-sm"
                      >
                        <CircleAlertIcon
                          className="mt-0.5 size-4 shrink-0 text-destructive"
                          aria-hidden
                        />
                        <div>
                          <p className="font-medium">
                            This definition could not be published.
                          </p>
                          <p>{mutation.error.message}</p>
                          <Button
                            type="button"
                            variant="link"
                            className="px-0"
                            disabled={busy}
                            onClick={() => {
                              setStep("write")
                              setContextOpen(false)
                              focusEditor()
                            }}
                          >
                            Return to writing
                          </Button>
                        </div>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="submit"
                        disabled={
                          busy ||
                          !appliedMatches ||
                          destinationChanged ||
                          !!preview
                        }
                      >
                        <SendIcon aria-hidden />
                        {mutation.isPending ? "Publishing…" : publishLabel}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => {
                          setStep("write")
                          setContextOpen(false)
                          focusEditor()
                        }}
                      >
                        Back to writing
                      </Button>
                    </div>
                  </section>
                )}
              </ContributionWorkspace>
            </>
          )}
        </div>
      </CardContent>
    </Card>
  )

  return (
    <Form {...form}>
      <form
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          if (step === "review") void publish(event)
          else {
            event.preventDefault()
            if (step === "confirm") void confirmTerm()
            else void reviewDefinition()
          }
        }}
        onChange={() => {
          if (mutation.error) mutation.reset()
          if (draftController?.publicationError)
            draftController.clearPublicationError()
        }}
      >
        {unavailableFiles.length > 0 && (
          <div role="alert" className="rounded-md border p-3 text-sm">
            A saved file is unavailable. Your writing is preserved. Attach it
            again or remove its saved selection before publishing.
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-2"
              onClick={() => setUnavailableFiles([])}
            >
              Remove unavailable files
            </Button>
          </div>
        )}
        {isAdd ? (
          <AddDefinitionWorkspace
            view={view}
            onViewChange={setView}
            referencesId={referencesId}
            references={
              confirmed ? (
                <div className="flex min-w-0 flex-col gap-4">
                  <ReferenceTools
                    workspace={workspace}
                    provider="chebi"
                    title="Reference definitions"
                    revealFirst
                    visible={view === "advanced"}
                    disabled={busy}
                    canAdd={step === "write" && !assistantOpen}
                    onAdd={addReference}
                    allowModelInputs={
                      step === "write" && canUseModel && !assistantOpen
                    }
                    onProviderChange={openTool}
                    onModelInputAdded={openAssistantContext}
                  />
                  {restoringReferences ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setRestoringReferences(false)}
                    >
                      Find matches across ontologies
                    </Button>
                  ) : (
                    <OntologyContextPanel
                      term={confirmed.term}
                      variant="contribution"
                      enabled={view === "advanced"}
                      matchesTitle="Matches across ontologies"
                    />
                  )}
                </div>
              ) : (
                <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
                  Confirm your term to see matching terms and ontology context.
                </p>
              )
            }
            tools={
              confirmed ? (
                // Keep unfinished tool inputs when reviewing or cancelling a
                // term edit. A newly confirmed term gets a fresh tool workspace.
                <div key={contextKey} hidden={step !== "write"}>
                  <DefinitionToolbox
                    id={toolboxId}
                    view={view}
                    active={assistantOpen ? "assistant" : activeTool}
                    disabled={assistantOpen}
                    onSelect={(tool) => {
                      setActiveTool(tool)
                      // Closing the Simple file panel returns to its button.
                      if (simpleAdd && tool === null)
                        requestAnimationFrame(() =>
                          attachButtonRef.current?.focus()
                        )
                    }}
                    panels={{
                      wolfram: (
                        <ReferenceTools
                          workspace={workspace}
                          provider="wolfram"
                          embedded
                          visible={
                            !simpleAdd &&
                            step === "write" &&
                            activeTool === "wolfram"
                          }
                          disabled={busy}
                          canAdd={!assistantOpen}
                          onAdd={addReference}
                          allowModelInputs={canUseModel && !assistantOpen}
                          onProviderChange={openTool}
                          onModelInputAdded={openAssistantContext}
                        />
                      ),
                      assistant: simpleAdd ? null : (
                        <div className="flex min-w-0 flex-col gap-4">
                          {assistantControls}
                          {modelPreview}
                        </div>
                      ),
                      citations: (
                        <ReferenceCitations
                          workspace={workspace}
                          disabled={busy}
                        />
                      ),
                      files: confirmed.vocabularySlug ? (
                        <ContributionFiles
                          inline
                          term={confirmed.term}
                          vocabularySlug={confirmed.vocabularySlug}
                          draftId={draftController?.record?.id}
                          explicitVocabulary={Boolean(explicitVocabularySlug)}
                          files={files}
                          onFilesChange={setFiles}
                          sources={sourceSelections}
                          onSourcesChange={setSourceSelections}
                          onSourcePreview={updateSourcePreview}
                          assistantSourceInputs={
                            appliedDraft?.sourceInputs ?? []
                          }
                          contextLimit={Math.max(
                            0,
                            24000 -
                              modelReferenceItems.reduce(
                                (size, item) => size + item.text.length,
                                0
                              )
                          )}
                          disabled={busy || assistantOpen}
                          onBusyChange={setFilesBusy}
                        />
                      ) : null
                    }}
                  />
                </div>
              ) : undefined
            }
          >
            {editorContent}
          </AddDefinitionWorkspace>
        ) : (
          editorContent
        )}
      </form>
    </Form>
  )
}
