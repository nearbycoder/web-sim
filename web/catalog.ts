import { $ } from './dom'
import { renderCatalog, windowView } from './presentation'
import { platformMask } from '../runtime/platforms.mjs'
import makeWebComposeCore from '../runtime/wasm/web-compose-core.mjs'
import type { Device, App } from './types'

const core = makeWebComposeCore({})

export function catalog(current: () => Device, select: (d: Device) => void, active: () => App | undefined) {
  const dialog = $<HTMLDialogElement>('catalog'), query = $<HTMLInputElement>('query')
  let filter = core.default_catalog_filter()
  const search = (value: string) => core.catalog_query_valid(value)
    ? core.normalize_search_query(value) : value
  const render = () => renderCatalog({
    device:current(),app:active(),filter,query:search(query.value),heading:dialog.querySelector('h1')!,
    tab(name) {
      const next = core.normalize_catalog_filter(name)
      const app = active(), mask = app ? platformMask(app) : 3
      if (core.catalog_filter_valid(next) && core.catalog_filter_allowed(mask, next)) {
        filter = next; render()
      }
    },
    choose(device) { dialog.close(); select(device) },
  })
  query.oninput = render
  query.onkeydown = event => windowView.catalogQueryKey(event)
  dialog.onkeydown = event => windowView.catalogDialogKey(event,query)
  return () => { filter = core.default_catalog_filter(); windowView.catalogOpen(dialog,query,render) }
}
