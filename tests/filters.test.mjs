import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { unpackIPA } from '../runtime/ios/package.mjs'
import { Views } from '../runtime/ios/views.mjs'

const demo = process.env.WEB_SIM_TEST_DEMO_IPA
const hash = value => createHash('sha256').update(value).digest('hex')

test('the guest session filters change local rows, order and the list request sent to its own protocol',
  { skip: !demo, timeout: 45000 }, async t => {
    const { app, binary } = await unpackIPA(await readFile(demo))
    const oil = await loadOil(await readFile('public/ios.wasm'))
    const experts = new Set(), requests = []
    class Observed extends Views {
      protocolResponse(request, ...rest) {
        const response = super.protocolResponse(request, ...rest)
        const path = new URL(this.objects.get(request.url).value).pathname
        if (path.endsWith('/ListExperts')) {
          const result = JSON.parse(new TextDecoder().decode(response.body))
          for (const expert of result.experts) experts.add(expert.expertId)
        }
        if (path.endsWith('/ListAgents')) {
          const query = JSON.parse(new TextDecoder().decode(request.body))
          requests.push({ ids: query.expertIds || [], result: hash(response.body) })
        }
        return response
      }
    }
    const guest = new Observed(await MUnicorn(), binary, { oil, bundle: app.bundle, request: () => ({ error: -1009 }) })
    t.after(() => guest.close())
    const button = name => guest.tree.flatMap(v => v.elements)
      .find(e => e.kind === 'button' && e.children?.some(c => c.text === name))
    const rows = () => guest.tree.filter(v => v.type === 'SessionRow')
      .map(v => hash(JSON.stringify(v.elements.filter(e => e.kind === 'text').map(e => e.text))))
    function select(label) {
      guest.activate(button('Filter sessions').action)
      const choices = guest.menu.elements.flatMap(e =>
        e.kind === 'toggle' ? [{ text: e.children[0].text, action: e.action }] : e.children || [])
      guest.activate(choices.find(c => c.text === label).action)
      return rows()
    }
    guest.launch(app.bundle)
    guest.advance()
    guest.activate(button('Try demo').action)
    const original = rows()
    assert.ok(original.length > 0)
    const unread = select('Unread only')
    assert.ok(unread.length > 0 && unread.length < original.length)
    assert.deepEqual(select('Unread only'), original)
    assert.ok(select('Archived').length < original.length)
    assert.deepEqual(select('My sessions'), original)
    const baseline = requests.at(-1)
    const specific = new Set()
    for (const expert of ['Code Reviewer', 'Docs Writer']) {
      const before = requests.length
      const filtered = select(expert)
      assert.ok(requests.length > before)
      const { ids, result } = requests.at(-1)
      assert.equal(ids.length, 1)
      assert.ok(experts.has(ids[0]))
      specific.add(ids[0])
      // Some bundled demo services ignore the expert filter. Preserve the
      // app's response and check the real request instead of inventing rows.
      if (result === baseline.result) assert.deepEqual(filtered, original)
      else assert.ok(filtered.length > 0 && filtered.length < original.length)
      // The picker derives its available experts from the current results.
      assert.deepEqual(select('Any expert'), original)
      assert.equal(requests.at(-1).ids.length, 0)
    }
    assert.equal(specific.size, 2)
    const byName = select('Name'), byCreation = select('Newest first')
    assert.notDeepEqual(byName, original)
    assert.notDeepEqual(byCreation, byName)
    assert.deepEqual(byName.toSorted(), original.toSorted())
    assert.deepEqual(byCreation.toSorted(), original.toSorted())
    assert.deepEqual(select('Last updated'), original)
    assert.ok(select('Show worker sessions').length > original.length)
  })
