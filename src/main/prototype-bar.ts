import { PROTOTYPE_WIDTHS } from '../shared/prototypes'

/** Height of the toolbar above the prototype, in pixels. */
export const BAR_HEIGHT = 44

// Lucide icons (ISC license), inline: the page loads nothing.
const ICONS: Record<string, string> = {
  390: '<rect width="14" height="20" x="5" y="2" rx="2"/><path d="M12 18h.01"/>',
  768: '<rect width="16" height="20" x="4" y="2" rx="2"/><path d="M12 18h.01"/>',
  1440: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
  reload: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  implement: '<path d="m18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16"/>'
}
const icon = (name: string | number): string =>
  `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`

const CSS = `
:root {
  color-scheme: light dark;
  --bg: #f7f7f7; --raised: #ffffff; --sunken: #ececec; --rule: #e1e1e1; --rule-strong: #d0d0d0;
  --ink: #1a1a1a; --ink-2: #555555; --ink-3: #8a8a8a; --accent: #2f6fdb; --accent-ink: #ffffff; --focus: #2f6fdb;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #1e1e1e; --raised: #2a2a2a; --sunken: #171717; --rule: #2e2e2e; --rule-strong: #3a3a3a;
    --ink: #ececec; --ink-2: #b4b4b4; --ink-3: #808080; --accent: #5b93f0; --accent-ink: #0d1626; --focus: #7aa8f5;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; overflow: hidden; }
body {
  display: flex; align-items: center; gap: 8px; height: ${BAR_HEIGHT}px; padding: 0 10px;
  background: var(--bg); border-bottom: 1px solid var(--rule);
  font: 500 12.5px/1 system-ui, "Segoe UI", sans-serif; color: var(--ink-2); user-select: none;
}
button {
  display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 10px;
  border: 0; border-radius: 6px; background: transparent; color: inherit; font: inherit; cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease, box-shadow 120ms ease;
}
button:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.sizes {
  display: inline-flex; gap: 2px; padding: 2px; border: 1px solid var(--rule); border-radius: 8px; background: var(--sunken);
}
.sizes button { height: 26px; padding: 0 9px; color: var(--ink-3); }
.sizes button:hover { color: var(--ink); }
.sizes button[aria-pressed="true"] {
  background: var(--raised); color: var(--ink);
  box-shadow: 0 0 0 1px var(--rule-strong), 0 1px 2px rgba(0, 0, 0, 0.08);
}
.px { font-variant-numeric: tabular-nums; }
.zoom { font-size: 11.5px; font-variant-numeric: tabular-nums; color: var(--ink-3); }
.zoom:empty { display: none; }
.spacer { flex: 1; }
.ghost { width: 28px; padding: 0; justify-content: center; color: var(--ink-2); }
.ghost:hover { background: var(--sunken); color: var(--ink); }
.primary { background: var(--accent); color: var(--accent-ink); font-weight: 600; }
.primary:hover { filter: brightness(1.08); }
.primary:active { filter: brightness(0.95); }
.short { display: none; }
@media (max-width: 600px) {
  .px { display: none; }
  .long { display: none; }
  .short { display: inline; }
}
@media (prefers-reduced-motion: reduce) { button { transition: none; } }
`

const SCRIPT = `
const sizes = [...document.querySelectorAll('[data-width]')]
for (const button of sizes) button.addEventListener('click', () => window.bar.act({ type: 'width', width: Number(button.dataset.width) }))
document.getElementById('reload').addEventListener('click', () => window.bar.act({ type: 'reload' }))
document.getElementById('implement').addEventListener('click', () => window.bar.act({ type: 'implement' }))
window.bar.onState(({ width, zoom }) => {
  for (const button of sizes) button.setAttribute('aria-pressed', String(Number(button.dataset.width) === width))
  document.getElementById('zoom').textContent = zoom < 1 ? 'Reduzida para ' + Math.round(zoom * 100) + '%' : ''
})
`

/** The toolbar page. Static: the state arrives by message, never inside the HTML. */
export function barHtml(): string {
  const sizes = PROTOTYPE_WIDTHS.map(
    ({ label, width }) =>
      `<button data-width="${width}" aria-pressed="false" title="${label}: ${width} px de largura" aria-label="${label}, ${width} px">${icon(width)}<span class="px">${width}</span></button>`
  ).join('')
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Barra do protótipo</title><style>${CSS}</style></head><body>
<div class="sizes" role="group" aria-label="Largura da tela">${sizes}</div>
<span class="zoom" id="zoom" aria-live="polite"></span>
<span class="spacer"></span>
<button class="ghost" id="reload" title="Recarregar (Ctrl+R)" aria-label="Recarregar">${icon('reload')}</button>
<button class="primary" id="implement" title="Deixa na caixa de mensagem um pedido para construir esta tela no código do projeto">${icon('implement')}<span class="long">Implementar no projeto</span><span class="short">Implementar</span></button>
<script>${SCRIPT}</script></body></html>`
}
