import { BookOpen, Bot, Brain, CalendarClock, Code, Database, FilePen, FileText, Globe, Image, ListChecks, MessageCircleQuestion, MousePointerClick, Plug, Search, SquareTerminal, Wrench, type LucideIcon } from 'lucide-react'

/** The kind of work a tool call is, read from the tool's name. First match wins, so the specific names come before the
 *  broad ones (`search_files` is a search, not a file read; `session_search` is a search, not memory). */
const KINDS: Array<[RegExp, LucideIcon, string]> = [
  [/search|^tool_describe$|^skills_list$/, Search, 'Search'],
  [/^(terminal|process_manage)$|powershell|shell/, SquareTerminal, 'Terminal'],
  [/^execute_code$|wolfram/i, Code, 'Code'],
  [/^(write_file|patch)$|edit/, FilePen, 'Edit a file'],
  [/^read_file$|file|pdf|docx/, FileText, 'Read a file'],
  [/^computer_use$|^tab_|click|desktop_ui/, MousePointerClick, 'Use the screen'],
  [/web|browser|url|extract|navigate/, Globe, 'Web'],
  [/skill/, BookOpen, 'Skill'],
  [/memory|honcho|vault|conclude/, Database, 'Memory'],
  [/delegate|subagent|agent/, Bot, 'Sub-agent'],
  [/vision|image|video|screenshot/, Image, 'Image'],
  [/clarify|approval/, MessageCircleQuestion, 'Question'],
  [/todo/, ListChecks, 'To-do list'],
  [/cron|schedule/, CalendarClock, 'Schedule'],
  [/^mcp__|connector|supabase|vercel/, Plug, 'Connected service']
]

export const toolKind = (name?: string | null): { Icon: LucideIcon; label: string } => {
  const hit = name ? KINDS.find(([test]) => test.test(name)) : undefined
  return hit ? { Icon: hit[1], label: hit[2] } : { Icon: Wrench, label: 'Tool' }
}

/** The small icon that starts a process line in the transcript: what kind of step this is, read before the words. */
export function StepIcon({ name, thought = false, className = '' }: { name?: string | null; thought?: boolean; className?: string }) {
  const { Icon, label } = thought ? { Icon: Brain, label: 'Thought' } : toolKind(name)
  return <span title={`Kind of step: ${label}`} className={`inline-flex shrink-0 ${className}`}><Icon size={12} strokeWidth={1.5} aria-hidden="true" /></span>
}
