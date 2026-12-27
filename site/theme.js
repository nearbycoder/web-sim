// This script runs before the first paint. A shared theme link previews a
// color scheme without changing the saved choice on the visitor's device.
// The published page copies this file verbatim into an inline classic script,
// where external modules cannot be awaited. Embedders that have loaded
// runtime/wasm/site-guest-core.mjs can install it as
// globalThis.__webSimSiteGuestCore; otherwise the identical pure fallback
// below keeps the standalone <script> working.
(() => {
  const core = globalThis.__webSimSiteGuestCore || null
  const coreText = (name, args, fallback) => {
    if (!core || typeof core[name] !== 'function') return fallback
    try {
      const value = core[name](...args)
      return typeof value === 'string' ? value : fallback
    } catch {
      return fallback
    }
  }
  const coreBool = (name, args, fallback) => {
    if (!core || typeof core[name] !== 'function') return fallback
    try {
      const value = core[name](...args)
      return typeof value === 'boolean' ? value : fallback
    } catch {
      return fallback
    }
  }
  const key = coreText('theme_key', [], 'web-sim:site:theme') || 'web-sim:site:theme'
  const system = matchMedia('(prefers-color-scheme: dark)')
  const root = document.documentElement
  const tint = document.querySelector('meta[name="theme-color"]')
  const valid = value => value === 'dark' || value === 'light'
  function saved() {
    try {
      const value = localStorage.getItem(key)
      if (valid(value)) return value
    } catch {}
    return 'system'
  }
  function preview() {
    const href = String(location.href)
    if (core && typeof core.theme_preview_present === 'function' && typeof core.theme_preview === 'function') {
      try {
        if (!core.theme_preview_present(href)) return null
        return core.theme_preview(href)
      } catch {}
    }
    return new URL(location.href).searchParams.get('theme')
  }
  let mode = coreText('theme_init_mode', [String(location.href), saved()],
    valid(preview()) ? preview() : saved())
  if (mode !== 'system' && !valid(mode)) mode = 'system'
  let toggle, buttons
  function apply() {
    const fallbackDark = mode === 'system' ? system.matches : mode === 'dark'
    const resolved = coreText('theme_resolved', [mode, !!system.matches], fallbackDark ? 'dark' : 'light')
    const dark = resolved === 'dark'
    root.dataset.theme = dark ? 'dark' : 'light'
    tint.content = coreText('theme_tint', [dark], dark ? '#0e0d1b' : '#fbfbff')
    if (!toggle) return
    const label = coreText('theme_label', [dark],
      dark ? 'Switch to light mode' : 'Switch to dark mode')
    toggle.setAttribute('aria-label', label)
    toggle.title = label
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.mode === mode))
  }
  function choose(value) {
    mode = value
    apply()
    try {
      const stored = coreText('theme_storage_mode', [mode], mode === 'system' ? '' : mode)
      if (!stored) localStorage.removeItem(key)
      else localStorage.setItem(key, stored)
    } catch {} // The switch still works in a storage-restricted tab.
    if (preview() !== null) {
      let url
      const removed = coreText('theme_remove_preview', [String(location.href)], '')
      if (removed) {
        try { url = new URL(removed) } catch {}
      }
      if (!url) {
        url = new URL(location.href)
        url.searchParams.delete('theme')
      }
      history.replaceState(history.state, '', url)
    }
  }
  apply()
  document.addEventListener('DOMContentLoaded', () => {
    toggle = document.querySelector('#theme-toggle')
    buttons = document.querySelectorAll('.themes button')
    toggle.addEventListener('click', () => {
      const current = root.dataset.theme === 'light' ? 'light' : 'dark'
      choose(coreText('theme_toggle', [current], current === 'light' ? 'dark' : 'light'))
    })
    for (const button of buttons) button.addEventListener('click', () => choose(button.dataset.mode))
    apply()
  })
  system.addEventListener('change', apply)
  window.addEventListener('storage', event => {
    const fallback = (event.key === key || event.key === null) && !valid(preview())
    const refresh = coreBool('theme_storage_refresh',
      [event.key ?? '', String(location.href)], fallback)
    if (refresh) {
      mode = saved()
      apply()
    }
  })
})()
