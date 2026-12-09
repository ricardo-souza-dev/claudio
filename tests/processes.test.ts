import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isLocalUrl, isPreviewWidth, previewAddress } from '../src/shared/app-preview'
import { detectLocalUrl, lastLines, plainText } from '../src/shared/processes'
import type { UniEvent } from '../src/shared/types'
import { ProcessService } from '../src/main/processes'
import { suggestProcesses } from '../src/main/project'

describe('endereço do servidor na saída', () => {
  it('finds what common development servers print', () => {
    expect(detectLocalUrl('  VITE v6.0.0  ready in 300 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: http://192.168.0.4:5173/')).toBe('http://localhost:5173/')
    expect(detectLocalUrl('   ▲ Next.js 16\n   - Local:        http://localhost:3000\n')).toBe('http://localhost:3000/')
    expect(detectLocalUrl('Starting development server at http://127.0.0.1:8000/\nQuit the server with CONTROL-C.')).toBe('http://127.0.0.1:8000/')
    expect(detectLocalUrl('* Listening on http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000/')
    expect(detectLocalUrl(' * Running on http://127.0.0.1:5000.')).toBe('http://127.0.0.1:5000/')
    expect(detectLocalUrl('Server listening on port 8080')).toBe('http://localhost:8080/')
    expect(detectLocalUrl('Serving HTTP on 0.0.0.0 port 8000 (http://0.0.0.0:8000/) ...')).toBe('http://localhost:8000/')
    expect(detectLocalUrl('app.localhost ready at http://app.localhost:4000/admin')).toBe('http://app.localhost:4000/admin')
  })

  it('reads through colors, and ignores addresses of other machines', () => {
    expect(detectLocalUrl('  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5174\x1b[22m/\x1b[39m')).toBe('http://localhost:5174/')
    expect(detectLocalUrl('Network: http://192.168.0.4:5173/\nDocs: https://vite.dev/guide')).toBeNull()
    expect(detectLocalUrl('compiling…')).toBeNull()
    expect(detectLocalUrl('http://localhost:99999/')).toBeNull()
  })

  it('cleans terminal codes and keeps the end of the output', () => {
    expect(plainText('\x1b]0;título\x07\x1b[31merro\x1b[0m\n10%\r50%\r100%')).toBe('erro\n100%')
    expect(lastLines('a\nb\nc\nd\n', 2)).toBe('[… 2 linhas anteriores omitidas]\nc\nd')
    expect(lastLines('a\nb', 5)).toBe('a\nb')
  })
})

describe('endereços da prévia', () => {
  it('tells local servers from the rest of the internet', () => {
    for (const url of ['http://localhost:5173/', 'https://127.0.0.1:8443', 'http://[::1]:3000', 'http://app.localhost/', 'http://0.0.0.0:8000']) expect(isLocalUrl(url), url).toBe(true)
    for (const url of ['https://example.com', 'http://localhost.example.com', 'http://user:senha@localhost:3000', 'file:///etc/passwd', 'javascript:alert(1)', 'nada']) expect(isLocalUrl(url), url).toBe(false)
  })

  it('turns what is typed in the address bar into an address', () => {
    expect(previewAddress('localhost:5173')).toBe('http://localhost:5173/')
    expect(previewAddress(':3000/login')).toBe('http://localhost:3000/login')
    expect(previewAddress('127.0.0.1:8000')).toBe('http://127.0.0.1:8000/')
    expect(previewAddress('0.0.0.0:8000')).toBe('http://localhost:8000/')
    expect(previewAddress('example.com')).toBe('https://example.com/')
    expect(previewAddress('http://localhost:5173/a?b=1')).toBe('http://localhost:5173/a?b=1')
    expect(previewAddress('file:///etc/passwd')).toBeNull()
    expect(previewAddress('javascript:alert(1)')).toBeNull()
    expect(previewAddress('dois termos')).toBeNull()
  })

  it('accepts only the offered widths', () => {
    expect(isPreviewWidth(null)).toBe(true)
    expect(isPreviewWidth(390)).toBe(true)
    expect(isPreviewWidth(1000)).toBe(false)
  })
})

describe('processos do projeto', () => {
  let folder: string
  let events: UniEvent[]
  let service: ProcessService

  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'claudio-processos-'))
    events = []
    service = new ProcessService((event) => events.push(event))
    // A tiny server that says where it listens a moment after starting, and stays up.
    await writeFile(path.join(folder, 'server.js'), [
      "console.log('compilando…')",
      "setTimeout(() => console.log('  ➜  Local:   http://localhost:4321/'), 150)",
      "console.log('BROWSER=' + process.env.BROWSER + ' KEY=' + (process.env.FAKE_API_KEY ?? 'ausente'))",
      'setInterval(() => {}, 1000)'
    ].join('\n'))
  })
  afterEach(async () => {
    // Windows keeps a folder busy until the processes started in it are gone.
    await service.dispose()
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  })

  it('runs a server, finds its address and shows its output as it comes', async () => {
    process.env.FAKE_API_KEY = 'segredo'
    try {
      const started = await service.start(folder, 'node server.js', 'user')
      expect(started).toMatchObject({ status: 'running', command: 'node server.js', origin: 'user' })
      const ready = await service.waitForUrl(started.id, 10_000)
      expect(ready.url).toBe('http://localhost:4321/')
      const { output } = service.read(started.id)
      expect(output).toContain('compilando…')
      // Keys of the app stay out, and servers do not open the system browser.
      expect(output).toContain('BROWSER=none KEY=ausente')
      expect(events.some((event) => event.type === 'process-output' && event.id === started.id)).toBe(true)
      expect(events.some((event) => event.type === 'process-changed' && event.process.url === 'http://localhost:4321/')).toBe(true)
    } finally {
      delete process.env.FAKE_API_KEY
    }
  }, 20_000)

  it('runs a command once per project, and stops it with what it started', async () => {
    const started = await service.start(folder, 'node server.js', 'user')
    await expect(service.start(folder, ' node server.js ', 'agent')).rejects.toThrow('já está rodando')
    expect(service.running(folder, 'node server.js')?.id).toBe(started.id)
    const stopped = await service.stop(started.id)
    expect(stopped.status).toBe('stopped')
    expect(stopped.exitCode).toBeNull()
    expect(service.running(folder, 'node server.js')).toBeUndefined()
    // Stopped, it can start again; and only then leave the list.
    expect(() => service.remove(started.id)).not.toThrow()
    expect(service.list(folder)).toEqual([])
    expect(events.at(-1)).toEqual({ type: 'process-removed', id: started.id })
  }, 20_000)

  it('says how a command ended on its own', async () => {
    const failed = await service.start(folder, 'node -e "console.error(\'quebrou\'); process.exit(3)"', 'agent')
    const ended = await service.waitForUrl(failed.id, 10_000)
    expect(ended).toMatchObject({ status: 'exited', exitCode: 3 })
    expect(service.read(failed.id).output).toContain('quebrou')
    const running = await service.start(folder, 'node server.js', 'user')
    expect(() => service.remove(running.id)).toThrow('Pare o processo')
  }, 20_000)

  it('restarts in place, with the same command', async () => {
    const first = await service.start(folder, 'node server.js', 'user')
    const second = await service.restart(first.id)
    expect(second.id).not.toBe(first.id)
    expect(second.command).toBe('node server.js')
    expect(service.list(folder).map((info) => info.id)).toEqual([second.id])
  }, 20_000)

  it('refuses an empty command and a folder that is gone', async () => {
    await expect(service.start(folder, '   ', 'user')).rejects.toThrow('Digite o comando')
    await expect(service.start(path.join(folder, 'nao-existe'), 'node server.js', 'user')).rejects.toThrow('não existe')
  })
})

describe('sugestões de processos', () => {
  let folder: string
  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'claudio-sugestoes-'))
  })
  afterEach(() => rm(folder, { recursive: true, force: true }))

  it('offers the scripts that start a server, with the project’s package manager', async () => {
    await writeFile(path.join(folder, 'package.json'), JSON.stringify({ scripts: { build: 'vite build', dev: 'vite', preview: 'vite preview', test: 'vitest' } }))
    expect(await suggestProcesses(folder)).toEqual(['npm run dev', 'npm run preview'])
    await writeFile(path.join(folder, 'pnpm-lock.yaml'), '')
    expect(await suggestProcesses(folder)).toEqual(['pnpm dev', 'pnpm preview'])
  })

  it('knows a few servers outside npm', async () => {
    await writeFile(path.join(folder, 'manage.py'), '')
    await mkdir(path.join(folder, 'bin'))
    await writeFile(path.join(folder, 'bin', 'rails'), '')
    expect(await suggestProcesses(folder)).toEqual(['python manage.py runserver', 'bin/rails server'])
    expect(await suggestProcesses(path.join(folder, 'bin'))).toEqual([])
  })
})
