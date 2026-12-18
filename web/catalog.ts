import { devices, metrics } from '../runtime/devices.mjs'
import { $, button, el, icon, press, symbol } from './dom'
import { supportsPlatform } from '../runtime/platforms.mjs'
import type { Device, App } from './types'

export function catalog(current: () => Device, select: (d: Device) => void, active: () => App | undefined) {
  const dialog = $<HTMLDialogElement>('catalog')
  const query = $<HTMLInputElement>('query')
  let filter = 'All'
  const render = () => {
    const app = active()
    const ios = !app || supportsPlatform(app,'ios')
    const android = !app || supportsPlatform(app,'android')
    const filters = ios && android ? ['All','iPhone','iPad','Android'] :
      ios ? ['All','iPhone','iPad'] : ['All','Phones','Tablets']
    dialog.querySelector('h1')!.textContent = ios && android ? 'Choose a device' :
      ios ? 'Choose an iOS device' : 'Choose an Android device'
    $('filters').replaceChildren(...filters.map(name => {
      const tab = button(name, () => { filter = name; render() })
      press(tab, name === filter)
      return tab
    }))
    const results = $('results')
    results.replaceChildren()
    const term = query.value.toLowerCase().replace(/[×x\s″"-]/g,'')
    for (const group of ['iPhone','iPad','Phones','Tablets']) {
      const found = devices.filter(d => (!app || supportsPlatform(app,d.os)) && d.family === group && (filter === 'All' || filter === group ||
        (filter === 'Android' && d.os === 'android'))).filter(d => {
          const m = metrics(d)
          const extra = d.inner ? 'fold open closed ' + metrics(d,true).px + metrics(d,true).py : ''
          return [d.name,d.os,d.name + ' ' + d.os, m.width + ' ' + m.height,m.px + ' ' + m.py, extra]
            .some(s => s.toLowerCase().replace(/[×x\s″"-]/g,'').includes(term))
        })
      if (!found.length) continue
      results.append(el('h2', (group.startsWith('i') ? '' : 'Android ') + group))
      for (const d of found) {
        const m = metrics(d)
        const row = button('', () => { dialog.close(); select(d) })
        const selected = current().id === d.id
        press(row, selected)
        row.append(symbol(d),el('b',d.name),el('small',m.px + ' × ' + m.py))
        if (selected) row.append(icon('Check',16))
        results.append(row)
      }
    }
    if (!results.childElementCount) results.append(el('p','No devices match your search.'))
    results.scrollTop = 0
  }
  query.oninput = render
  query.onkeydown = event => {
    if (event.key === 'Enter') $('results').querySelector('button')?.click()
    if (event.key === 'ArrowDown') { event.preventDefault(); $('results').querySelector('button')?.focus() }
  }
  dialog.onkeydown = event => {
    if (!(event.target instanceof HTMLButtonElement) || !event.target.closest('#results')) return
    const buttons = Array.from($('results').querySelectorAll('button'))
    const index = buttons.indexOf(event.target)
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      const next = buttons[index + (event.key === 'ArrowUp' ? -1 : 1)]
      if (next) next.focus()
      else query.focus()
    }
  }
  return () => {
    filter = 'All'
    query.value = ''
    render()
    dialog.showModal()
    query.focus()
    $('results').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'center'})
  }
}
