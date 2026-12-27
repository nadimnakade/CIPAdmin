import assert from 'node:assert/strict'
import { sha256, runWithTimeout, withCleanup } from '../server/workerRuntime.ts'

assert.equal(sha256(new TextEncoder().encode('pdf')), 'c35b21d6ca39aa7cc3b79a705d989f1a6e88b99ab43988d74048799e3db926a3')
await assert.rejects(runWithTimeout(new Promise(resolve => setTimeout(resolve, 30)), 5), /timed out/)
let cleaned = false
await withCleanup(async () => 'ok', async () => { cleaned = true })
assert.equal(cleaned, true)
console.log('PASS: worker timeout, cleanup and integrity hashing')
