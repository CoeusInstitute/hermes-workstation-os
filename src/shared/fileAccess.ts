/**
 * Uploads are intercepted so the Workstation's explorer answers them (`main/uploads.ts`), and Chromium cancels the File System
 * Access pickers while that is on. This runs in the page's own world: each of the three asks for the interception to be lifted,
 * then opens Windows' window as it always did. A Proxy keeps each one looking like the browser's own function.
 * `key` names the events and differs on every load, so a page has nothing fixed to look for.
 */
export const fileAccessScript = (key: string): string => `;(() => {
  for (const name of ['showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker']) {
    const native = window[name]
    if (typeof native !== 'function') continue
    window[name] = new Proxy(native, { apply: (target, self, args) => new Promise(go => {
      const ready = () => { removeEventListener('${key}ready', ready); go() }
      addEventListener('${key}ready', ready)
      dispatchEvent(new Event('${key}ask'))
      setTimeout(ready, 1000)
    }).then(() => Reflect.apply(target, self, args)).finally(() => dispatchEvent(new Event('${key}done'))) })
  }
})()`
