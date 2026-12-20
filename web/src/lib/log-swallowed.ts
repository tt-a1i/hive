/** Keep best-effort background failures visible in the developer console. */
export const logSwallowed =
  (context: string) =>
  (error: unknown): void => {
    console.error(`[hive] swallowed:${context}`, error)
  }
