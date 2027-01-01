/** The message of an error that crossed from the main process: without Electron's "Error invoking remote method ..." prefix, and out of
 *  the JSON (`{"gw":{message,code,data}}`) main wraps a gateway error in because custom error fields do not survive the crossing. */
export const ipcMessage = (error: unknown): string => {
  const text = String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  const at = text.indexOf('{"gw":')
  if (at < 0) return text
  try { return String(JSON.parse(text.slice(at)).gw.message) } catch { return text }
}
