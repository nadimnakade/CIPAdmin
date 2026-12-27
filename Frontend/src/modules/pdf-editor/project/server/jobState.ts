export type JobStatus = 'queued' | 'scanning' | 'processing' | 'ready' | 'failed' | 'expired'
export type DocumentJob = {
  id: string
  tenantId: string
  actorId: string
  status: JobStatus
  createdAt: string
  updatedAt: string
  expiresAt: string
  errorCode?: string
}

const transitions: Record<JobStatus, readonly JobStatus[]> = {
  queued: ['scanning', 'failed', 'expired'],
  scanning: ['processing', 'failed', 'expired'],
  processing: ['ready', 'failed', 'expired'],
  ready: ['expired'],
  failed: ['expired'],
  expired: [],
}

export function createJob(input: { id: string; tenantId: string; actorId: string; ttlMs?: number }, now = new Date()): DocumentJob {
  const ttl = input.ttlMs ?? 60 * 60 * 1000
  if (ttl < 60_000 || ttl > 24 * 60 * 60 * 1000) throw new Error('Job TTL is outside the policy.')
  const createdAt = now.toISOString()
  return { id: input.id, tenantId: input.tenantId, actorId: input.actorId, status: 'queued', createdAt, updatedAt: createdAt, expiresAt: new Date(now.getTime() + ttl).toISOString() }
}

export function transitionJob(job: DocumentJob, next: JobStatus, now = new Date(), errorCode?: string): DocumentJob {
  if (!transitions[job.status].includes(next)) throw new Error(`Invalid job transition: ${job.status} -> ${next}.`)
  if (now.toISOString() > job.expiresAt && next !== 'expired') throw new Error('Job has expired.')
  return { ...job, status: next, updatedAt: now.toISOString(), ...(errorCode ? { errorCode } : {}) }
}

export function canDownload(job: DocumentJob, now = new Date()) {
  return job.status === 'ready' && now.toISOString() <= job.expiresAt
}
