// What the file tree does to files: rename, copy into a folder, and send to the trash. Every path
// is resolved inside the project first, and nothing here is forced over something that exists.
import { cp, realpath, rename, stat } from 'node:fs/promises'
import path from 'node:path'
import { resolveInside } from './tools/builtin'

/** A name that is one path segment, and one Windows accepts. */
function checkName(name: unknown): string {
  if (typeof name !== 'string') throw new Error('Nome inválido.')
  const clean = name.trim()
  if (!clean || clean === '.' || clean === '..') throw new Error('Escreva um nome.')
  if (/[\\/:*?"<>|\x00-\x1f]/.test(clean)) throw new Error('O nome não pode ter / \\ : * ? " < > | nem caracteres de controle.')
  if (/[. ]$/.test(clean)) throw new Error('O nome não pode terminar em ponto ou espaço.')
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(clean)) throw new Error('Esse nome é reservado pelo Windows.')
  return clean
}

const toPosix = (value: string): string => value.split(path.sep).join('/')

/** The project folders nobody should move or delete from a tree: the project itself and Git's own data. */
function checkTouchable(root: string, absolute: string): void {
  const inside = path.relative(root, absolute)
  if (inside === '' || inside.startsWith('..')) throw new Error('Não dá para mexer na pasta do projeto por aqui.')
  if (inside.split(path.sep).includes('.git')) throw new Error('A pasta .git é do Git: mexa nela pelo terminal.')
}

async function exists(file: string): Promise<boolean> {
  return !!(await stat(file).catch(() => null))
}

/** Renames in place. Returns the new path, relative to the project, with forward slashes. */
export async function renameEntry(root: string, from: string, name: unknown): Promise<string> {
  // resolveInside answers with real paths, so the project is compared by its real path too. Through
  // a junction, a symbolic link or a short 8.3 name, everything would otherwise look outside it.
  root = await realpath(root)
  const source = await resolveInside(root, from)
  checkTouchable(root, source)
  if (!(await exists(source))) throw new Error('O item não existe mais.')
  const target = await resolveInside(root, path.join(path.dirname(source), checkName(name)))
  if (path.dirname(target) !== path.dirname(source)) throw new Error('Nome inválido.')
  if (target === source) return toPosix(path.relative(root, source))
  // A change of case only ("a.txt" to "A.txt") is the same file on Windows: let it through.
  if (target.toLowerCase() !== source.toLowerCase() && (await exists(target))) throw new Error('Já existe um item com esse nome nesta pasta.')
  await rename(source, target)
  return toPosix(path.relative(root, target))
}

/** "name.ext" becomes "name (cópia).ext", then "name (cópia 2).ext", until the name is free. */
async function freeName(directory: string, base: string): Promise<string> {
  if (!(await exists(path.join(directory, base)))) return base
  const extension = path.extname(base)
  const stem = base.slice(0, base.length - extension.length)
  for (let n = 1; n < 1000; n++) {
    const candidate = `${stem} (cópia${n === 1 ? '' : ` ${n}`})${extension}`
    if (!(await exists(path.join(directory, candidate)))) return candidate
  }
  throw new Error('Não achei um nome livre para a cópia.')
}

/** Copies each item into `directory` ('' is the project's own). Returns the new paths. */
export async function copyEntries(root: string, from: unknown, directory: unknown): Promise<string[]> {
  if (!Array.isArray(from) || from.length === 0 || from.length > 100 || from.some((entry) => typeof entry !== 'string')) throw new Error('Pedido inválido.')
  if (typeof directory !== 'string') throw new Error('Pedido inválido.')
  root = await realpath(root)
  const target = await resolveInside(root, directory)
  if (!(await stat(target).catch(() => null))?.isDirectory()) throw new Error('A pasta de destino não existe.')
  if (path.relative(root, target).split(path.sep).includes('.git')) throw new Error('A pasta .git é do Git: mexa nela pelo terminal.')
  const created: string[] = []
  for (const entry of from as string[]) {
    const source = await resolveInside(root, entry)
    const info = await stat(source).catch(() => null)
    if (!info) throw new Error(`${path.basename(entry)} não existe mais.`)
    if (path.relative(root, source).split(path.sep).includes('.git')) throw new Error('A pasta .git é do Git: mexa nela pelo terminal.')
    // A folder can't go into itself, or into what is inside it.
    const into = path.relative(source, target)
    if (info.isDirectory() && (into === '' || (!into.startsWith('..') && !path.isAbsolute(into)))) throw new Error('Uma pasta não pode ser copiada para dentro dela mesma.')
    const name = await freeName(target, path.basename(source))
    const destination = path.join(target, name)
    await cp(source, destination, { recursive: true, errorOnExist: true, force: false })
    created.push(toPosix(path.relative(root, destination)))
  }
  return created
}

/** Checks a delete is allowed, and returns the absolute path for the caller to send to the trash. */
export async function resolveForDelete(root: string, entry: unknown): Promise<string> {
  if (typeof entry !== 'string') throw new Error('Pedido inválido.')
  root = await realpath(root)
  const absolute = await resolveInside(root, entry)
  checkTouchable(root, absolute)
  if (!(await exists(absolute))) throw new Error('O item não existe mais.')
  return absolute
}
