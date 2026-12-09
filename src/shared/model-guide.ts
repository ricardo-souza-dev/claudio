/**
 * What the model picker says about each model: who makes it, what kind of work it suits, its size
 * and what it is meant to do best. Written from the makers' own announcements and model pages
 * (December 2026), not from measurements in Claudio. Kept to the models the built-in integrations
 * offer, plus model families any provider may list under the same name.
 */

/** The kind of work a model is built for, from routine to complex. */
export type ModelTier = 'routine' | 'general' | 'complex'

export const TIER_LABELS: Record<ModelTier, string> = {
  routine: 'Tarefas rotineiras',
  general: 'Uso geral',
  complex: 'Trabalhos complexos'
}

export interface ModelGuide {
  /** A readable name, used when the provider lists only the id. */
  name?: string
  /** The company that makes the model, which may not be the provider serving it. */
  maker: string
  tier: ModelTier
  /** Billions of parameters, as published; absent when the maker keeps them secret. */
  parameters?: { total: number; active?: number }
  /** What its maker built it to do best. */
  bestFor: string
}

interface Entry extends ModelGuide {
  match: RegExp
}

const ENTRIES: Entry[] = [
  // Anthropic, OpenAI and Google don't publish parameter counts.
  {
    match: /^claude-fable-5-2\b/,
    name: 'Claude Fable 5.2',
    maker: 'Anthropic',
    tier: 'complex',
    bestFor: 'Problemas difíceis e tarefas longas de agente, quando a qualidade importa mais que custo e tempo.'
  },
  {
    match: /^claude-fable-5-1\b/,
    name: 'Claude Fable 5.1',
    maker: 'Anthropic',
    tier: 'complex',
    bestFor: 'Problemas difíceis e tarefas longas de agente, quando a qualidade importa mais que custo e tempo.'
  },
  {
    match: /^claude-opus-5-5\b/,
    name: 'Claude Opus 5.5',
    maker: 'Anthropic',
    tier: 'complex',
    bestFor: 'Programação complexa, refatorações grandes e trabalho de agente com muitos passos.'
  },
  {
    match: /^claude-sonnet-5-5\b/,
    name: 'Claude Sonnet 5.5',
    maker: 'Anthropic',
    tier: 'general',
    bestFor: 'O dia a dia de programação com agente: implementar, depurar e revisar código.'
  },
  {
    match: /^claude-haiku-5-5\b/,
    name: 'Claude Haiku 5.5',
    maker: 'Anthropic',
    tier: 'routine',
    bestFor: 'Perguntas rápidas, buscas no código, resumos e edições pequenas, com rapidez e custo baixo.'
  },
  {
    match: /^claude-sonnet-4-6\b/,
    name: 'Claude Sonnet 4.6',
    maker: 'Anthropic',
    tier: 'general',
    bestFor: 'Geração anterior do Sonnet: manter o comportamento já conhecido. O Sonnet atual custa menos.'
  },
  {
    match: /^claude-haiku-4-5\b/,
    name: 'Claude Haiku 4.5',
    maker: 'Anthropic',
    tier: 'routine',
    bestFor: 'Geração anterior do Haiku: manter fluxos antigos. O Haiku atual é mais barato e lê mais contexto.'
  },
  {
    match: /^gpt-6\.1-sol\b/,
    name: 'GPT-6.1 Sol',
    maker: 'OpenAI',
    tier: 'complex',
    bestFor: 'Programação e tarefas de agente que pedem raciocínio.'
  },
  {
    match: /^gpt-6\.1-terra\b/,
    name: 'GPT-6.1 Terra',
    maker: 'OpenAI',
    tier: 'general',
    bestFor: 'Trabalho do dia a dia, com equilíbrio entre preço e capacidade.'
  },
  {
    match: /^gpt-6-luna\b/,
    name: 'GPT-6 Luna',
    maker: 'OpenAI',
    tier: 'routine',
    bestFor: 'Tarefas leves e frequentes, em volume, quando o custo pesa mais que a capacidade máxima.'
  },
  {
    match: /^gpt-5\.6$/,
    name: 'GPT-5.6',
    maker: 'OpenAI',
    tier: 'complex',
    bestFor: 'Geração anterior à GPT-6: manter projetos que já o usam. Para trabalho novo, prefira a GPT-6.'
  },
  // The same tiers in every Gemini generation. Flash-Lite comes before Flash, which it contains.
  {
    match: /^gemini-[\d.]+-pro\b/,
    maker: 'Google',
    tier: 'complex',
    bestFor: 'Raciocínio difícil e projetos grandes, lendo muito código de uma vez.'
  },
  {
    match: /^gemini-[\d.]+-flash-lite\b/,
    maker: 'Google',
    tier: 'routine',
    bestFor: 'Tarefas simples em volume, quando velocidade e custo importam mais que a capacidade máxima.'
  },
  {
    match: /^gemini-[\d.]+-flash\b/,
    maker: 'Google',
    tier: 'general',
    bestFor: 'O dia a dia de programação, com respostas rápidas.'
  },

  // Open models hosted by NVIDIA (build.nvidia.com), also listed by other providers under the same ids.
  {
    match: /^kimi-k3\.1-pro\b/,
    name: 'Kimi K3.1 Pro',
    maker: 'Moonshot AI',
    tier: 'complex',
    parameters: { total: 2800, active: 104 },
    bestFor: 'Tarefas longas de programação no terminal: implementar, rodar os testes e corrigir em vários passos.'
  },
  {
    match: /^nemotron-3-ultra\b/,
    name: 'Nemotron 3 Ultra',
    maker: 'NVIDIA',
    tier: 'complex',
    parameters: { total: 550, active: 55 },
    bestFor: 'Agentes que trabalham por muito tempo em projetos grandes, com raciocínio em vários passos.'
  },
  {
    match: /^mistral-large-4\b/,
    name: 'Mistral Large 4',
    maker: 'Mistral AI',
    tier: 'complex',
    parameters: { total: 1000, active: 52 },
    bestFor: 'Programação com agente, inclusive a partir de imagens como capturas de tela.'
  },
  {
    match: /^nemotron-3\.5-super-vl\b/,
    name: 'Nemotron 3.5 Super VL',
    maker: 'NVIDIA',
    tier: 'general',
    parameters: { total: 120, active: 12 },
    bestFor: 'Ciclos de testar e corrigir código, inclusive olhando capturas de tela, mais rápido que o Ultra.'
  },
  {
    match: /^inkling-2-small\b/,
    name: 'Inkling 2 Small',
    maker: 'Thinking Machines',
    tier: 'complex',
    parameters: { total: 594, active: 17 },
    bestFor: 'Tarefas autônomas de programação que se estendem por muitos passos.'
  },
  {
    match: /^glm-5\.3-flash\b/,
    name: 'GLM-5.3 Flash',
    maker: 'Z.ai',
    tier: 'general',
    parameters: { total: 320, active: 18 },
    bestFor: 'Respostas rápidas em projetos grandes, quando a velocidade pesa mais que a qualidade máxima.'
  },
  {
    match: /^laguna-xs-2\.1\b/,
    name: 'Laguna XS 2.1',
    maker: 'Poolside',
    tier: 'routine',
    parameters: { total: 33, active: 3 },
    bestFor: 'Edições e consertos rápidos de código, com respostas ágeis.'
  }
]

/** The id without a provider's prefix ("moonshotai/…", "models/…") or a date snapshot. */
function bareId(id: string): string {
  const last = id.toLowerCase().split('/').at(-1) ?? ''
  return last.replace(/:[\w-]+$/, '').replace(/-\d{8}$/, '')
}

/** What Claudio knows about a model, or null when it has nothing on it. */
export function modelGuide(id: string): ModelGuide | null {
  const bare = bareId(id)
  const entry = ENTRIES.find((candidate) => candidate.match.test(bare))
  if (!entry) return null
  const { name, maker, tier, parameters, bestFor } = entry
  return { ...(name ? { name } : {}), maker, tier, ...(parameters ? { parameters } : {}), bestFor }
}

/** The name to show: the provider's own, unless it gave only the id and the guide has a better one. */
export function displayName(id: string, label: string): string {
  return label === id ? (modelGuide(id)?.name ?? label) : label
}

function billions(count: number): string {
  return count >= 1000 ? `${(count / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} tri` : `${count} bi`
}

/** "550 bi de parâmetros, 55 bi ativos", or a note that the maker doesn't say. */
export function formatParameters(parameters: ModelGuide['parameters']): string {
  if (!parameters) return 'parâmetros não divulgados'
  const total = `${billions(parameters.total)} de parâmetros`
  return parameters.active ? `${total}, ${billions(parameters.active)} ativos` : total
}
