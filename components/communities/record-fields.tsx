"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { trpc } from "@/trpc/client"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"

const DATATYPES = [
  "decimal",
  "integer",
  "string",
  "dateTime",
  "boolean"
] as const

export type RecordField = {
  id: number
  key: string
  label: string
  description: string | null
  datatype: (typeof DATATYPES)[number]
  unit: string | null
  retiredAt: string | null
}

/**
 * A community's own record fields, such as the columns of its run sheet. A
 * dictionary entry or one definition revision is linked to a field from the
 * entry's Usage & metadata page in the Advanced view.
 */
export function CommunityRecordFields({
  communityId,
  fields,
  turtleHref,
  profileIri,
  canManage
}: {
  communityId: number
  fields: RecordField[]
  turtleHref: string
  profileIri: string
  canManage: boolean
}) {
  const router = useRouter()
  const [key, setKey] = useState("")
  const [label, setLabel] = useState("")
  const [description, setDescription] = useState("")
  const [datatype, setDatatype] = useState<RecordField["datatype"]>("decimal")
  const [unit, setUnit] = useState("")
  const create = trpc.communities.createMetadataField.useMutation({
    onSuccess: () => {
      setKey("")
      setLabel("")
      setDescription("")
      setUnit("")
      router.refresh()
    },
    onError: (error) => toast.error(error.message)
  })
  const retire = trpc.communities.retireMetadataField.useMutation({
    onSuccess: () => router.refresh(),
    onError: (error) => toast.error(error.message)
  })
  const visible = fields.filter((field) => canManage || !field.retiredAt)

  return (
    <section
      id="metadata-fields"
      aria-labelledby="record-fields-heading"
      className="space-y-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="record-fields-heading" className="text-2xl font-semibold">
          Record fields
        </h2>
        <a href={turtleHref} className="font-mono text-xs text-primary">
          Download as Turtle
        </a>
      </div>
      <p className="max-w-3xl text-sm text-muted-foreground">
        The fields this community&apos;s records use, such as the columns of a
        run sheet. Link a dictionary entry or one of its definitions to a field
        from the entry&apos;s Usage &amp; metadata page in the Advanced view.
        Published as <code className="break-all">{profileIri}</code>.
      </p>
      {visible.length ? (
        <ul className="divide-y rounded-lg border">
          {visible.map((field) => (
            <li
              key={field.id}
              id={field.key}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3"
            >
              <code className="font-mono text-sm">{field.key}</code>
              <span>{field.label}</span>
              <span className="text-xs text-muted-foreground">
                {field.datatype}
                {field.unit ? ` · ${field.unit}` : ""}
              </span>
              {field.retiredAt ? (
                <Badge variant="outline">Retired</Badge>
              ) : null}
              {field.description ? (
                <p className="basis-full text-sm text-muted-foreground">
                  {field.description}
                </p>
              ) : null}
              {canManage && !field.retiredAt ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  disabled={retire.isPending}
                  onClick={() => retire.mutate({ fieldId: field.id })}
                >
                  Retire
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          No record fields have been defined yet.
        </p>
      )}
      {canManage ? (
        <form
          className="grid gap-3 rounded-lg border p-4 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault()
            create.mutate({
              communityId,
              key,
              label,
              description,
              datatype,
              unit
            })
          }}
        >
          <h3 className="text-base font-semibold sm:col-span-2">Add a field</h3>
          <div className="space-y-1">
            <Label htmlFor="record-field-key">Name in your records</Label>
            <Input
              id="record-field-key"
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder="hold_start_setpoint_C"
              className="font-mono"
              required
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="record-field-label">Label</Label>
            <Input
              id="record-field-label"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="Hold start setpoint"
              required
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="record-field-datatype">Value type</Label>
            <select
              id="record-field-datatype"
              value={datatype}
              onChange={(event) =>
                setDatatype(event.target.value as RecordField["datatype"])
              }
              className="h-9 w-full rounded-md border bg-background px-3 text-sm"
            >
              {DATATYPES.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="record-field-unit">Unit (UCUM code)</Label>
            <Input
              id="record-field-unit"
              value={unit}
              onChange={(event) => setUnit(event.target.value)}
              placeholder="Cel"
              className="font-mono"
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="record-field-description">Description</Label>
            <Textarea
              id="record-field-description"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              rows={2}
            />
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" disabled={create.isPending}>
              Add field
            </Button>
          </div>
        </form>
      ) : null}
    </section>
  )
}
