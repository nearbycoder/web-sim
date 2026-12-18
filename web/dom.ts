import {
  createElement, Bell, LockKeyhole, PlusSquare, Camera, Check, ChevronLeft, ChevronRight, ChevronsUpDown, Circle, CircleHelp,
  ExternalLink, FoldHorizontal, Keyboard, LayoutGrid, Maximize, Minimize, Minus, PanelLeftClose,
  PanelLeftOpen, PanelsLeftRight, Plus, RotateCcw, RotateCwSquare, Search, Signal, SlidersHorizontal,
  Smartphone, Square, Tablet, UnfoldHorizontal, Volume2, VolumeX, Wifi, X,
} from 'lucide'
import type { Device } from './types'

const icons = {
  Bell, LockKeyhole, PlusSquare, Camera, Check, ChevronLeft, ChevronRight, ChevronsUpDown, Circle, CircleHelp, ExternalLink,
  FoldHorizontal, Keyboard, LayoutGrid, Maximize, Minimize, Minus, PanelLeftClose, PanelLeftOpen,
  PanelsLeftRight, Plus, RotateCcw, RotateCwSquare, Search, Signal, SlidersHorizontal, Smartphone,
  Square, Tablet, UnfoldHorizontal, Volume2, VolumeX, Wifi, X,
}
export function icon(name: keyof typeof icons, size = 18) {
  return createElement(icons[name], { width: size, height: size, 'aria-hidden':'true','stroke-width':1.8 })
}
export function symbol(device: Device) {
  return icon(device.inner ? 'PanelsLeftRight' : device.family === 'iPad' || device.family === 'Tablets' ? 'Tablet' : 'Smartphone')
}
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (className) node.className = className
  return node
}
export function button(text: string, click: () => void, className = '') {
  const node = el('button', text, className)
  node.onclick = click
  return node
}
export function press(node: HTMLElement, yes: boolean) {
  node.setAttribute('aria-pressed', String(yes))
}
let toastTimer = 0
export function notice(text: string) {
  $('toast').textContent = text
  $('toast').hidden = false
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => $('toast').hidden = true, 2500)
}
export function setup() {
  document.querySelectorAll<HTMLElement>('[data-icon]').forEach(node => {
    node.replaceChildren(icon(node.dataset.icon as keyof typeof icons))
  })
  document.querySelectorAll<HTMLDialogElement>('dialog').forEach(dialog => {
    dialog.querySelector<HTMLButtonElement>('[data-close]')!.onclick = () => dialog.close()
    dialog.addEventListener('click', e => {
      const b = dialog.getBoundingClientRect()
      if (e.target === dialog && (e.clientX < b.left || e.clientY < b.top || e.clientX > b.right || e.clientY > b.bottom)) dialog.close()
    })
  })
}
export function describe(rows: string[][], shortcuts = false) {
  const dl = el('dl')
  for (const [name, value] of rows) {
    const div = el('div'), dd = el('dd')
    dd.append(shortcuts ? el('kbd',value) : value)
    div.append(el('dt',name),dd)
    dl.append(div)
  }
  return dl
}
export function help(shortcuts: boolean) {
  const dialog = $<HTMLDialogElement>('help')
  const copy = $('help-copy')
  dialog.querySelector('h1')!.textContent = shortcuts ? 'Keyboard shortcuts' : 'How Web Sim works'
  if (shortcuts) {
    copy.replaceChildren(describe([
      ['Choose a device','D'], ['Rotate','O'], ['Fold or unfold','U'], ['Toggle sound','M'],
      ['Restart app','R'], ['Save screenshot','S'], ['Device settings','I'], ['Full screen','F'],
      ['Zoom','+ / −'], ['Fit to window','0'], ['Show shortcuts','?'],
    ],true))
  } else {
    const more = el('a', 'Read the Peach white paper')
    more.href = 'https://peachsim.com/why'
    more.target = '_blank'
    more.rel = 'noreferrer'
    more.append(icon('ExternalLink',14))
    copy.replaceChildren(
      el('p','Choose an app and a screen size. Rotate or open a foldable to see how the current screen adapts. Fit changes the preview zoom while screenshots keep the app’s full render size.'),
      el('b','iOS'),
      el('p','Drop an unencrypted development IPA here or use Apps +. The original ARM64 code runs in a WebAssembly CPU. Support for iOS APIs and SwiftUI layout is partial. Imports stay in this browser.'),
      el('b','Android and Unity'),
      el('p','Compose builds run locally with Kotlin/Wasm. Unity apps run their browser exports. Installed APKs are available separately on a configured reference emulator. System services and hardware are simulated.'),
      more,
    )
  }
  dialog.showModal()
}
