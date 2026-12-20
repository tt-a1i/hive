export function createPlan(input: {
  files: string[]
  forced?: boolean
  exists: (file: string) => boolean
  oldPackageInput: Record<string, unknown>
  newPackageInput: Record<string, unknown>
}): {
  code: boolean
  gateway_policy: boolean
  full: boolean
  native: boolean
  extended: boolean
  legacy: boolean
  tests: boolean
  shards: number[]
  inputs: string[]
}
