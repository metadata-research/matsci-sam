import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { FlaskConicalIcon } from "lucide-react"

export function TermSampleNotice({ note }: { note: string | null }) {
  if (!note) return null
  return (
    <Alert className="my-4" role="note">
      <FlaskConicalIcon aria-hidden />
      <AlertTitle>Sample case</AlertTitle>
      <AlertDescription>
        <p className="whitespace-pre-line">{note}</p>
      </AlertDescription>
    </Alert>
  )
}

export function TermSampleBadge({ note }: { note: string | null }) {
  if (!note) return null
  return <Badge variant="outline">Sample case</Badge>
}
