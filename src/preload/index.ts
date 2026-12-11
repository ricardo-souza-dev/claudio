import { contextBridge, ipcRenderer } from 'electron'
import type { UniApi, UniEvent } from '../shared/types'

const call =
  <Args extends unknown[], Result>(channel: string) =>
  (...args: Args): Promise<Result> =>
    ipcRenderer.invoke(channel, ...args)

const api: UniApi = {
  platform: process.platform,
  updates: { status: call('updates.status'), check: call('updates.check'), download: call('updates.download'), install: call('updates.install') },
  prefs: { get: call('prefs.get'), set: call('prefs.set') },
  providers: {
    list: call('providers.list'),
    setKey: call('providers.setKey'),
    setBaseUrl: call('providers.setBaseUrl'),
    addCustom: call('providers.addCustom'),
    removeCustom: call('providers.removeCustom'),
    test: call('providers.test')
  },
  models: { list: call('models.list') },
  activity: { list: call('activity.list') },
  spending: { list: call('spending.list') },
  restore: {
    list: call('restore.list'),
    revert: call('restore.revert')
  },
  threads: {
    list: call('threads.list'),
    get: call('threads.get'),
    create: call('threads.create'),
    remove: call('threads.remove'),
    setArchived: call('threads.setArchived'),
    rename: call('threads.rename'),
    setWorkspace: call('threads.setWorkspace'),
    setModel: call('threads.setModel')
  },
  chat: { send: call('chat.send'), compact: call('chat.compact'), stop: call('chat.stop'), respond: call('chat.respond'), answer: call('chat.answer'), pending: call('chat.pending') },
  mcp: { list: call('mcp.list'), add: call('mcp.add'), remove: call('mcp.remove'), reconnect: call('mcp.reconnect') },
  skills: { list: call('skills.list'), create: call('skills.create'), open: call('skills.open') },
  terminal: {
    list: call('terminal.list'), create: call('terminal.create'), read: call('terminal.read'),
    write: call('terminal.write'), resize: call('terminal.resize'), close: call('terminal.close')
  },
  github: {
    ci: call('github.ci'), ciFix: call('github.ciFix'), issues: call('github.issues'), startIssue: call('github.startIssue'), review: call('github.review'),
    draftCounts: call('github.draftCounts'), drafts: call('github.drafts'), addDraft: call('github.addDraft'), updateDraft: call('github.updateDraft'), removeDraft: call('github.removeDraft'),
    publishReview: call('github.publishReview')
  },
  processes: {
    list: call('processes.list'), start: call('processes.start'), stop: call('processes.stop'), restart: call('processes.restart'),
    remove: call('processes.remove'), read: call('processes.read'), suggestions: call('processes.suggestions')
  },
  preview: {
    state: call('preview.state'), open: call('preview.open'), reload: call('preview.reload'), back: call('preview.back'), forward: call('preview.forward'),
    setWidth: call('preview.setWidth'), place: call('preview.place'), logs: call('preview.logs'), clearLogs: call('preview.clearLogs'), openExternal: call('preview.openExternal'),
    remembered: call('preview.remembered'), setOpen: call('preview.setOpen')
  },
  attachments: { preview: call('attachments.preview') },
  project: {
    repos: call('project.repos'),
    git: call('project.git'),
    act: call('project.act'),
    diff: call('project.diff'),
    prs: call('project.prs'),
    createPr: call('project.createPr'),
    checkoutPr: call('project.checkoutPr'),
    commitMessage: call('project.commitMessage'),
    magicPr: call('project.magicPr'),
    renameEntry: call('project.renameEntry'),
    copyEntries: call('project.copyEntries'),
    trashEntry: call('project.trashEntry'),
    files: call('project.files'),
    checkSuggestions: call('project.checkSuggestions'),
    directory: call('project.directory'),
    read: call('project.read'),
    image: call('project.image'),
    write: call('project.write'),
    existingFiles: call('project.existingFiles'),
    open: call('project.open'),
    prototypes: call('project.prototypes'),
    openPrototype: call('project.openPrototype'),
    openPage: call('project.openPage')
  },
  system: {
    pickFolder: call('system.pickFolder'),
    cloneRepository: call('system.cloneRepository'),
    openExternal: call('system.openExternal'),
    copyText: call('system.copyText'),
    toolCount: call('system.toolCount')
  },
  on(listener) {
    const wrapped = (_event: unknown, event: UniEvent): void => listener(event)
    ipcRenderer.on('uni:event', wrapped)
    return () => ipcRenderer.removeListener('uni:event', wrapped)
  }
}

contextBridge.exposeInMainWorld('uni', api)
