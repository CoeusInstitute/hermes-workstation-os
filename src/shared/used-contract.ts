// Every gateway method and event this shell depends on. tests/contract.test.ts fails when Hermes drops one,
// and main refuses any method that is not listed here.
export const USED_METHODS = [
  'session.list', 'session.transcript',
  'session.create', 'session.resume', 'session.detach', 'session.interrupt', 'session.redirect', 'config.get', 'prompt.submit',
  'approval.respond', 'clarify.respond', 'connection.respond', 'connectors.operation.status', 'connectors.operation.wake', 'session.mutate',
  'model.options', 'cron.manage', 'delegation.status',
  'commands.catalog', 'session.context_breakdown',
  'complete.slash', 'slash.exec', 'image.attach_bytes', 'media.attach', 'file.attach',
  'complete.path', 'session.steer', 'prompt.cancel', 'prompt.resolve_unknown', 'prompt.steer_queued', 'prompt.replace_queued',
  'plugins.manage', 'session.control.read', 'session.control', 'image.detach',
  'vault.list', 'vault.sources', 'vault.source.set', 'vault.add', 'vault.remove', 'vault.unlock', 'vault.lock',
  'wake.start', 'wake.stop', 'wake.pause', 'wake.resume', 'wake.status'
] as const

// Methods only the main process calls, behind its own checks (src/main/settings.ts). `cli.exec` runs any Hermes command,
// so the window must never reach it: main builds the few fixed command lines itself and validates every variable part.
// `llm.oneshot` writes a commit message (src/main/project.ts) and parallel conversational voice narration (src/main/voice.ts): main shapes the bounded prompt so the window never sends arbitrary raw instructions.
export const MAIN_METHODS = ['cli.exec', 'runtime.describe', 'llm.oneshot'] as const

export const USED_EVENTS = [
  'gateway.ready', 'error', 'sessions.changed', 'session.title', 'session.info', 'session.usage', 'cron.changed',
  'message.start', 'message.delta', 'message.interim', 'message.complete', 'reasoning.delta', 'thinking.delta', 'status.update',
  'tool.start', 'tool.generating', 'tool.progress', 'tool.complete', 'todo.updated',
  'subagent.spawn_requested', 'subagent.start', 'subagent.thinking', 'subagent.tool', 'subagent.progress', 'subagent.complete',
  'moa.progress', 'moa.phase', 'moa.aggregating',
  'request.cancel', 'approval.cancelled', 'connection.request', 'connection.update', 'preview.open', 'preview.close', 'review.summary', 'session.reclaimed', 'notification.show', 'notification.clear', 'session.control.update', 'plugin.card', 'wake.detected', 'prompt.suggestion'
] as const

export const isAllowedMethod = (method: string): boolean => (USED_METHODS as readonly string[]).includes(method)
