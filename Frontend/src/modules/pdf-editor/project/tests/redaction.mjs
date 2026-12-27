import assert from 'node:assert/strict'
import { assertExtractionVerification, assertSecureRedactionMode, validateRedactionRect } from '../../redaction.ts'

assert.throws(() => assertSecureRedactionMode('visual-cover'), /visual-only/)
assertSecureRedactionMode('secure-flatten')
validateRedactionRect({ pageIndex: 0, x: 10, y: 10, width: 20, height: 20 }, 100, 100)
assert.throws(() => validateRedactionRect({ pageIndex: 0, x: 90, y: 10, width: 20, height: 20 }, 100, 100))
assert.deepEqual(assertExtractionVerification('secret text', 'other text', 'secret text'), { removed: true })
assert.throws(() => assertExtractionVerification('secret text', 'secret text remains', 'secret text'), /verification failed/)
console.log('PASS: secure-redaction mode guard, geometry validation and extraction verification')
