import OpenAI from 'openai'
import type { ResponseCreateParamsStreaming, ResponseInputContent, ResponseInputItem, ResponseOutputItem, ResponseUsage } from 'openai/resources/responses/responses'
import { clampEffort, type AttachmentPart, type Message, type ModelInfo, type Part, type StopReason, type Usage } from '../../shared/types'
import { attachmentAsText, contextOf, isImage, isPdf, replayable, safeToolId, textOf, toolResultsOf } from './history'
import { isSelectableOpenAiModel, isTextModel, listOpenAiStyleModels } from './openai-models'
import {
  AbortedError,
  describeError,
  isAbort,
  ProviderError,
  type CompletionRequest,
  type CompletionResult,
  type ProviderAdapter,
  type ProviderConnection
} from './types'

function toInputContent(part: AttachmentPart): ResponseInputContent {
  const url = `data:${part.mediaType};base64,${part.data}`
  if (isImage(part)) return { type: 'input_image', image_url: url, detail: 'auto' }
  if (isPdf(part)) return { type: 'input_file', filename: part.name, file_data: url }
  return { type: 'input_text', text: attachmentAsText(part) }
}

export function toResponsesInput(messages: Message[], target: ModelInfo, replayRaw: boolean): ResponseInputItem[] {
  const input: ResponseInputItem[] = []
  for (const message of contextOf(messages)) {
    if (message.role === 'tool') {
      for (const part of toolResultsOf(message)) {
        const images = (part.images ?? []).filter((image) => image.data)
        input.push({
          type: 'function_call_output',
          call_id: safeToolId(part.callId),
          output: images.length
            ? [{ type: 'input_text', text: part.content }, ...images.map((image) => ({ type: 'input_image' as const, image_url: `data:${image.mediaType};base64,${image.data}`, detail: 'auto' as const }))]
            : part.content
        })
      }
      continue
    }
    if (message.role === 'assistant' && replayRaw && replayable(message, target, false)) {
      // Stateless mode: reasoning items carry encrypted content and must go back as they came.
      input.push(...(message.raw!.data as ResponseInputItem[]))
      continue
    }
    const text = textOf(message.parts)
    const attachments = message.parts.filter((part): part is AttachmentPart => part.type === 'attachment' && !!part.data)
    if (message.role === 'user' && attachments.length > 0) {
      input.push({ role: 'user', content: [...attachments.map(toInputContent), ...(text ? [{ type: 'input_text' as const, text }] : [])] })
      continue
    }
    if (text) input.push({ role: message.role === 'user' ? 'user' : 'assistant', content: text })
    for (const part of message.parts) {
      if (part.type === 'tool_call') {
        input.push({
          type: 'function_call',
          call_id: safeToolId(part.id),
          name: part.name,
          arguments: JSON.stringify(part.input ?? {})
        })
      }
    }
  }
  return input
}

function partsOf(output: ResponseOutputItem[]): { parts: Part[]; refused: boolean } {
  const parts: Part[] = []
  let refused = false
  for (const item of output) {
    if (item.type === 'reasoning') {
      const text = (item.summary ?? []).map((entry) => entry.text).join('\n')
      if (text) parts.push({ type: 'reasoning', text })
    }
    if (item.type === 'message') {
      for (const piece of item.content) {
        if (piece.type === 'output_text') parts.push({ type: 'text', text: piece.text })
        if (piece.type === 'refusal') {
          refused = true
          parts.push({ type: 'text', text: piece.refusal })
        }
      }
    }
    if (item.type === 'function_call') {
      const call: Part = { type: 'tool_call', id: item.call_id, name: item.name, input: {} }
      try {
        call.input = item.arguments ? JSON.parse(item.arguments) : {}
      } catch {
        call.invalid = item.arguments
      }
      parts.push(call)
    }
  }
  return { parts, refused }
}

export function buildResponsesRequest(request: CompletionRequest, official: boolean): ResponseCreateParamsStreaming {
  const { model, system, messages, tools, replayRaw } = request
  const effort = request.effort && model.efforts?.length ? clampEffort(request.effort, model.efforts) : undefined
  const input = toResponsesInput(messages, model, replayRaw)
  return {
    model: model.id,
    // From GPT-6.2 on, OpenAI places top-level instructions after the input and bills them
    // uncached on every request. A first developer message stays in the cached prefix on every
    // model. Other servers that speak this protocol keep `instructions`, which they all accept.
    ...(official ? { input: [{ role: 'developer' as const, content: system }, ...input] } : { instructions: system, input }),
    store: false,
    stream: true,
    ...(effort ? { reasoning: { effort: effort as 'low' | 'medium' | 'high' } } : {}),
    ...(tools.length > 0
      ? {
          tools: tools.map((tool) => ({
            type: 'function' as const,
            name: tool.name,
            description: tool.description,
            parameters: tool.schema,
            strict: false
          }))
        }
      : {})
  }
}

/** Tokens written to the cache are billed above plain input from GPT-5.6 on, so they are counted apart. */
export function usageOf(usage: ResponseUsage): Usage {
  const details = usage.input_tokens_details as Partial<ResponseUsage.InputTokensDetails> | undefined
  const output = usage.output_tokens_details as Partial<ResponseUsage.OutputTokensDetails> | undefined
  return {
    input: usage.input_tokens,
    output: usage.output_tokens,
    cached: details?.cached_tokens,
    cacheWrite: details?.cache_write_tokens || undefined,
    reasoning: output?.reasoning_tokens
  }
}

export function createResponsesAdapter(connection: ProviderConnection): ProviderAdapter {
  const client = new OpenAI({
    apiKey: connection.apiKey ?? 'missing',
    baseURL: connection.baseUrl,
    // Organization ids from the environment belong to OpenAI, not to other endpoints.
    ...(connection.official ? {} : { organization: null, project: null })
  })

  return {
    // Custom Responses providers keep their own catalogs, even on OpenAI's endpoint.
    listModels: (signal) => listOpenAiStyleModels(client, connection, connection.id === 'openai' ? isSelectableOpenAiModel : isTextModel, signal),

    async stream(request, onEvent): Promise<CompletionResult> {
      const { signal } = request
      try {
        const stream = await client.responses.create(buildResponsesRequest(request, connection.official), { signal })

        for await (const event of stream) {
          onEvent({ type: 'alive' })
          if (event.type === 'response.output_text.delta') onEvent({ type: 'text', text: event.delta })
          if (event.type === 'response.refusal.delta') onEvent({ type: 'text', text: event.delta })
          if (event.type === 'response.reasoning_summary_text.delta') onEvent({ type: 'reasoning', text: event.delta })
          if (event.type === 'error') throw new ProviderError(`${connection.name}: ${event.message}`)
          if (event.type === 'response.failed') {
            throw new ProviderError(`${connection.name}: ${event.response.error?.message ?? 'a resposta falhou'}`)
          }
          if (event.type === 'response.completed' || event.type === 'response.incomplete') {
            const { response } = event
            const { parts, refused } = partsOf(response.output)
            const reason = response.incomplete_details?.reason
            let stop: StopReason = parts.some((part) => part.type === 'tool_call') ? 'tool_use' : 'end'
            if (reason === 'max_output_tokens') stop = 'length'
            if (refused || reason === 'content_filter') stop = 'refusal'
            return {
              parts,
              stop,
              raw: response.output,
              servedModel: response.model,
              usage: response.usage ? usageOf(response.usage) : undefined
            }
          }
        }
        throw new ProviderError(`${connection.name} encerrou a resposta antes do fim.`)
      } catch (error) {
        if (isAbort(error, signal)) throw new AbortedError()
        throw describeError(error, connection.name)
      }
    }
  }
}
