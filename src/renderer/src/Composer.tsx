import { ArrowUp, BookOpen, ChevronDown, FileText, Paperclip, Square, X } from 'lucide-react'
import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react'
import { EFFORT_LEVELS, modelKey, type Effort, type ModelInfo, type ModelRef, type OutgoingAttachment, type PermissionMode } from '../../shared/types'
import { SKILL_SOURCE_INFO, skillCommand, skillKey, slashMatches, slashQuery, usableSkill, type SkillInfo } from '../../shared/skills'
import { formatFileSize, modelLabel } from './format'
import { EffortPicker } from './EffortPicker'
import { ProfilePicker } from './ProfilePicker'
import { PermissionPicker } from './PermissionPicker'

export interface ComposerHandle {
  focus(): void
  /** What is being written, for estimates about the next message. */
  draft(): { text: string; hasImages: boolean }
  /** Adds text after what is already written, without sending: the person reviews it first. */
  prefill(text: string): void
}

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
/** Sent to models as they are. Anything else must be readable as text. */
const NATIVE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'])

function readAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo.'))
    reader.readAsDataURL(file)
  })
}

interface Pending extends OutgoingAttachment {
  id: number
  size: number
}

interface ComposerProps {
  model: ModelRef | null
  autoModel: boolean
  models: ModelInfo[]
  profile: 'economy' | 'balanced' | 'performance'
  onProfileChange(profile: 'economy' | 'balanced' | 'performance'): void
  effort: Effort | null
  /** The conversation already has answers, so a different effort loses the prompt cache once. */
  inConversation?: boolean
  permission: PermissionMode
  running: boolean
  /** The run waits on a question or a permission, answered in the card above. */
  asking?: boolean
  hasTools: boolean
  /** Offered by the / menu. A message that starts with /name sends that skill's instructions along. */
  skills?: SkillInfo[]
  meter: ReactNode
  onPickModel(): void
  onDraftChange(draft: { text: string; hasImages: boolean }): void
  onEffortChange(effort: Effort | null): void
  onPermissionChange(mode: PermissionMode): void
  onSend(text: string, attachments: OutgoingAttachment[]): void
  onQueue(text: string, attachments: OutgoingAttachment[]): void
  onStop(): void
}

const MAX_HEIGHT = 240
/** What the / menu shows at once; typing more of the name narrows it. */
const MAX_MENU_ITEMS = 8

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(props, ref) {
  const { model, autoModel, models, effort, permission, running, hasTools } = props
  const [text, setText] = useState('')
  const [pending, setPending] = useState<Pending[]>([])
  const [attachProblem, setAttachProblem] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const nextId = useRef(0)
  // The / menu: open while the box holds only /part-of-a-name, until Esc for that same text.
  const menuId = useId()
  const [menuIndex, setMenuIndex] = useState(0)
  const [dismissedAt, setDismissedAt] = useState<string | null>(null)
  const query = slashQuery(text)
  const offered = useMemo(() => (query === null ? [] : slashMatches(props.skills ?? [], query).slice(0, MAX_MENU_ITEMS)), [query, props.skills])
  const menuOpen = offered.length > 0 && dismissedAt !== text
  const active = Math.min(menuIndex, Math.max(0, offered.length - 1))
  useEffect(() => setMenuIndex(0), [query])
  const command = skillCommand(text)
  const recognized = command ? (props.skills ?? []).find((skill) => skill.name === command.name && usableSkill(skill) && skill.userInvocable) : undefined
  const chooseSkill = (skill: SkillInfo): void => {
    setText(`/${skill.name} `)
    setMenuIndex(0)
    area.current?.focus()
  }

  useImperativeHandle(
    ref,
    () => ({
      focus: () => area.current?.focus(),
      draft: () => ({ text, hasImages: pending.some((file) => file.mediaType.startsWith('image/')) }),
      prefill: (added) => {
        setText((current) => (current.trim() ? `${current.trimEnd()}\n\n${added}` : added))
        area.current?.focus()
      }
    }),
    [text, pending]
  )

  useLayoutEffect(() => {
    props.onDraftChange({ text, hasImages: pending.some((file) => file.mediaType.startsWith('image/')) })
  }, [text, pending, props.onDraftChange])

  const attach = async (files: File[]): Promise<void> => {
    setAttachProblem(null)
    const added: Pending[] = []
    for (const file of files) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setAttachProblem(`“${file.name}” é grande demais para anexar.`)
        continue
      }
      // Caught here so the message being written isn't lost to an error after sending.
      if (!NATIVE_TYPES.has(file.type) && new Uint8Array(await file.slice(0, 8000).arrayBuffer()).includes(0)) {
        setAttachProblem(`“${file.name}” é um arquivo binário. Anexe imagens, PDFs ou arquivos de texto.`)
        continue
      }
      // A pasted screenshot arrives with a generic name.
      const name = file.name && file.name !== 'image.png' ? file.name : `print-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.png`
      added.push({ id: nextId.current++, name, mediaType: file.type || 'text/plain', data: await readAsBase64(file), size: file.size })
    }
    setPending((current) => [...current, ...added])
  }

  const onPaste = (event: ClipboardEvent): void => {
    const files = [...event.clipboardData.files]
    if (files.length === 0) return
    event.preventDefault()
    void attach(files)
  }

  const onDrop = (event: DragEvent): void => {
    event.preventDefault()
    setDragging(false)
    void attach([...event.dataTransfer.files])
  }

  useLayoutEffect(() => {
    const element = area.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`
  }, [text])

  const auto = autoModel
  const blocker = !model && !auto ? 'Escolha um modelo' : null
  const hasText = text.trim().length > 0
  const hasContent = hasText || pending.length > 0
  const canSend = hasContent && !blocker

  const submit = (): void => {
    if (!canSend) return
    const files = pending.map(({ name, mediaType, data }) => ({ name, mediaType, data }))
    if (running) props.onQueue(text, files)
    else props.onSend(text, files)
    setText('')
    setPending([])
    setAttachProblem(null)
  }

  // Under "Automático" the model isn't known yet, so every level is offered and each model takes its closest.
  const current = models.find((entry) => model && modelKey(entry) === modelKey(model))
  const efforts = auto ? EFFORT_LEVELS : (current?.efforts ?? [])
  const placeholder = props.asking ? 'Escreva a próxima mensagem' : running ? 'Enter adiciona à fila' : 'O que vamos fazer?'

  return (
    <div className={`composer${running ? ' running' : ''}`}>
      <span className={`node composer-node${running ? ' pulse' : ''}`} aria-hidden />
      <div
        className={`composer-box${dragging ? ' dragging' : ''}`}
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        {menuOpen && (
          <div className="slash-menu" id={menuId} role="listbox" aria-label="Skills">
            <div className="slash-head"><span>Skills</span><span>↑ ↓ escolhe · Enter insere · Esc fecha</span></div>
            {offered.map((skill, index) => (
              <div
                key={skillKey(skill)}
                id={`${menuId}-${index}`}
                role="option"
                aria-selected={index === active}
                className={`slash-item${index === active ? ' on' : ''}`}
                onMouseDown={(event) => {
                  // Keeps the focus in the message box.
                  event.preventDefault()
                  chooseSkill(skill)
                }}
                onMouseMove={() => setMenuIndex(index)}
              >
                <span className="slash-name">/{skill.name}</span>
                {skill.argumentHint && <span className="slash-arg">{skill.argumentHint}</span>}
                <span className="slash-desc">{skill.description}</span>
                <span className="slash-origin">{SKILL_SOURCE_INFO[skill.source].origin === 'project' ? 'Projeto' : 'Você'}</span>
              </div>
            ))}
          </div>
        )}
        {pending.length > 0 && (
          <ul className="attachments" aria-label="Anexos">
            {pending.map((file) => (
              <li key={file.id} className="attachment" title={`${file.name} · ${formatFileSize(file.size)}`}>
                {file.mediaType.startsWith('image/') ? <img src={`data:${file.mediaType};base64,${file.data}`} alt="" /> : <FileText size={14} aria-hidden />}
                <span className="attachment-name">{file.name}</span>
                <button aria-label={`Remover anexo ${file.name}`} onClick={() => setPending((current) => current.filter((entry) => entry.id !== file.id))}>
                  <X size={11} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={area}
          value={text}
          rows={1}
          placeholder={placeholder}
          aria-label="Mensagem"
          aria-autocomplete="list"
          aria-controls={menuOpen ? menuId : undefined}
          aria-activedescendant={menuOpen ? `${menuId}-${active}` : undefined}
          onChange={(event) => setText(event.target.value)}
          onPaste={onPaste}
          onKeyDown={(event) => {
            if (menuOpen && !event.nativeEvent.isComposing) {
              const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
              if (step) {
                event.preventDefault()
                setMenuIndex((active + step + offered.length) % offered.length)
                return
              }
              if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
                event.preventDefault()
                chooseSkill(offered[active])
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                setDismissedAt(text)
                return
              }
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submit()
            }
          }}
        />
        <div className="composer-bar">
          <button className="icon-button" aria-label="Anexar arquivos" title="Anexar arquivos. Você também pode colar um print ou arrastar para cá." onClick={() => picker.current?.click()}>
            <Paperclip size={15} />
          </button>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            aria-label="Escolher arquivos"
            onChange={(event) => {
              void attach([...(event.target.files ?? [])])
              event.target.value = ''
            }}
          />
          {recognized && (
            <span className="composer-skill" title={recognized.description}>
              <BookOpen size={12} aria-hidden />
              Vai com a skill {recognized.name}{!command?.args && recognized.argumentHint ? ` · ${recognized.argumentHint}` : ''}
            </span>
          )}
          <div className="composer-spacer" />

          {running && hasContent ? (
            <button className="send" onClick={submit} aria-label="Adicionar à fila" title="Adicionar à fila (Enter)">
              <ArrowUp size={16} />
            </button>
          ) : running ? (
            <button className={`send stop${props.asking ? ' quiet' : ''}`} onClick={props.onStop} aria-label="Interromper" title="Interromper">
              <Square size={13} fill="currentColor" />
            </button>
          ) : (
            <button className="send" disabled={!canSend} onClick={submit} aria-label="Enviar" title={blocker ?? 'Enviar (Enter)'}>
              <ArrowUp size={16} />
            </button>
          )}
        </div>
      </div>

      {attachProblem && (
        <p className="result failed attach-problem" role="alert">
          {attachProblem}
        </p>
      )}

      <div className="composer-status">
        <button className="model-chip" onClick={props.onPickModel} title="Trocar de modelo (Ctrl+K)">
          {auto && <span className="model-chip-auto">Automático</span>}
          {(!auto || model) && <span className="model-chip-label">{model ? modelLabel(model, models) : 'Escolher modelo'}</span>}
          <ChevronDown size={13} aria-hidden />
        </button>

        {/* The profile only steers which model Automático picks; with a fixed model it does nothing. */}
        {auto && <ProfilePicker value={props.profile} onChange={props.onProfileChange} />}

        {efforts.length > 0 && (
          <EffortPicker value={effort} levels={efforts} cached={props.inConversation} onChange={props.onEffortChange} />
        )}

        {hasTools && (
          <PermissionPicker value={permission} disabled={running} onChange={props.onPermissionChange} />
        )}

        {props.meter}
      </div>
    </div>
  )
})
