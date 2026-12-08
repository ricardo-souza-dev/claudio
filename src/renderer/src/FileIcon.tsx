import {
  BookOpen,
  Braces,
  Container,
  Database,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileCog,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideo,
  Folder,
  FolderArchive,
  FolderCheck,
  FolderCode,
  FolderCog,
  FolderGit2,
  FolderOpen,
  GitBranch,
  KeyRound,
  Lock,
  Package,
  Palette,
  Scale,
  SquareTerminal,
  Terminal,
  type LucideIcon
} from 'lucide-react'

/** A shape for the kind of file, and a hue for the language. Hues are named in styles.css. */
interface Look {
  Icon: LucideIcon
  tone: string
}

const look = (Icon: LucideIcon, tone: string): Look => ({ Icon, tone })

// Whole names first: they say more than the extension (package.json is not just JSON).
const BY_NAME: Record<string, Look> = {
  'package.json': look(Package, 'green'),
  'package-lock.json': look(Lock, 'muted'),
  'yarn.lock': look(Lock, 'muted'),
  'pnpm-lock.yaml': look(Lock, 'muted'),
  'bun.lockb': look(Lock, 'muted'),
  'cargo.lock': look(Lock, 'muted'),
  '.gitignore': look(GitBranch, 'git'),
  '.gitattributes': look(GitBranch, 'git'),
  '.gitmodules': look(GitBranch, 'git'),
  '.gitkeep': look(GitBranch, 'git'),
  dockerfile: look(Container, 'blue'),
  '.dockerignore': look(Container, 'muted'),
  'docker-compose.yml': look(Container, 'blue'),
  'docker-compose.yaml': look(Container, 'blue'),
  license: look(Scale, 'yellow'),
  'license.md': look(Scale, 'yellow'),
  'license.txt': look(Scale, 'yellow'),
  'readme.md': look(BookOpen, 'blue'),
  '.editorconfig': look(FileCog, 'muted'),
  '.npmrc': look(FileCog, 'red'),
  '.ds_store': look(File, 'muted'),
  'thumbs.db': look(File, 'muted'),
  makefile: look(FileCog, 'orange')
}

const BY_EXTENSION: Record<string, Look> = {
  ts: look(FileCode, 'blue'),
  mts: look(FileCode, 'blue'),
  cts: look(FileCode, 'blue'),
  tsx: look(FileCode, 'cyan'),
  jsx: look(FileCode, 'cyan'),
  js: look(FileCode, 'yellow'),
  mjs: look(FileCode, 'yellow'),
  cjs: look(FileCode, 'yellow'),
  vue: look(FileCode, 'green'),
  svelte: look(FileCode, 'orange'),
  py: look(FileCode, 'blue'),
  go: look(FileCode, 'cyan'),
  rs: look(FileCode, 'orange'),
  java: look(FileCode, 'red'),
  kt: look(FileCode, 'purple'),
  cs: look(FileCode, 'purple'),
  php: look(FileCode, 'purple'),
  rb: look(FileCode, 'red'),
  swift: look(FileCode, 'orange'),
  dart: look(FileCode, 'cyan'),
  c: look(FileCode, 'blue'),
  h: look(FileCode, 'purple'),
  cpp: look(FileCode, 'blue'),
  hpp: look(FileCode, 'purple'),
  lua: look(FileCode, 'blue'),
  html: look(FileCode, 'orange'),
  htm: look(FileCode, 'orange'),
  xml: look(FileCode, 'orange'),
  css: look(Palette, 'blue'),
  scss: look(Palette, 'pink'),
  sass: look(Palette, 'pink'),
  less: look(Palette, 'blue'),
  json: look(Braces, 'yellow'),
  jsonc: look(Braces, 'yellow'),
  json5: look(Braces, 'yellow'),
  md: look(FileText, 'blue'),
  mdx: look(FileText, 'blue'),
  txt: look(FileText, 'muted'),
  log: look(FileText, 'muted'),
  rtf: look(FileText, 'muted'),
  pdf: look(FileText, 'red'),
  doc: look(FileText, 'blue'),
  docx: look(FileText, 'blue'),
  ps1: look(SquareTerminal, 'blue'),
  psm1: look(SquareTerminal, 'blue'),
  psd1: look(SquareTerminal, 'blue'),
  sh: look(Terminal, 'green'),
  bash: look(Terminal, 'green'),
  zsh: look(Terminal, 'green'),
  fish: look(Terminal, 'green'),
  bat: look(Terminal, 'muted'),
  cmd: look(Terminal, 'muted'),
  yml: look(FileCog, 'purple'),
  yaml: look(FileCog, 'purple'),
  toml: look(FileCog, 'muted'),
  ini: look(FileCog, 'muted'),
  conf: look(FileCog, 'muted'),
  cfg: look(FileCog, 'muted'),
  env: look(KeyRound, 'yellow'),
  pem: look(KeyRound, 'yellow'),
  key: look(KeyRound, 'yellow'),
  crt: look(KeyRound, 'yellow'),
  lock: look(Lock, 'muted'),
  sql: look(Database, 'orange'),
  db: look(Database, 'muted'),
  sqlite: look(Database, 'muted'),
  prisma: look(Database, 'cyan'),
  png: look(FileImage, 'purple'),
  jpg: look(FileImage, 'purple'),
  jpeg: look(FileImage, 'purple'),
  gif: look(FileImage, 'purple'),
  webp: look(FileImage, 'purple'),
  bmp: look(FileImage, 'purple'),
  ico: look(FileImage, 'purple'),
  svg: look(FileImage, 'orange'),
  mp4: look(FileVideo, 'pink'),
  mov: look(FileVideo, 'pink'),
  webm: look(FileVideo, 'pink'),
  mp3: look(FileAudio, 'pink'),
  wav: look(FileAudio, 'pink'),
  ogg: look(FileAudio, 'pink'),
  csv: look(FileSpreadsheet, 'green'),
  xls: look(FileSpreadsheet, 'green'),
  xlsx: look(FileSpreadsheet, 'green'),
  zip: look(FileArchive, 'muted'),
  tar: look(FileArchive, 'muted'),
  gz: look(FileArchive, 'muted'),
  tgz: look(FileArchive, 'muted'),
  rar: look(FileArchive, 'muted'),
  '7z': look(FileArchive, 'muted'),
  woff: look(FileType, 'muted'),
  woff2: look(FileType, 'muted'),
  ttf: look(FileType, 'muted'),
  otf: look(FileType, 'muted')
}

const PLAIN_FILE = look(File, 'muted')

export function fileLook(path: string): Look {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const byName = BY_NAME[name]
  if (byName) return byName
  // .env, .env.local, .env.production: secrets, whatever comes after.
  if (name === '.env' || name.startsWith('.env.')) return look(KeyRound, 'yellow')
  if (name.startsWith('dockerfile')) return look(Container, 'blue')
  const dot = name.lastIndexOf('.')
  return (dot > 0 && BY_EXTENSION[name.slice(dot + 1)]) || PLAIN_FILE
}

const FOLDERS: Record<string, Look> = {
  src: look(FolderCode, 'blue'),
  lib: look(FolderCode, 'blue'),
  app: look(FolderCode, 'blue'),
  components: look(FolderCode, 'cyan'),
  scripts: look(FolderCog, 'orange'),
  bin: look(FolderCog, 'orange'),
  tools: look(FolderCog, 'orange'),
  config: look(FolderCog, 'purple'),
  '.vscode': look(FolderCog, 'blue'),
  '.kiro': look(FolderCog, 'purple'),
  '.github': look(FolderGit2, 'git'),
  '.git': look(FolderGit2, 'git'),
  test: look(FolderCheck, 'green'),
  tests: look(FolderCheck, 'green'),
  __tests__: look(FolderCheck, 'green'),
  e2e: look(FolderCheck, 'green'),
  spec: look(FolderCheck, 'green'),
  node_modules: look(FolderArchive, 'muted'),
  dist: look(FolderArchive, 'muted'),
  build: look(FolderArchive, 'muted'),
  out: look(FolderArchive, 'muted'),
  coverage: look(FolderArchive, 'muted'),
  vendor: look(FolderArchive, 'muted')
}

/** A folder that is its own repository (a submodule) shows it, whatever its name. */
export function folderLook(name: string, open: boolean, repository: boolean): Look {
  if (repository) return look(FolderGit2, 'git')
  const special = FOLDERS[name.toLowerCase()]
  if (special) return special
  return look(open ? FolderOpen : Folder, 'folder')
}

export function FileIcon({ path }: { path: string }) {
  const { Icon, tone } = fileLook(path)
  return <Icon size={13} className={`file-icon tone-${tone}`} aria-hidden />
}

export function FolderIcon({ name, open, repository = false }: { name: string; open: boolean; repository?: boolean }) {
  const { Icon, tone } = folderLook(name, open, repository)
  return <Icon size={13} className={`file-icon tone-${tone}`} aria-hidden />
}
