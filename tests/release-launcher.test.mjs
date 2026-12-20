import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import test from 'node:test'
import { options, dataRoot } from '../scripts/release/options.mjs'
import { embedded } from '../runtime/embedded.mjs'
import { commands } from '../agent/protocol.mjs'

test('a packaged launch, a direct install and MCP resolve the same local port', () => {
  assert.deepEqual(options([]), {mode:'serve', port:4173, open:true, managed:false, file:undefined})
  for (const file of ['My App.IPA', 'Notes.apk', 'App.app.zip', 'Player-iOS-unsigned.zip']) {
    const expected = {mode:'serve', port:5147, open:false, managed:false, file:resolve(file)}
    assert.deepEqual(options(['serve','--no-open','--port','5147',file]), expected)
    assert.deepEqual(options([file,'--no-open'], '5147'), expected)
    assert.deepEqual(options(['--port=5147',file,'--no-open']), expected)
  }
  assert.equal(options(['mcp']).managed, false)
  assert.deepEqual(options(['mcp','--serve','--port','5345']),
    {mode:'mcp', port:5345, managed:true, open:true, file:undefined})
  for (const invalid of ['','-1','+99','1.5','0','65536','8080 --flag','8000:80','0x01','xyz']) {
    assert.throws(() => options(['--port',invalid,'sessions']), /port/)
  }
  assert.throws(() => options(['--port']), /port/)
  assert.throws(() => options(['serve','one.apk','two.ipa']), /Unexpected/)
  assert.throws(() => options(['mcp','--no-open']), /Unexpected/)
})

test('the executable leaves all CLI payloads intact, including option-like text', () => {
  for (const name of [...Object.keys(commands),'run']) {
    const payload = [name, 'example.ipa', '--port', 'malformed', '--no-open','--json']
    const opts = options(['--port=5345', ...payload])
    assert.deepEqual(opts, {mode:'cli', port:5345, args:payload})
  }
})

test('release data lives outside cwd and checkout assets use the filesystem', () => {
  const root = join(homedir(), 'Web Sim test')
  assert.equal(dataRoot({WEB_SIM_HOME:root}), root)
  assert.throws(() => dataRoot({WEB_SIM_HOME:'relative'}), /absolute/)
  assert.ok(dataRoot({}).startsWith(homedir()))
  assert.equal(embedded('public/index.html'), undefined)
})
