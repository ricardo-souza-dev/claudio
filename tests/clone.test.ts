import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { cloneFolderName, cloneRepository } from '../src/main/git'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('clonar repositório', () => {
  it('aceita só endereços HTTPS, SSH e de arquivo, e escolhe o nome da pasta como o git', () => {
    expect(cloneFolderName('https://github.com/dono/projeto.git')).toBe('projeto')
    expect(cloneFolderName('https://github.com/dono/projeto/')).toBe('projeto')
    expect(cloneFolderName('git@github.com:dono/projeto.git')).toBe('projeto')
    expect(cloneFolderName('ssh://git@host/dono/projeto')).toBe('projeto')
    expect(cloneFolderName('file:///C:/repos/projeto')).toBe('projeto')
    for (const bad of ['ext::sh -c touch x', '--upload-pack=x', 'http://host/a/b', 'projeto', 'https://host/a\nb', 'https://host/..']) {
      expect(cloneFolderName(bad)).toBeNull()
    }
  })

  it('clona em uma pasta nova e recusa sobrescrever uma que já existe', async () => {
    const source = await mkdtemp(path.join(tmpdir(), 'claudio-origem-'))
    const parent = await mkdtemp(path.join(tmpdir(), 'claudio-destino-'))
    dirs.push(source, parent)
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Teste', '-c', 'user.email=t@t', ...args], { cwd: source })
    git('init', '-q')
    await writeFile(path.join(source, 'README.md'), 'oi\n')
    git('add', '.')
    git('commit', '-qm', 'inicial')
    const url = pathToFileURL(source).href
    const target = await cloneRepository(url, parent)
    expect(target).toBe(path.join(parent, path.basename(source)))
    expect(await readFile(path.join(target, 'README.md'), 'utf8')).toMatch(/^oi\r?\n$/)
    await expect(cloneRepository(url, parent)).rejects.toThrow('Já existe uma pasta')
  })

  it('não mostra credenciais do endereço no erro', async () => {
    const parent = await mkdtemp(path.join(tmpdir(), 'claudio-destino-'))
    dirs.push(parent)
    const error = await cloneRepository('https://usuario:senha123@127.0.0.1:9/dono/projeto.git', parent).catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).not.toContain('senha123')
  })
})
