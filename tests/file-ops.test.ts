import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyEntries, renameEntry, resolveForDelete } from '../src/main/file-ops'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'uni-ops-'))
  await mkdir(path.join(root, 'src', 'lib'), { recursive: true })
  await mkdir(path.join(root, '.git'))
  await writeFile(path.join(root, 'a.txt'), 'a')
  await writeFile(path.join(root, 'src', 'lib', 'x.ts'), 'x')
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('renomear', () => {
  it('renames in place, and refuses a name that exists or leaves the folder', async () => {
    await writeFile(path.join(root, 'b.txt'), 'b')
    expect(await renameEntry(root, 'a.txt', 'c.txt')).toBe('c.txt')
    expect(await readFile(path.join(root, 'c.txt'), 'utf8')).toBe('a')
    await expect(renameEntry(root, 'c.txt', 'b.txt')).rejects.toThrow('Já existe')
    for (const name of ['', '..', 'a/b', 'a\\b', 'con', 'x?y', 'termina.']) await expect(renameEntry(root, 'c.txt', name)).rejects.toThrow()
    expect(await renameEntry(root, 'src/lib', 'util')).toBe('src/util')
    expect((await stat(path.join(root, 'src', 'util', 'x.ts'))).isFile()).toBe(true)
  })

  it('leaves the project folder and .git alone', async () => {
    await expect(renameEntry(root, '.', 'outro')).rejects.toThrow('pasta do projeto')
    await expect(renameEntry(root, '.git', 'git')).rejects.toThrow('.git')
    await expect(renameEntry(root, '../fora.txt', 'x')).rejects.toThrow()
  })
})

describe('copiar e colar', () => {
  it('copies into a folder, numbering the copy when the name is taken, never over a file', async () => {
    expect(await copyEntries(root, ['a.txt'], '')).toEqual(['a (cópia).txt'])
    expect(await copyEntries(root, ['a.txt'], '')).toEqual(['a (cópia 2).txt'])
    expect(await copyEntries(root, ['a.txt'], 'src')).toEqual(['src/a.txt'])
    expect(await copyEntries(root, ['src/lib'], '')).toEqual(['lib'])
    expect(await readFile(path.join(root, 'lib', 'x.ts'), 'utf8')).toBe('x')
  })

  it('refuses a folder into itself, a missing destination and .git', async () => {
    await expect(copyEntries(root, ['src'], 'src/lib')).rejects.toThrow('dentro dela mesma')
    await expect(copyEntries(root, ['a.txt'], 'nao-existe')).rejects.toThrow('destino')
    await expect(copyEntries(root, ['.git'], '')).rejects.toThrow('.git')
    await expect(copyEntries(root, [], '')).rejects.toThrow('Pedido inválido')
  })
})

describe('excluir', () => {
  it('only lets through what is inside the project, and not .git or the project itself', async () => {
    // The real path: on the CI runner the temporary folder is a short 8.3 name (RUNNER~1).
    expect(await resolveForDelete(root, 'a.txt')).toBe(path.join(await realpath(root), 'a.txt'))
    await expect(resolveForDelete(root, '.git')).rejects.toThrow('.git')
    await expect(resolveForDelete(root, '.')).rejects.toThrow('pasta do projeto')
    await expect(resolveForDelete(root, 'nao-existe.txt')).rejects.toThrow('não existe')
  })
})
