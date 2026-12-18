// Pre-paint: apply the saved appearance before React loads. Same key and shape as src/renderer/ui/appearance.ts.
// A classic script from the page's own origin, so the policy needs no 'unsafe-inline' for scripts.
try {
  var a = JSON.parse(localStorage.getItem('hermes-workstation:v1:appearance') || '{}')
  if (a.mode === 'light' || a.mode === 'dark') document.documentElement.dataset.mode = a.mode
  if (a.tone === 'warm' || a.tone === 'cool') document.documentElement.dataset.tone = a.tone
  document.documentElement.classList.toggle('dark', document.documentElement.dataset.mode === 'dark')
} catch (e) {}
