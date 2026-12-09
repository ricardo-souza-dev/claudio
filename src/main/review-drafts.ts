// Review comments written here, by the person or by the agent, waiting for the person to publish
// them. Nothing in this file ever reaches GitHub on its own. See docs/adr-0006-ciclo-do-github.md.
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { ReviewComment, ReviewSide } from '../shared/github'
import type { UniEvent } from '../shared/types'
import { writeAtomic } from './store'

const MAX_DRAFTS = 200
const MAX_BODY_CHARS = 20_000

export interface DraftInput {
  path: string
  line: number
  side: ReviewSide
  body: string
}

export class ReviewDrafts {
  private data: Record<string, ReviewComment[]> | null = null
  private writes: Promise<void> = Promise.resolve()

  constructor(
    private file: string,
    private emit: (event: UniEvent) => void = () => undefined
  ) {}

  /** One pull request of one repository on this computer. */
  static key(root: string, number: number): string {
    return `${path.resolve(root)}#${number}`
  }

  private async load(): Promise<Record<string, ReviewComment[]>> {
    if (this.data) return this.data
    try {
      const parsed = JSON.parse(await readFile(this.file, 'utf8')) as unknown
      this.data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, ReviewComment[]>) : {}
    } catch {
      // A missing or damaged file starts empty: drafts are a convenience, never a reason to fail.
      this.data = {}
    }
    return this.data
  }

  private async save(root: string, number: number): Promise<void> {
    const data = await this.load()
    const text = JSON.stringify(data)
    this.writes = this.writes.then(() => writeAtomic(this.file, text)).catch(() => undefined)
    await this.writes
    this.emit({ type: 'review-drafts', root: path.resolve(root), number, count: data[ReviewDrafts.key(root, number)]?.length ?? 0 })
  }

  async list(root: string, number: number): Promise<ReviewComment[]> {
    return [...((await this.load())[ReviewDrafts.key(root, number)] ?? [])]
  }

  /** How many drafts each PR of this repository has. */
  async counts(root: string): Promise<Record<number, number>> {
    const prefix = `${path.resolve(root)}#`
    const counts: Record<number, number> = {}
    for (const [key, drafts] of Object.entries(await this.load())) {
      if (key.startsWith(prefix) && drafts.length > 0) counts[Number(key.slice(prefix.length))] = drafts.length
    }
    return counts
  }

  async add(root: string, number: number, input: DraftInput, origin: 'person' | 'agent', author: string): Promise<ReviewComment> {
    const body = String(input.body ?? '').trim()
    if (!body) throw new Error('O comentário está vazio.')
    if (body.length > MAX_BODY_CHARS) throw new Error('O comentário passa de 20 mil caracteres.')
    if (!Number.isSafeInteger(input.line) || input.line <= 0) throw new Error('Linha inválida.')
    const data = await this.load()
    const key = ReviewDrafts.key(root, number)
    const drafts = data[key] ?? []
    if (drafts.length >= MAX_DRAFTS) throw new Error(`Limite de ${MAX_DRAFTS} comentários pendentes neste PR.`)
    const draft: ReviewComment = {
      id: randomUUID(),
      path: input.path,
      line: input.line,
      side: input.side === 'LEFT' ? 'LEFT' : 'RIGHT',
      body,
      author,
      origin,
      createdAt: new Date().toISOString()
    }
    data[key] = [...drafts, draft]
    await this.save(root, number)
    return draft
  }

  async update(root: string, number: number, id: string, body: string): Promise<void> {
    const text = String(body ?? '').trim()
    if (!text) throw new Error('O comentário está vazio.')
    if (text.length > MAX_BODY_CHARS) throw new Error('O comentário passa de 20 mil caracteres.')
    const data = await this.load()
    const key = ReviewDrafts.key(root, number)
    data[key] = (data[key] ?? []).map((draft) => (draft.id === id ? { ...draft, body: text } : draft))
    await this.save(root, number)
  }

  async remove(root: string, number: number, id: string): Promise<void> {
    const data = await this.load()
    const key = ReviewDrafts.key(root, number)
    const kept = (data[key] ?? []).filter((draft) => draft.id !== id)
    if (kept.length > 0) data[key] = kept
    else delete data[key]
    await this.save(root, number)
  }

  /** After the review is published: what was sent is on GitHub now. */
  async clear(root: string, number: number, ids?: string[]): Promise<void> {
    const data = await this.load()
    const key = ReviewDrafts.key(root, number)
    const kept = ids ? (data[key] ?? []).filter((draft) => !ids.includes(draft.id)) : []
    if (kept.length > 0) data[key] = kept
    else delete data[key]
    await this.save(root, number)
  }
}
