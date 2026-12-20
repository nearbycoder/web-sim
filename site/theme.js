// This script runs before the first paint. A shared theme link previews a
// color scheme without changing the saved choice on the visitor's device.
(() => {
  const key = 'web-sim:site:theme'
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
  const preview = () => new URL(location.href).searchParams.get('theme')
  let mode = valid(preview()) ? preview() : saved()
  let toggle, buttons
  function apply() {
    const dark = mode === 'system' ? system.matches : mode === 'dark'
    root.dataset.theme = dark ? 'dark' : 'light'
    tint.content = dark ? '#0e0d1b' : '#fbfbff'
    if (!toggle) return
    const label = dark ? 'Switch to light mode' : 'Switch to dark mode'
    toggle.setAttribute('aria-label', label)
    toggle.title = label
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.mode === mode))
  }
  function choose(value) {
    mode = value
    apply()
    try {
      if (mode === 'system') localStorage.removeItem(key)
      else localStorage.setItem(key, mode)
    } catch {} // The switch still works in a storage-restricted tab.
    if (preview() !== null) {
      const url = new URL(location.href)
      url.searchParams.delete('theme')
      history.replaceState(history.state, '', url)
    }
  }
  apply()
  document.addEventListener('DOMContentLoaded', () => {
    toggle = document.querySelector('#theme-toggle')
    buttons = document.querySelectorAll('.themes button')
    toggle.addEventListener('click', () => choose(root.dataset.theme === 'light' ? 'dark' : 'light'))
    for (const button of buttons) button.addEventListener('click', () => choose(button.dataset.mode))
    apply()
  })
  system.addEventListener('change', apply)
  window.addEventListener('storage', event => {
    if ((event.key === key || event.key === null) && !valid(preview())) {
      mode = saved()
      apply()
    }
  })
})()
