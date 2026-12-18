import { useBrowserHistory } from './browserHistory'
import { openFile } from './useTabs'

/** A finished browser or mail download is listed and announced, with a button that opens the file in the canvas, in the window whose page
 *  started it (main sends `browser:download` there). From a browser window of its own the file opens in the Workstation's canvas. */
export const watchDownloads = (): (() => void) => window.shell.onDownload(({ filename, path, failed }) => {
  useBrowserHistory.getState().recordDownload({ filename, path, failed })
  window.dispatchEvent(new CustomEvent('hw:toast', {
    detail: failed
      ? { text: `Download failed: ${filename}` }
      : { text: `Downloaded ${filename}`, actionLabel: 'Open in canvas', onAction: () => openFile(path) }
  }))
})
