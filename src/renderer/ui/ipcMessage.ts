/** The message of an error that crossed from the main process, without Electron's "Error invoking remote method ..." prefix. */
export const ipcMessage = (error: unknown): string => String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
