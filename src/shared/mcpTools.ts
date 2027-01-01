// Per-tool MCP gating, matching native Desktop's `lib/mcp-tool-filter.ts` and the runtime's
// `_register_server_tools`: `include` wins, no filter means all, an empty `exclude` is dropped,
// an empty `include` stays (block-all).
export interface McpToolsFilter {
  include?: string[]
  exclude?: string[]
}

export interface McpToolsCarrier {
  tools?: unknown
}

const asNames = (value: unknown): string[] | undefined => {
  const names: unknown = typeof value === 'string' ? [value] : value
  return Array.isArray(names) ? names.filter((v): v is string => typeof v === 'string' && v.trim() !== '') : undefined
}

function toolsObject(server: McpToolsCarrier | null | undefined): Record<string, unknown> {
  const tools = server?.tools
  return tools && typeof tools === 'object' && !Array.isArray(tools) ? (tools as Record<string, unknown>) : {}
}

export function readToolsFilter(server: McpToolsCarrier | null | undefined): McpToolsFilter {
  const tools = toolsObject(server)
  return { exclude: asNames(tools.exclude), include: asNames(tools.include) }
}

export function isToolEnabled(server: McpToolsCarrier | null | undefined, name: string): boolean {
  const { exclude, include } = readToolsFilter(server)
  if (include !== undefined) return include.includes(name)
  return !exclude?.includes(name)
}

/** The filter after flipping one tool, keeping the mode (include when the key exists, else exclude). */
export function toggleToolInServer(server: McpToolsCarrier, name: string): McpToolsFilter {
  const { exclude, include } = readToolsFilter(server)
  const key = include !== undefined ? 'include' : 'exclude'
  const current = (key === 'include' ? include : exclude) ?? []
  const names = current.includes(name) ? current.filter(n => n !== name) : [...current, name]
  if (key === 'include') return { include: names }
  return names.length ? { exclude: names } : {}
}
