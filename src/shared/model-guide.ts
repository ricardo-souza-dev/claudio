/**
 * Short descriptions shown in the model picker: what a model is and what its maker built it for.
 * Written from the makers' own announcements and model pages (December 2026), not from measurements
 * in Claudio. Kept to the models the built-in integrations offer, plus model families any provider
 * may list under the same name. Prices come from the APIs and the catalog instead, so nothing here
 * goes stale when a price moves.
 */

export interface ModelGuide {
  /** A readable name, used when the provider lists only the id. */
  name?: string
  /** What the model is. */
  summary: string
  /** What its maker built it to do best. */
  bestFor: string
}

interface Entry extends ModelGuide {
  match: RegExp
}

const ENTRIES: Entry[] = [
  // Anthropic
  {
    match: /^claude-fable-5-2\b/,
    name: 'Claude Fable 5.2',
    summary: 'O modelo mais capaz da Anthropic, com raciocínio sempre ligado e contexto de 1 milhão de tokens.',
    bestFor: 'Problemas difíceis e tarefas longas de agente, quando a qualidade importa mais que custo e tempo.'
  },
  {
    match: /^claude-fable-5-1\b/,
    name: 'Claude Fable 5.1',
    summary: 'Modelo de ponta da Anthropic, com raciocínio sempre ligado e contexto de 1 milhão de tokens. É o mais caro da Anthropic aqui.',
    bestFor: 'Problemas difíceis e tarefas longas de agente, quando a qualidade importa mais que custo e tempo.'
  },
  {
    match: /^claude-opus-5-5\b/,
    name: 'Claude Opus 5.5',
    summary: 'O Opus atual da Anthropic: muita capacidade por um preço menor que o do Fable, com contexto de 1 milhão de tokens.',
    bestFor: 'Programação complexa, refatorações grandes e trabalho de agente com muitos passos.'
  },
  {
    match: /^claude-sonnet-5-5\b/,
    name: 'Claude Sonnet 5.5',
    summary: 'O Sonnet atual da Anthropic, que equilibra velocidade e capacidade, com contexto de 1 milhão de tokens.',
    bestFor: 'O dia a dia de programação com agente: implementar, depurar e revisar código.'
  },
  {
    match: /^claude-haiku-5-5\b/,
    name: 'Claude Haiku 5.5',
    summary: 'O Haiku atual, o modelo mais rápido e barato da Anthropic, com contexto de 1 milhão de tokens.',
    bestFor: 'Tarefas simples e frequentes: perguntas rápidas, buscas no código, resumos e edições pequenas.'
  },
  {
    match: /^claude-sonnet-4-6\b/,
    name: 'Claude Sonnet 4.6',
    summary: 'O Sonnet da geração anterior da Anthropic.',
    bestFor: 'Manter o comportamento já conhecido em projetos que o usam. Para trabalho novo, o Sonnet atual custa menos.'
  },
  {
    match: /^claude-haiku-4-5\b/,
    name: 'Claude Haiku 4.5',
    summary: 'O Haiku da geração anterior da Anthropic, com contexto de 200 mil tokens.',
    bestFor: 'Manter fluxos antigos. O Haiku atual é mais barato e aceita contextos bem maiores.'
  },

  // OpenAI
  {
    match: /^gpt-6\.1-sol\b/,
    name: 'GPT-6.1 Sol',
    summary: 'O modelo mais forte da família GPT-6 oferecido aqui, que a OpenAI apresenta como forte em programação.',
    bestFor: 'Programação e tarefas de agente que pedem raciocínio.'
  },
  {
    match: /^gpt-6\.1-terra\b/,
    name: 'GPT-6.1 Terra',
    summary: 'O intermediário da família GPT-6 da OpenAI, entre o Luna e o Sol em preço e capacidade.',
    bestFor: 'Trabalho do dia a dia com bom equilíbrio entre preço e capacidade.'
  },
  {
    match: /^gpt-6-luna\b/,
    name: 'GPT-6 Luna',
    summary: 'O modelo mais barato da família GPT-6 da OpenAI.',
    bestFor: 'Tarefas leves e frequentes, em volume, quando o custo pesa mais que a capacidade máxima.'
  },
  {
    match: /^gpt-5\.6$/,
    name: 'GPT-5.6',
    summary: 'O modelo principal da geração GPT-5.6 da OpenAI, anterior à família GPT-6.',
    bestFor: 'Manter o comportamento de projetos que já o usam. Para trabalho novo, prefira a família GPT-6.'
  },

  // Google: the same tiers in every Gemini generation. Flash-Lite comes before Flash, which it contains.
  {
    match: /^gemini-[\d.]+-pro\b/,
    summary: 'O nível mais capaz do Gemini, do Google, com contexto longo e leitura de imagens.',
    bestFor: 'Raciocínio difícil e projetos grandes, lendo muito código de uma vez.'
  },
  {
    match: /^gemini-[\d.]+-flash-lite\b/,
    summary: 'O nível mais leve e barato do Gemini, do Google.',
    bestFor: 'Tarefas simples em volume, quando velocidade e custo importam mais que a capacidade máxima.'
  },
  {
    match: /^gemini-[\d.]+-flash\b/,
    summary: 'O nível rápido do Gemini, do Google, que equilibra preço e capacidade.',
    bestFor: 'O dia a dia de programação, com respostas rápidas.'
  },

  // Models hosted by NVIDIA (build.nvidia.com), also listed by other providers under the same ids.
  {
    match: /^kimi-k3\.1-pro\b/,
    name: 'Kimi K3.1 Pro',
    summary: 'Modelo da Moonshot AI com contexto de 1 milhão de tokens, apresentado como agente de programação para tarefas longas.',
    bestFor: 'Tarefas longas de programação no terminal: implementar, rodar os testes e corrigir em vários passos.'
  },
  {
    match: /^nemotron-3-ultra\b/,
    name: 'Nemotron 3 Ultra',
    summary: 'O topo da família Nemotron 3, da NVIDIA, de pesos abertos (550 bilhões de parâmetros, 55 bilhões ativos), com contexto de 1 milhão de tokens. Só lê texto.',
    bestFor: 'Agentes que trabalham por muito tempo em projetos grandes, com raciocínio em vários passos.'
  },
  {
    match: /^mistral-large-4\b/,
    name: 'Mistral Large 4',
    summary: 'Modelo de pesos abertos da Mistral, com 1 trilhão de parâmetros, que a empresa apresenta como o melhor modelo aberto para programação.',
    bestFor: 'Programação com agente, inclusive a partir de imagens como capturas de tela.'
  },
  {
    match: /^nemotron-3\.5-super-vl\b/,
    name: 'Nemotron 3.5 Super VL',
    summary: 'Modelo da NVIDIA que entende texto, imagem e vídeo (120 bilhões de parâmetros, 12 bilhões ativos), derivado do Nemotron 3 Ultra.',
    bestFor: 'Ciclos de testar e corrigir código, inclusive olhando capturas de tela, mais rápido que o Ultra.'
  },
  {
    match: /^inkling-2-small\b/,
    name: 'Inkling 2 Small',
    summary: 'Modelo da Thinking Machines (594 bilhões de parâmetros, 17 bilhões ativos) que lê imagens e, segundo a empresa, vai melhor em trabalho autônomo longo.',
    bestFor: 'Tarefas autônomas de programação que se estendem por muitos passos.'
  },
  {
    match: /^glm-5\.3-flash\b/,
    name: 'GLM-5.3 Flash',
    summary: 'Versão rápida e barata do GLM-5.3, da Z.ai (320 bilhões de parâmetros, 18 bilhões ativos), com contexto de 1 milhão de tokens.',
    bestFor: 'Respostas rápidas em projetos grandes, quando a velocidade pesa mais que a qualidade máxima.'
  },
  {
    match: /^laguna-xs-2\.1\b/,
    name: 'Laguna XS 2.1',
    summary: 'Modelo de programação compacto da Poolside (33 bilhões de parâmetros, 3 bilhões ativos), feito para agentes e leve o bastante para rodar localmente.',
    bestFor: 'Edições e consertos rápidos de código, com respostas ágeis.'
  }
]

/** The id without a provider's prefix ("moonshotai/…", "models/…") or a date snapshot. */
function bareId(id: string): string {
  const last = id.toLowerCase().split('/').at(-1) ?? ''
  return last.replace(/:[\w-]+$/, '').replace(/-\d{8}$/, '')
}

/** The description of a model, or null when Claudio has none for it. */
export function modelGuide(id: string): ModelGuide | null {
  const bare = bareId(id)
  const entry = ENTRIES.find((candidate) => candidate.match.test(bare))
  if (!entry) return null
  return entry.name ? { name: entry.name, summary: entry.summary, bestFor: entry.bestFor } : { summary: entry.summary, bestFor: entry.bestFor }
}

/** The name to show: the provider's own, unless it gave only the id and the guide has a better one. */
export function displayName(id: string, label: string): string {
  return label === id ? (modelGuide(id)?.name ?? label) : label
}
