import "server-only"

import { z } from "zod"
import { createOneTimeToken, oneTimeTokenExpiry } from "@/lib/auth-tokens"
export { EmailAuthIntentSchema } from "@/lib/email-auth-intent"
export { hashEmailAuthToken } from "@/lib/email-auth-token"

export const EmailAddressSchema = z
  .string()
  .trim()
  .email("Enter a valid email address")
  .max(254)
  .transform((value) => value.toLowerCase())

export const isEmailAuthEnabled = () =>
  process.env.EMAIL_AUTH_ENABLED === "true"

export const isEmailAccountCreationEnabled = () =>
  isEmailAuthEnabled() &&
  process.env.EMAIL_AUTH_ACCOUNT_CREATION_ENABLED === "true"

export const getAuthSiteUrl = () => {
  const raw = process.env.NEXT_PUBLIC_SITE_URL?.trim()
  if (!raw)
    throw new Error(
      "NEXT_PUBLIC_SITE_URL is required for passwordless email authentication"
    )

  const url = new URL(raw)
  const isLocal = url.hostname === "localhost" || url.hostname === "127.0.0.1"
  if (url.protocol !== "https:" && !isLocal)
    throw new Error(
      "NEXT_PUBLIC_SITE_URL must use HTTPS outside local development"
    )

  return url
}

export const createEmailAuthToken = createOneTimeToken

export const getEmailAuthTokenLifetimeMinutes = () => {
  const raw = process.env.EMAIL_AUTH_TOKEN_TTL_MINUTES?.trim() || "15"
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 5 || value > 60)
    throw new Error(
      "EMAIL_AUTH_TOKEN_TTL_MINUTES must be an integer from 5 to 60"
    )
  return value
}

export const emailAuthTokenExpiry = (now = Date.now()) =>
  oneTimeTokenExpiry({
    lifetimeMinutes: getEmailAuthTokenLifetimeMinutes(),
    now
  })

// Domains reserved for documentation and testing (RFC 2606 and RFC 6761).
// Nobody can receive mail there, so a request for one never sends a link.
const reservedEmailDomains = ["example.com", "example.net", "example.org"]
const reservedEmailSuffixes = [".test", ".example", ".invalid", ".localhost"]

export const isUndeliverableEmailDomain = (email: string) => {
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase()
  return (
    reservedEmailDomains.some(
      (reserved) => domain === reserved || domain.endsWith(`.${reserved}`)
    ) ||
    reservedEmailSuffixes.some(
      (suffix) => domain === suffix.slice(1) || domain.endsWith(suffix)
    )
  )
}

const readLimit = (name: string, fallback: number) => {
  const raw = process.env[name]?.trim()
  if (!raw) return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1 || value > 10000)
    throw new Error(`${name} must be an integer from 1 to 10000`)
  return value
}

// Sign-in links one client address may request in an hour. The reverse proxy
// sets X-Real-IP; requests without it share one allowance.
export const getEmailAuthClientHourlyLimit = () =>
  readLimit("EMAIL_AUTH_MAX_LINKS_PER_CLIENT_HOUR", 5)

// Unexpired sign-in links the whole site may hold at once, about 20 in each
// 15-minute link lifetime by default. The count comes from stored links, so it
// holds across restarts and across client addresses.
export const getEmailAuthMaxActiveLinks = () =>
  readLimit("EMAIL_AUTH_MAX_ACTIVE_LINKS", 20)

export const emailAuthClientKey = (headers: Headers) =>
  headers.get("x-real-ip")?.trim() || "unknown"

const clientRequests = new Map<string, number[]>()

// Records a request for a client and reports whether it is within the hourly
// allowance. Kept in memory: the proxy limit is the first line, this is the
// second, and the site-wide limit is the one that survives restarts.
export const takeEmailAuthClientAllowance = (key: string, now = Date.now()) => {
  const windowStart = now - 60 * 60 * 1000
  const recent = (clientRequests.get(key) ?? []).filter((t) => t > windowStart)
  const allowed = recent.length < getEmailAuthClientHourlyLimit()
  if (allowed) recent.push(now)
  if (recent.length) clientRequests.set(key, recent)
  else clientRequests.delete(key)
  if (clientRequests.size > 10000) {
    for (const [stale, times] of clientRequests)
      if (!times.some((t) => t > windowStart)) clientRequests.delete(stale)
  }
  return allowed
}
