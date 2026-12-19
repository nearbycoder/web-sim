import { $ } from './dom'
import { renderCatalog, windowView } from './presentation'
import type { Device, App } from './types'

export function catalog(current: () => Device, select: (d: Device) => void, active: () => App | undefined) {
  const dialog = $<HTMLDialogElement>('catalog'), query = $<HTMLInputElement>('query')
  let filter = 'All'
  const render = () => renderCatalog({
    device:current(),app:active(),filter,query:query.value,heading:dialog.querySelector('h1')!,
    tab(name) { filter=name; render() }, choose(device) { dialog.close(); select(device) },
  })
  query.oninput = render
  query.onkeydown = event => windowView.catalogQueryKey(event)
  dialog.onkeydown = event => windowView.catalogDialogKey(event,query)
  return () => { filter = 'All'; windowView.catalogOpen(dialog,query,render) }
}
