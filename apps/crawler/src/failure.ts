/**
 * What the process log may say about a failure: the error's kind and code only, because
 * messages from the database driver or the network can contain connection strings.
 */
export const failureLabel = (error: unknown): string => {
  if (!(error instanceof Error)) return "Error"
  const code = "code" in error && typeof error.code === "string" ? error.code : ""
  return /^[A-Za-z0-9_]{1,40}$/.test(code) ? `${error.name} ${code}` : error.name
}
