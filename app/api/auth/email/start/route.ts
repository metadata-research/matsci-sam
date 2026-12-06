import { db, emailAuthTokensTable, usersTable } from "@yamz/db"
import { and, eq, gt, isNull, lt, sql } from "drizzle-orm"
import { after, NextRequest, NextResponse } from "next/server"
import {
  createEmailAuthToken,
  EmailAddressSchema,
  emailAuthClientKey,
  EmailAuthIntentSchema,
  emailAuthTokenExpiry,
  getAuthSiteUrl,
  getEmailAuthMaxActiveLinks,
  hashEmailAuthToken,
  isEmailAccountCreationEnabled,
  isEmailAuthEnabled,
  isUndeliverableEmailDomain,
  takeEmailAuthClientAllowance
} from "@/lib/email-auth"
import { sendEmailAuthLink } from "@/lib/email"
import { normalizeAuthReturnTo } from "@/lib/auth-return"

export const POST = async (request: NextRequest) => {
  if (!isEmailAuthEnabled()) return new Response("Not found", { status: 404 })

  const expectedOrigin = getAuthSiteUrl().origin
  if (request.headers.get("origin") !== expectedOrigin)
    return new Response("Invalid request origin.", { status: 403 })

  const form = await request.formData()
  const parsed = EmailAddressSchema.safeParse(form.get("email"))
  const parsedIntent = EmailAuthIntentSchema.safeParse(form.get("intent"))
  const returnTo = normalizeAuthReturnTo(form.get("returnTo"))
  // Confirm the requested action without exposing account or delivery status.
  const confirmationUrl = new URL("/register/check-email", getAuthSiteUrl())
  if (parsedIntent.success)
    confirmationUrl.searchParams.set("intent", parsedIntent.data)
  if (returnTo) confirmationUrl.searchParams.set("returnTo", returnTo)
  const genericRedirect = () => NextResponse.redirect(confirmationUrl, 303)
  if (!parsed.success || !parsedIntent.success) return genericRedirect()

  const email = parsed.data
  const allowAccountCreation = parsedIntent.data === "create"
  if (allowAccountCreation && !isEmailAccountCreationEnabled())
    return genericRedirect()
  // Throttled and undeliverable requests get the same confirmation as any
  // other, so the response reveals neither limits nor account status.
  if (isUndeliverableEmailDomain(email)) return genericRedirect()
  if (!takeEmailAuthClientAllowance(emailAuthClientKey(request.headers)))
    return genericRedirect()

  const now = new Date().toISOString()
  await db
    .delete(emailAuthTokensTable)
    .where(lt(emailAuthTokensTable.expiresAt, now))

  const token = createEmailAuthToken()
  const tokenHash = hashEmailAuthToken(token, returnTo)

  const issued = await db.transaction(async (tx) => {
    // Serialize requests for the same normalized address. Without this lock,
    // concurrent requests can both pass the recent-token check and send two
    // links. A hash collision only delays an unrelated address briefly.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${email}, 0))`
    )

    if (!allowAccountCreation) {
      const [existingUser] = await tx
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(
          and(
            sql`lower(${usersTable.email}) = ${email}`,
            eq(usersTable.isAi, false)
          )
        )
        .limit(1)
      if (!existingUser) return false
    }

    const recentThreshold = new Date(Date.now() - 60 * 1000).toISOString()
    const [recent] = await tx
      .select({ tokenHash: emailAuthTokensTable.tokenHash })
      .from(emailAuthTokensTable)
      .where(
        and(
          eq(emailAuthTokensTable.email, email),
          gt(emailAuthTokensTable.createdAt, recentThreshold)
        )
      )
      .limit(1)
    if (recent) return false

    const [active] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(emailAuthTokensTable)
      .where(gt(emailAuthTokensTable.expiresAt, now))
      .limit(1)
    if ((active?.count ?? 0) >= getEmailAuthMaxActiveLinks()) {
      console.error("Passwordless authentication site limit reached")
      return false
    }

    await tx
      .update(emailAuthTokensTable)
      .set({ usedAt: now })
      .where(
        and(
          eq(emailAuthTokensTable.email, email),
          isNull(emailAuthTokensTable.usedAt)
        )
      )
    await tx.insert(emailAuthTokensTable).values({
      tokenHash,
      email,
      allowAccountCreation,
      expiresAt: emailAuthTokenExpiry()
    })
    return true
  })

  if (!issued) return genericRedirect()

  after(async () => {
    try {
      await sendEmailAuthLink({
        email,
        token,
        returnTo,
        intent: parsedIntent.data
      })
    } catch {
      await db
        .delete(emailAuthTokensTable)
        .where(eq(emailAuthTokensTable.tokenHash, tokenHash))
      console.error("Passwordless authentication email delivery failed")
    }
  })

  return genericRedirect()
}
