import { z } from "zod"

// Providers receive draft-07 JSON Schema, the format zod-to-json-schema
// produced before the Zod 4 migration.
export const toJsonSchema = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { target: "draft-7" })
