/**
 * The environment for programs the person runs from Claudio (terminals and processes): no API keys,
 * tokens or secrets of the app's own, and nothing that would make a child behave like Electron or Claudio.
 */
export function terminalEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name, value]) => value !== undefined && !/(_API_KEY|_AUTH_TOKEN|_SECRET)$|^ELECTRON_|^CLAUDIO_/i.test(name)))
}
