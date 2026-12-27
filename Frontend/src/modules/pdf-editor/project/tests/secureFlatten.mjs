import assert from 'node:assert/strict'
import { secureFlattenPdf } from '../../secureFlatten.ts'

assert.equal(typeof secureFlattenPdf, 'function')
console.log('PASS: secure flatten worker API is available; browser canvas integration is required for raster export')
