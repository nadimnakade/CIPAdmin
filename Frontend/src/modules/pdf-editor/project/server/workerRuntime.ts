import { createHash } from 'node:crypto'

export function sha256(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex')
}

export async function runWithTimeout<T>(task: Promise<T>, timeoutMs: number, message = 'Document processing timed out.') {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeoutMs) }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function withCleanup<T>(task: () => Promise<T>, cleanup: () => Promise<void>) {
  try { return await task() } finally { await cleanup() }
}
