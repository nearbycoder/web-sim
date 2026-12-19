import {
  createElement, Bell, LockKeyhole, PlusSquare, Camera, Check, ChevronLeft, ChevronRight, ChevronsUpDown, Circle, CircleHelp,
  ExternalLink, FoldHorizontal, Keyboard, LayoutGrid, Maximize, Minimize, Minus, Moon, Sun, PanelLeftClose,
  PanelLeftOpen, PanelsLeftRight, Plus, RotateCcw, RotateCwSquare, Search, SlidersHorizontal,
  Smartphone, Square, Tablet, UnfoldHorizontal, Volume2, VolumeX, X,
} from 'lucide'
import type { Device } from './types'
import { deviceRules } from '../runtime/devices.mjs'
import { windowView } from './presentation'

const icons = {
  Bell, LockKeyhole, PlusSquare, Camera, Check, ChevronLeft, ChevronRight, ChevronsUpDown, Circle, CircleHelp, ExternalLink,
  FoldHorizontal, Keyboard, LayoutGrid, Maximize, Minimize, Minus, Moon, Sun, PanelLeftClose, PanelLeftOpen,
  PanelsLeftRight, Plus, RotateCcw, RotateCwSquare, Search, SlidersHorizontal, Smartphone,
  Square, Tablet, UnfoldHorizontal, Volume2, VolumeX, X,
}
export function icon(name: keyof typeof icons, size = 18) {
  return createElement(icons[name], { width: size, height: size, 'aria-hidden':'true','stroke-width':1.8 })
}
export function symbol(device: Device) { return icon(deviceRules.model_icon(!!device.inner,device.family)) }
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (className) node.className = className
  return node
}
export function button(text: string, click: () => void, className = '') {
  const node = el('button', text, className); node.onclick = click; return node
}
export function press(node: HTMLElement, yes: boolean) { node.setAttribute('aria-pressed', String(yes)) }
let toastTimer = 0
export function notice(text: string) {
  $('toast').textContent = text; $('toast').hidden = false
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
export function appendRow(table:HTMLElement,name:string,value:string|HTMLElement) {
  const div=el('div'), dd=el('dd')
  dd.append(value); div.append(el('dt',name),dd); table.append(div)
  return dd
}
export function describe(rows: string[][], shortcuts = false) {
  const dl = el('dl')
  for (const [name,value] of rows) appendRow(dl,name,shortcuts?el('kbd',value):value)
  return dl
}
export function help(shortcuts: boolean) { windowView.help(shortcuts) }
