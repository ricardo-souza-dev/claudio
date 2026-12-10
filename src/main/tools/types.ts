import type { ApprovalPreview, PermissionMode, Risk } from '../../shared/types'
import type { ToolSpec } from '../providers/types'

export { ASK_TOOL, PLAN_TOOL, SKILL_TOOL } from '../../shared/types'

/** A file the tool changed. Hashes are of the bytes; null means the file did not exist. */
export interface FileChange {
  path: string
  before: string | null
  after: string | null
  /** False when the earlier content was not kept, so the change can't be undone. */
  restorable: boolean
}

/** An image a tool returns to the model, such as a capture of the app preview. */
export interface ToolImage {
  name: string
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp'
  data: Buffer
}

export interface ToolResult {
  content: string
  isError?: boolean
  changes?: FileChange[]
  images?: ToolImage[]
}

export interface Tool extends ToolSpec {
  /** Set locally only for the recognized Playwright MCP navigation tool, never from server annotations. */
  explicitNavigation?: true
  /** The MCP server the tool comes from, by its configured name. Absent for the app's own tools. */
  server?: string
  risk(input: Record<string, unknown>): Risk
  preview(input: Record<string, unknown>): ApprovalPreview
  /** `onOutput` receives output as it is produced, for the screen only: the model gets `content`. */
  run(input: Record<string, unknown>, signal: AbortSignal, onOutput?: (chunk: string) => void): Promise<ToolResult>
}

export function permissionFor(risk: Risk, mode: PermissionMode, alwaysAllowed: boolean): 'allow' | 'ask' | 'deny' {
  if (risk === 'read') return 'allow'
  // Secrets leave the machine once a model reads them, so nothing skips this question:
  // not the mode, and not an earlier "always" given for the same tool on ordinary files.
  if (risk === 'sensitive') return 'ask'
  // Planning cannot inherit execution rights from an earlier turn.
  if (mode === 'plan' || mode === 'read-only') return 'deny'
  if (mode === 'bypass' || alwaysAllowed) return 'allow'
  if (risk === 'write' && (mode === 'auto-edit' || mode === 'auto')) return 'allow'
  return 'ask'
}
