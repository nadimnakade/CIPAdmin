import { registerHooks } from 'node:module'

// Vite resolves extensionless TypeScript imports. Give Node's built-in TS
// runner the same resolution for these focused source-module tests.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try { return nextResolve(specifier, context) }
    catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.')) throw error
      return nextResolve(`${specifier}.ts`, context)
    }
  },
})
