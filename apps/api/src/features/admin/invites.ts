import { desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../../db'
import { AppError } from '../../shared/http.ts'
import { invite } from './admin.schema.ts'
import { generateInviteToken, hashInviteToken, inviteStatus, type InviteStatus } from './invite-rules.ts'

export type InviteSummary = {
  id: string
  label: string | null
  status: InviteStatus
  maxUses: number | null
  usesCount: number
  expiresAt: string | null
  revokedAt: string | null
  createdAt: string
}

export const createInviteInput = z.object({
  label: z.string().trim().max(120).optional(),
  maxUses: z.number().int().min(1).max(10_000).nullable().optional(),
  expiresInHours: z.number().int().min(1).max(8760).nullable().optional(),
})

export type CreateInviteInput = z.infer<typeof createInviteInput>

function toInviteSummary(row: typeof invite.$inferSelect, now: Date): InviteSummary {
  return {
    id: row.id,
    label: row.label,
    status: inviteStatus(row, now),
    maxUses: row.maxUses,
    usesCount: row.usesCount,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  }
}

export async function listInvites(db: Db): Promise<InviteSummary[]> {
  const now = new Date()
  const rows = await db.select().from(invite).orderBy(desc(invite.createdAt)).all()
  return rows.map((row) => toInviteSummary(row, now))
}

export async function createInvite(
  db: Db,
  createdBy: string,
  origin: string,
  input: CreateInviteInput,
): Promise<{ invite: InviteSummary; token: string; url: string }> {
  const now = new Date()
  const id = crypto.randomUUID()
  const token = generateInviteToken()
  const tokenHash = await hashInviteToken(token)
  const label = input.label && input.label.length > 0 ? input.label : null
  const maxUses = input.maxUses ?? null
  const expiresAt =
    input.expiresInHours != null ? new Date(now.getTime() + input.expiresInHours * 3600 * 1000) : null

  const row: typeof invite.$inferSelect = {
    id,
    tokenHash,
    label,
    maxUses,
    usesCount: 0,
    expiresAt,
    revokedAt: null,
    createdBy,
    createdAt: now,
  }

  await db.insert(invite).values(row)

  return {
    invite: toInviteSummary(row, now),
    token,
    url: `${origin}/sign-up?invite=${encodeURIComponent(token)}`,
  }
}

export async function revokeInvite(db: Db, inviteId: string): Promise<{ id: string; revokedAt: string }> {
  const existing = await db.select().from(invite).where(eq(invite.id, inviteId)).get()
  if (!existing) throw new AppError('invite_not_found', 404)

  const revokedAt = existing.revokedAt ?? new Date()
  if (!existing.revokedAt) {
    await db.update(invite).set({ revokedAt }).where(eq(invite.id, inviteId))
  }

  return { id: existing.id, revokedAt: revokedAt.toISOString() }
}
