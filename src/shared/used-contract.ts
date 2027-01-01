// Every gateway method and event this shell depends on. tests/contract.test.ts fails when Hermes drops one,
// and main refuses any method that is not listed here.
export const USED_METHODS = [
  'session.list', 'session.transcript',
  'session.create', 'session.resume', 'session.detach', 'session.interrupt', 'session.redirect', 'config.get', 'prompt.submit',
  'approval.respond', 'approval.pending', 'clarify.respond', 'connection.respond', 'connectors.operation.status', 'connectors.operation.wake', 'session.mutate',
  'model.options', 'cron.manage', 'delegation.status', 'subagent.interrupt',
  'commands.catalog', 'session.context_breakdown',
  'complete.slash', 'slash.exec', 'image.attach_bytes', 'media.attach', 'file.attach',
  'complete.path', 'session.steer', 'prompt.cancel', 'prompt.resolve_unknown', 'prompt.steer_queued', 'prompt.replace_queued', 'prompt.send_queued_next',
  'plugins.manage', 'session.control.read', 'session.control', 'image.detach', 'process.list', 'process.kill',
  'vault.list', 'vault.sources', 'vault.source.set', 'vault.add', 'vault.remove', 'vault.unlock', 'vault.lock',
  'wake.start', 'wake.stop', 'wake.pause', 'wake.resume', 'wake.status',
  'provider.auth.status', 'reload.mcp',
  'inbox.list', 'inbox.read', 'session.foreign.list', 'session.foreign.preview', 'session.foreign.import',
  'session.history', 'prompt.btw', 'prompt.background', 'subagent.steer', 'subagent.tail',
  'projects.tree', 'projects.create', 'projects.update', 'projects.archive', 'projects.delete'
] as const

// Methods only the main process calls, behind its own checks (src/main/settings.ts). `cli.exec` runs any Hermes command,
// so the window must never reach it: main builds the few fixed command lines itself and validates every variable part.
// `provider.auth.refresh` swaps credentials into running conversations (src/main/gateway.ts takes a provider name, nothing else).
// `llm.oneshot` writes a commit message (src/main/project.ts) and parallel conversational voice narration (src/main/voice.ts): main shapes the bounded prompt so the window never sends arbitrary raw instructions.
export const MAIN_METHODS = ['cli.exec', 'runtime.describe', 'llm.oneshot', 'provider.auth.refresh'] as const

export const USED_EVENTS = [
  'gateway.ready', 'error', 'sessions.changed', 'session.title', 'session.info', 'session.usage', 'cron.changed',
  'message.start', 'message.delta', 'message.interim', 'message.complete', 'reasoning.delta', 'reasoning.started', 'thinking.delta', 'status.update',
  'tool.start', 'tool.generating', 'tool.complete', 'todo.updated',
  'subagent.spawn_requested', 'subagent.start', 'subagent.thinking', 'subagent.tool', 'subagent.progress', 'subagent.complete',
  'moa.progress', 'moa.phase', 'moa.aggregating',
  'request.cancel', 'approval.cancelled', 'connection.request', 'connection.update', 'preview.open', 'preview.close', 'review.summary', 'session.reclaimed', 'notification.show', 'notification.clear', 'session.control.update', 'plugin.card', 'wake.detected', 'prompt.suggestion', 'provider.auth.changed',
  'reasoning.available', 'tool.progress', 'btw.complete', 'background.complete', 'skills.changed', 'notice',
  'projects.changed'
] as const

/** Newer than the official Hermes release (1.1.2). Each has a fallback where it is used, so an older Hermes may lack it. Nothing else may be missing there. */
export const NEWER_THAN_RELEASE = ['prompt.send_queued_next', 'reasoning.started'] as const

export const isAllowedMethod = (method: string): boolean => (USED_METHODS as readonly string[]).includes(method)
