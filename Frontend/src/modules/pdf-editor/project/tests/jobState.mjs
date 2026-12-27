import assert from 'node:assert/strict'
import { canDownload, createJob, transitionJob } from '../server/jobState.ts'

const now = new Date('2026-10-14T10:00:00.000Z')
let job = createJob({ id: 'job-1', tenantId: 'tenant-1', actorId: 'user-1', ttlMs: 60_000 }, now)
for (const state of ['scanning', 'processing', 'ready']) job = transitionJob(job, state, now)
assert.equal(canDownload(job, now), true)
assert.throws(() => transitionJob(job, 'processing', now), /Invalid job transition/)
job = transitionJob(job, 'expired', new Date('2026-10-14T10:00:30.000Z'))
assert.equal(canDownload(job, now), false)
assert.throws(() => transitionJob(createJob({ id: 'job-2', tenantId: 't', actorId: 'u', ttlMs: 60_000 }, now), 'ready', now), /Invalid job transition/)
console.log('PASS: document job lifecycle, expiry and download gating')
