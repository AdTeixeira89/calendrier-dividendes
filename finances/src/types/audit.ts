import type { Timestamp } from 'firebase/firestore'

/** `privatize` : donnée passée du partagé au privé — le journal n'en garde aucun détail. */
export type AuditAction = 'create' | 'update' | 'delete' | 'privatize'

/** households/{householdId}/auditLog/{entryId} — journal des modifications (immuable). */
export interface AuditEntry {
  id: string
  householdId: string
  entityType: string
  entityId: string
  action: AuditAction
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  changedFields: string[]
  by: string
  at: Timestamp
}
