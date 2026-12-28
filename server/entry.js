import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// import.meta.main is not present in the earliest Node 24 releases.
// Resolve both path aliases, including macOS /var -> /private/var.
export function isEntrypoint(meta) {
  if (typeof meta.main === 'boolean') return meta.main
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(meta.url))
  } catch {
    return false
  }
}
