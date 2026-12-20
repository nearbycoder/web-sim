import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import tls from 'node:tls'
import { openDex } from '../runtime/android/dex.mjs'
import { publicIssuers } from '../runtime/android/issuers.mjs'
import { readClassResource, readResourceFile, readResourceFont, readResourceXML, refreshResources } from '../runtime/android/package.mjs'
import { byId, metrics } from '../runtime/devices.mjs'
import { digest } from '../runtime/digest.mjs'
import { library } from '../runtime/library.mjs'

const dexApplication = {
  title:'Dex', version:'1.0.0', minimum:'26', networkSecurityConfig:true, verifiedBaseConfig:true, issuers:true,
  bundle:'dev.trydex.android', application:'DexApplication', target:37,
  launchResource:'dev/trydex/core/model/built-in-models.json',
  resources:{
    'dev/trydex/core/model/built-in-models.json':'d92eb9a083b838a1fcf952f21147688dae76a27b71a51b9fc92c9dc74816b10e',
    'dev/trydex/openui/openui-spec.json':'280768a52fee051c4829443e24bf33a03e903db66eab7bb993295b906cdd6193',
  },
}

// Every ordered DEX digest must agree with Python's ZIP reader. Also
// pin the stable debug and published release DEX digests across runs.
const cases = {
  thumb: {
    title:'Thumb Potato', version:'1.0', minimum:'28',
    replay:thumbOnboarding,
    bundle:'com.nearbycoder.thumbpotato', application:'ThumbPotatoApp', target:37,
    dex:13, strings:106, names:511, issuers:true,
    code:'8b04d77f5018e03e3d31e6f4228fdc639566d55d78ea2b45416adb8de8b379c4',
  },
  couch: {
    title:'Couch Potato', version:'1.0', minimum:'28',
    replay:couchNavigation,
    bundle:'com.nearbycoder.couchpotato', application:'CouchPotatoApp', target:37,
    dex:16, strings:152, names:1663, issuers:true,
    code:'593a9ac9e774159c9252ecbe905d3f4afb23537e9f35d47edd9539295bd18870',
  },
  dex: {
    ...dexApplication, replay:dexSignInScreen,
    dex:1, strings:137, names:2522, fields:33552, classes:8611,
  },
  'dex-debug': {
    ...dexApplication, replay:dexDebugSignIn,
    dex:20, strings:211, names:2885, bytes:94_082_576, localHttp:3,
    code:'b867bea18adcd17c3f06b11ee282282868fab5480f122e0b1fc946a5fd585bde',
  },
  'midnight-scratch': {
    title:'Midnight Scratch', version:'1.0.0', minimum:'26', landscape:true,
    bundle:'com.route66indie.midnightscratch', activity:'com.unity3d.player.UnityPlayerActivity', target:37,
    dex:1, strings:7, names:17, issuers:true,
    code:'57308adb99da0bae822c5147097c1e887876aba02beea517cecda8a7d3b57604',
  },
  'one-billion-tokens': {
    title:'One Billion Tokens', version:'1.0', minimum:'25', landscape:true,
    bundle:'com.nearbycoder.onebilliontokens', activity:'com.unity3d.player.UnityPlayerGameActivity', target:36,
    dex:1, strings:37, names:1664,
    code:'2e673f7e078ca811b8ae4ab4e1fe1b7faae46f816c72843f0310a6d271722e2a',
  },
}

const selected = process.env.WEB_SIM_ANDROID_RELEASE
const prepare = (...args) => execFileSync('python3', ['scripts/prepare-android-releases.py', ...args],
  { encoding:'utf8', stdio:'pipe' })

// Record actual draw calls, including the packed command path. Text drawn
// into an offscreen bitmap is not evidence of a visible first frame.
function recorder() {
  const text = [], colors = new Map(), shades = []
  let controls = 0, operations = 0, lines = 0
  const canvas = {
    measure:(s,size) => s.length * size / 2,
    box(x,y,w,h,_r,color) {
      // System dimming uses a full-screen translucent black rectangle.
      if (x === 0 && y === 0 && (color & 0xffffff) === 0 && color > 0 && color < 0xff000000)
        shades.push({w,h,color,before:text.length})
    },
    label(s) { if (s.trim()) text.push(s) },
    control(_id,_label,_x,_y,w,h) { if (w > 0 && h > 0) controls++ },
    operation(code,command,_geometry,label,target) {
      if (code === 10 && !target) lines++
      if (code === 12 && !target) {
        canvas.label(label)
        colors.set(label,command[8])
      }
      operations++
    },
    batch(words,_geometry,start,end,read) {
      for (let i=start; i<end;) {
        const code = words[i]&255, cells = words[i]>>>8&255
        const next = i + 2 + cells*2
        assert.ok(next <= end && (code !== 12 || cells >= 6), 'Truncated Canvas command')
        if (code === 10 && !words[i+1]) lines++
        if (code === 12 && !words[i+1]) {
          const label = read(words[i+2],words[i+3])
          canvas.label(label)
          colors.set(label,words[i+4+8])
        }
        operations++
        i = next
      }
    },
  }
  return {canvas, draw(guest) {
    text.length = shades.length = controls = operations = lines = 0
    colors.clear()
    guest.render()
    return {text:text.join(' '), labels:text.length, colors, controls, operations, lines, shades, runs:text}
  }}
}

async function thumbOnboarding(t, session, name, displays) {
  const {click, target, advance} = session
  function picker(profile, count) {
    assert.match(session.frame.text, /Your platforms/)
    target(count ? `Continue with ${count}` : 'Continue')
    const first = target('Nintendo Switch 2 NS2'), next = target('Nintendo Switch NS')
    if (profile === 'phone' || profile === 'cover') {
      assert.equal(first.x,next.x)
      assert.ok(first.y + first.height <= next.y, 'Platform rows overlap')
    } else {
      assert.equal(first.y,next.y)
      assert.ok(first.x + first.width <= next.x, 'Platform columns overlap')
    }
  }
  assert.match(session.frame.text, /Thumb Potato/)
  assert.ok(session.frame.operations > 100)
  target('Skip')
  await click('Get Started')
  picker(name,0)
  await click('Nintendo Switch 2 NS2')
  target('Nintendo Switch 2 NS2 Selected')
  target('Continue with 1')
  await click('PlayStation 5 PS5',true)
  target('Continue with 2')
  assert.ok(session.snapshot?.length, 'Expected a guest DataStore snapshot')
  // A new VM sees only the saved bytes. The guest must decode its own
  // multi-value preference before either platform can be deselected.
  session.start()
  await advance()
  await click('Get Started')
  target('Continue with 2')
  target('PlayStation 5 PS5 Selected')
  await click('Nintendo Switch 2 NS2 Selected',true)
  picker(name,1)
  target('PlayStation 5 PS5 Selected')
  if (name === 'phone') {
    for (const profile of ['cover','inner','tablet','phone']) {
      session.configure(displays[profile])
      await advance()
      picker(profile,1)
      target('PlayStation 5 PS5 Selected')
    }
    t.diagnostic('Selection survived cover → inner → tablet → phone with adaptive rows and columns')
  }
  await click('Continue with 1')
  assert.match(session.frame.text, /Release days and play nights/)
  target('Turn On Notifications')
  target('Not Now')
  t.diagnostic('Welcome → choose two platforms → cold restore → remove one → notification offer')
  await click('Not Now')
  const home = () => {
    assert.match(session.frame.text, /Tonight/)
    assert.match(session.frame.text, /Moods/)
    target('Settings')
    target('Retry')
    target('Backlog Backlog')
  }
  home()
  checkNavigation(session, name, displays[name], 'Backlog')
  await click('Backlog Backlog')
  assert.match(session.frame.text, /Your backlog is empty/)
  target('Browse games')
  target('Want to Play 0')
  await click('Tonight Tonight',true)
  home()
  session.start()
  await advance()
  home()
  t.diagnostic('Not Now → offline Tonight → Backlog → Tonight → cold restore after onboarding')
  if (name === 'phone') await planner(t,session,'Plan a Session')
  if (name === 'tablet') await planner(t,session,'Plan a Session',{keyboard:true})
}

// Material exposes the icon description and title in each merged label.
function checkNavigation(session, name, display, libraryTab) {
  const browse = session.target('Browse Browse')
  const library = session.target(`${libraryTab} ${libraryTab}`)
  session.target('Planner Planner')
  session.target('Shuffle Shuffle')
  if (name === 'phone' || name === 'cover') {
    assert.equal(browse.y,library.y)
    assert.ok(browse.y > display.py * 0.75 && browse.x + browse.width <= library.x, 'Expected bottom navigation')
  } else {
    assert.equal(browse.x,library.x)
    assert.ok(browse.x < display.px * 0.1 && browse.y + browse.height <= library.y, 'Expected side navigation')
  }
}

async function couchNavigation(t, session, name, displays) {
  const {target,click,advance} = session
  assert.match(session.frame.text, /Tonight/)
  assert.ok(session.frame.operations > 100)
  await advance()
  assert.match(session.frame.text, /Moods/)
  target('Retry')
  target('Settings')
  checkNavigation(session, name, displays[name], 'Watchlist')
  await click('Watchlist Watchlist')
  assert.match(session.frame.text, /Your watchlist is empty/)
  target('Browse titles')
  target('Want to Watch 0')
  for (const filter of ['All','Movies','Series']) target(filter)
  // With an empty library the headline is intentionally constant. Check
  // the actual text colors instead of accepting a successful input alone.
  const status = () => ['Want to Watch','Watched'].map(label => session.frame.colors.get(label))
  const [selected,other] = status()
  assert.ok(Number.isInteger(selected) && Number.isInteger(other) && selected !== other)
  await click('Watched 0')
  assert.deepEqual(status(),[other,selected])
  await click('Want to Watch 0',true)
  assert.deepEqual(status(),[selected,other])
  await click('Tonight Tonight',true)
  assert.match(session.frame.text, /Moods/)
  target('Watchlist Watchlist')
  t.diagnostic('Offline Tonight → Watchlist → Watched → Want to Watch → Tonight')
  if (name === 'phone') await planner(t,session,'Plan a night')
  if (name === 'tablet') {
    session.start()
    await advance()
    await click('Browse Browse')
    const field = session.clickable().find(node => node.role === 'android.widget.EditText')
    assert.ok(field,'Missing Browse search field')
    await session.tap(field)
    const editor = session.editor()
    assert.equal(editor?.action,3)
    assert.equal(editor.value,'')
    await session.edit(editor.id,'chess',5,5)
    assert.equal(session.editor().value,'chess')
    await session.edit(editor.id,'chess',1,4)
    assert.deepEqual([session.editor().start,session.editor().end],[1,4])
    t.diagnostic('Cold Browse → focus search → IME text entry and selection')
    session.start()
    await advance()
    await planner(t,session,'Plan a night',{time:true})
  }
  // These Material service tiles expose their names without a checked
  // state. Verify the guest's own selected and unselected text paints.
  const providers = () => ['Netflix','Hulu','Disney+'].map(label => session.frame.colors.get(label))
  session.start()
  await advance()
  await click('Settings')
  const [off] = providers()
  assert.ok(Number.isInteger(off))
  assert.deepEqual(providers(),[off,off,off])
  await click('Netflix Ne')
  const [on] = providers()
  assert.ok(Number.isInteger(on) && on !== off)
  assert.deepEqual(providers(),[on,off,off])
  await click('Hulu Hu')
  assert.deepEqual(providers(),[on,on,off])
  assert.ok(session.snapshot?.length)
  session.start()
  await advance()
  await click('Settings')
  assert.deepEqual(providers(),[on,on,off])
  t.diagnostic('Settings → two streaming services → cold restore with both selected')
}

async function planner(t,session,button,{time=false,keyboard=false}={}) {
  const {click,clickable,tap} = session
  await click('Planner Planner')
  const week = clickable().filter(node => /^[A-Z][a-z]{2} \d{1,2}$/.test(node.label))
  assert.equal(week.length,7)
  await tap(week[5])
  const plan = clickable().filter(node => node.label === button).sort((a,b) => b.width - a.width)[0]
  assert.ok(plan,'Missing planner action')
  await tap(plan)
  // Dialog contents cover the Activity. Looking up an enabled node in
  // a sheet must not accidentally resolve a button on a covered screen.
  const date = node => /^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}$/.test(node.label)
  const field = clickable().find(date)
  assert.ok(field,'Missing date field')
  assert.equal(session.frame.shades.length,0,'The full-screen sheet already paints its own scrim')
  function checkShade() {
    const {shades,runs} = session.frame
    assert.equal(shades.length,1,'The dialog must dim all lower windows exactly once')
    const [{w,h,color,before}] = shades
    assert.deepEqual([w,h,color],[session.display.px,session.display.py,0x99000000])
    assert.ok(runs.slice(0,before).join(' ').includes(button),'The sheet should paint before the dim layer')
    assert.ok(runs.slice(before).join(' ').includes('Select date'),'The picker should paint above the dim layer')
  }
  if (time) {
    const field = clickable().find(n => /\d+:\d\d\s[AP]M$/.test(n.label))
    assert.ok(field,'Missing time field')
    await tap(field)
    assert.match(session.frame.text,/AM/)
    assert.match(session.frame.text,/PM/)
    assert.equal(clickable().filter(n => /^\d+ o'clock$/.test(n.label)).length,12)
    await click('Cancel')
    session.target(field.label)
    t.diagnostic('Planner → modal sheet → 12-hour clock → cancel with original time')
  }
  await click(field.label)
  assert.match(session.frame.text,/Select date/)
  checkShade()
  if (keyboard) {
    // This point on the tablet belongs to the covered UI. Only the
    // calendar's own outside-touch dismissal may handle the gesture.
    await tap({label:'Outside the date picker',x:28,y:390,width:40,height:40})
    assert.equal(session.frame.shades.length,0)
    session.target(field.label)
    await click(field.label)
    checkShade()
    await click('Switch to text input mode')
    const editor = session.editor()
    assert.equal(editor?.action,6)
    const original = session.target('OK')
    await session.keyboard(482)
    const digits = '1224'+editor.value.slice(-4)
    await session.edit(editor.id,digits,8,8)
    checkShade()
    assert.ok(session.frame.text.includes('12/24/'+digits.slice(-4)))
    const ok = session.target('OK')
    assert.ok(ok.y < original.y && ok.y + ok.height <= session.display.py-482)
    await click('Cancel')
    assert.equal(session.frame.shades.length,0,'The dismissed window must remove its dim layer')
    session.target(field.label)
    t.diagnostic('Nested date dialog → outside tap restores sheet → reopen → input above 482 px keyboard → cancel')
    return
  }
  const heading = clickable().find(n => /\d{4} Activate to change the year$/.test(n.label))
  assert.ok(heading,'Missing calendar year toggle')
  const [,month,year] = heading.label.match(/^([A-Za-z]+) (\d{4}) /)
  const future = Number(year)+2
  await tap(heading)
  await click('Navigate to year '+future)
  session.target(`${month} ${future} Activate to change the year`)
  const days = clickable().filter(n => /[A-Z][a-z]+, [A-Z][a-z]+ \d+, \d{4}$/.test(n.label))
  assert.ok(days.length >= 28 && days.length <= 31,'Expected the complete month in the foreground dialog')
  assert.ok(days.every(n => n.label.endsWith(', '+future)),'Stale day from the previous year')
  const short = n => n.label.replace(/^(?:Today, )?(\w{3})\w+, (\w{3})\w+ (\d+), \d{4}$/,'$1, $2 $3')
  const day = days.findLast(n => short(n) !== field.label)
  assert.ok(day)
  await tap(day)
  await click('OK')
  assert.equal(session.frame.shades.length,0)
  session.target(short(day))
  t.diagnostic(`Planner → modal sheet → ${month} ${future} → choose a late date and confirm the updated field`)
}

function dexSignInScreen(t, session) {
  assert.match(session.frame.text, /Sign in to Dex/)
  assert.ok(session.frame.operations > 100)
  assert.equal(session.target('trydex.dev').role,'android.widget.EditText')
  session.target('Continue in browser')
  t.diagnostic('Sign-in screen, editable server address and browser return prompt · authentication not started')
}

async function dexDemoChats(t, session, choose) {
  const {click,clickable,target,advance} = session
  const open = async (conversation,content) => {
    await choose(conversation)
    await advance()
    target('Chat options')
    assert.match(session.frame.text,content)
  }
  const back = async () => {
    await click('Back')
    await advance()
    target('Library')
  }
  await open(/^Weekly metrics dashboard\b/, /14%/)
  target('Refresh')
  target('Open machines')
  assert.match(session.frame.text,/0 5 10 15 20 25 30 Mon Tue Wed Thu Fri Sat Sun/)
  assert.ok(session.frame.lines > 32,'Expected dashed grid lines in the chart')
  await back()
  await open(/^Compare vector databases\b/, /hnsw \(embedding vector_cosine_ops\)/)
  await choose(/^Model:/)
  await advance()
  target('Search models')
  await choose(/^Newest first\b/)
  target('7 days')
  target('30 days')
  // The sheet's accessibility action dismisses it without selecting
  // the model row drawn over the center of the full-screen scrim.
  await click('Close sheet',true)
  await advance()
  const chatBack = target('Back')
  await choose(/^Thinking level:/)
  target('medium Selected')
  // Tap over the covered Back button. Only the menu should close.
  await session.tap(chatBack)
  await advance()
  target('Chat options')
  await choose(/^Thinking level:/)
  target('medium Selected')
  await session.deviceBack()
  await advance()
  target('Chat options')
  await back()
  await open(/^Fix the flaky login test\b/, /214 \/ 215 215 \/ 215/)
  await back()
  await open(/^Plan a weekend in Lisbon\b/, /Done\. Anything else\?/)
  await choose(/^Message Dex\b/)
  const editor = session.editor()
  assert.ok(editor && !editor.secure)
  const draft = 'Draft only'
  await session.edit(editor.id,draft,draft.length,draft.length)
  assert.equal(session.editor().value,draft)
  target('Send')
  await session.edit(editor.id,'',0,0)
  assert.equal(session.editor().value,'')
  assert.ok(!clickable().some(n => n.label === 'Send'))
  target('Talk with Plan a weekend in Lisbon')
  await back()
  t.diagnostic('Offline Chats → weekly chart → database code → newest models → dismiss menus → CI table → Lisbon → type and clear an unsent draft')
}

async function dexDemoSettings(t, session) {
  const {clickable, tap, click} = session
  const choose = async pattern => {
    const target = clickable().find(node => pattern.test(node.label))
    assert.ok(target, `Missing enabled action for ${pattern}`)
    await tap(target)
  }
  await click('Try the demo (debug build)')
  assert.match(session.frame.text,/Plan a weekend in Lisbon/)
  await dexDemoChats(t,session,choose)
  await click('Library')
  await choose(/^Skills\b/)
  assert.match(session.frame.text,/Search skills\.sh/)
  // Disposing a live tooltip exercises Android window detachment and
  // Kotlin's reflective coroutine metadata lookup during the tab switch.
  await click('About auto')
  await click('Back')
  await choose(/^Settings(?: \d+)?$/)
  assert.match(session.frame.text,/Theme, and light or dark/)
  await choose(/^Appearance\b/)
  for (const selected of ['Dark','Light','System']) {
    await click(selected)
    for (const option of ['System','Light','Dark']) {
      assert.ok(session.frame.text.includes(option))
      assert.equal(clickable().some(node => node.label === option), option !== selected,
        `Unexpected ${option} action after choosing ${selected}`)
    }
  }
  t.diagnostic('Offline demo → Chats → Library → Skills → tooltip → Back → Settings → Appearance → Dark, Light and System')
  await click('Back')
  await session.advance()
  await choose(/^Usage\b/)
  await session.advance()
  await click('Models')
  await session.advance()
  session.target('About value')
  await click('Back')
  await session.advance()
  await choose(/^Notifications\b/)
  await session.advance()
  assert.match(session.frame.text,/Notifications weren't allowed/)
  session.target('Open Android settings')
  t.diagnostic('Usage → Models → Back → Notifications with simulated permission denied')
}

async function dexDebugSignIn(t, session, name, displays) {
  dexSignInScreen(t,session)
  if (name === 'phone') return dexDemoSettings(t,session)
  if (name !== 'cover') return
  const center = node => node.x + node.width / 2
  const folded = center(session.target('Continue in browser'))
  for (const profile of ['inner','cover']) {
    session.configure(displays[profile])
    await session.advance()
    assert.match(session.frame.text, /Sign in to Dex/)
    assert.equal(session.target('trydex.dev').role,'android.widget.EditText')
    const {px,py} = displays[profile]
    const action = session.target('Continue in browser')
    const {x,y,width,height} = action
    assert.ok(x >= 0 && y >= 0 && x + width <= px && y + height <= py, 'Action outside display')
    if (profile === 'inner') assert.ok(center(action) > folded,'Control did not move on unfolding')
    else assert.equal(center(action),folded)
  }
  t.diagnostic('Paged debug class path retained the sign-in screen through Fold8 cover → inner → cover')
}

if (selected === undefined) {
  test('public Android pins distinguish source trees from downloadable release APKs', () => {
    const plan = JSON.parse(prepare('--list'))
    assert.deepEqual(plan.map(p => p.app), Object.keys(cases))
    assert.equal(new Set(plan.map(p => p.path)).size, plan.length)
    for (const p of plan) {
      if (p.revision) {
        assert.equal(p.url, `https://codeload.github.com/nearbycoder/${p.repo}/zip/${p.revision}`)
        assert.match(p.revision, /^[a-f0-9]{40}$/)
        assert.match(p.tree, /^[a-f0-9]{64}$/)
        assert.equal(p.variant, p.app === 'dex' ? 'release' : 'debug')
        assert.equal(p.sha256, undefined)
      } else {
        assert.equal(p.url, `https://github.com/nearbycoder/${p.repo}/releases/download/${p.tag}/${basename(p.path)}`)
        assert.ok(p.size > 0)
        assert.match(p.sha256, /^[a-f0-9]{64}$/)
      }
    }
    const [release,debug] = JSON.parse(prepare('--list','dex','dex-debug'))
    assert.equal(debug.revision,release.revision)
    assert.equal(debug.tree,release.tree)
    assert.notEqual(debug.path,release.path)
    assert.deepEqual(JSON.parse(prepare('--list','thumb','thumb')), [plan[0]])
    assert.throws(() => prepare('--list','unknown'), /choose from/)
  })

  test('offline preparation rejects missing or changed builds without overwriting them', async t => {
    const cache = await mkdtemp(join(tmpdir(), 'web-sim-android-'))
    t.after(() => rm(cache, { recursive:true, force:true }))
    const args = ['--cache',cache,'--offline']
    const [debug, release] = JSON.parse(prepare(...args, '--list', 'thumb', 'midnight-scratch'))
    const [large] = JSON.parse(prepare(...args,'--list','dex-debug'))
    assert.throws(() => prepare(...args), error => {
      const log = String(error.stderr)
      return log.includes(debug.path) && log.includes(release.path) && !log.includes(large.path)
    })
    assert.throws(() => prepare(...args,'dex-debug'), /missing from offline cache/)
    assert.throws(() => prepare(...args, 'thumb'), /missing from offline cache/)
    assert.throws(() => prepare('--cache',cache,'thumb'), /use --build/)
    assert.throws(() => prepare(...args, '--build'), /not allowed/)
    await writeFile(debug.path, 'changed')
    await writeFile(debug.path.replace(/[.]apk$/, '.sha256'), '0'.repeat(64))
    assert.throws(() => prepare(...args, 'thumb'), /APK SHA-256 mismatch/)
    assert.equal(await readFile(debug.path,'utf8'), 'changed')
    await writeFile(release.path, 'partial')
    assert.throws(() => prepare(...args, release.app), /unexpected APK length/)
    await truncate(release.path, release.size)
    assert.throws(() => prepare(...args, release.app), /APK SHA-256 mismatch/)
  })

  test('source integrity and path checks precede extraction or Gradle execution', async t => {
    const cache = await mkdtemp(join(tmpdir(), 'web-sim-source-'))
    t.after(() => rm(cache, { recursive:true, force:true }))
    const [item] = JSON.parse(prepare('--list', 'thumb'))
    const zip = join(cache, `${item.repo}-${item.revision.slice(0,12)}.zip`)
    for (const [name, error] of [['gradlew', /project SHA-256 mismatch/], ['../gradlew', /source entry/]]) {
      execFileSync('python3', ['-c', `from zipfile import ZipFile
import sys
with ZipFile(sys.argv[1], "w") as out:
    out.writestr(sys.argv[2], "changed")
`, zip, `${item.repo}-${item.revision}/android/${name}`])
      assert.throws(() => prepare('--cache', cache, '--build', 'thumb'), error)
    }
  })
} else {
  // One restricted Node process per build. Use real worker messages including
  // ownership transfer of the original archive and all ordered DEX buffers.
  const item = JSON.parse(selected), expected = cases[item.app]
  test(`${item.app} offline worker import, ${expected.dex} DEX image(s) and startup diagnostics`, async t => {
    assert.ok(process.permission && !process.permission.has('net'), 'Run through scripts/prepare-android-releases.py --test')
    const worker = {}
    let packet, requests = 0
    globalThis.self = worker
    globalThis.postMessage = (data, transfer) => { packet = structuredClone(data, { transfer }) }
    globalThis.fetch = () => { requests++; throw new Error('Offline APK diagnostic attempted a request') }
    await import('../web/import-worker.mjs')
    async function send(data) {
      packet = undefined
      await worker.onmessage({data})
      assert.equal(packet.error, undefined)
      return packet
    }
    const source = await readFile(item.path)
    assert.equal(await digest(source), item.sha256)
    const { app, program } = await send(new File([source], basename(item.path)))
    assert.equal(app.local, true)
    assert.equal(app.engine, 'APK')
    assert.equal(library.runtime_for(app.engine, app.companion?.engine || '', false), 'apk')
    assert.equal(app.hashes.apk, item.sha256)
    assert.equal(app.title, expected.title)
    assert.equal(app.version, expected.version)
    assert.equal(app.minimum, expected.minimum)
    assert.equal(app.landscapeOnly, !!expected.landscape)
    assert.equal(app.bundle, expected.bundle)
    assert.equal(app.android.target, expected.target)
    assert.equal(app.android.activity, expected.activity ?? expected.bundle + '.MainActivity')
    assert.equal(app.android.compose, !!expected.application)
    assert.equal(app.android.unity, !expected.application)
    assert.equal(app.android.dexCount, expected.dex)
    const first = metrics(byId.get('pixel-7'), false, !!app.landscapeOnly)
    const { archive, dex, strings, resourceNames, resourceValues, resourceConfiguration,
      needsIssuers, verifiedBaseConfig, localHttp, ...verified } = await send({archive:program, sha256:item.sha256, density:first.dpi, dark:false})
    assert.equal(program.byteLength, 0, 'worker should transfer the original archive')
    const images = Array.isArray(dex) ? dex : [dex]
    assert.equal(images.length, expected.dex)
    assert.equal(Array.isArray(dex), expected.dex > 1 || !!expected.fields)
    const hash = createHash('sha256')
    for (const bytes of images) hash.update(bytes)
    assert.equal(hash.digest('hex'), item.orderedDexSha256)
    if (expected.code) assert.equal(item.orderedDexSha256, expected.code)
    if (expected.bytes) {
      assert.equal(images.reduce((n,image) => n + image.byteLength,0), expected.bytes)
      t.diagnostic(`${expected.bytes} bytes across ${images.length} DEX images`)
    }
    assert.equal(needsIssuers, !!expected.issuers)
    assert.equal(verifiedBaseConfig, !!expected.verifiedBaseConfig)
    if (expected.localHttp !== undefined) assert.equal(localHttp,expected.localHttp)
    if (expected.fields) {
      const [image] = images
      const header = new DataView(image.buffer, image.byteOffset, image.byteLength)
      assert.equal(header.getUint32(80, true), expected.fields)
      assert.equal(header.getUint32(96, true), expected.classes)
      t.diagnostic(`${expected.fields} field IDs and ${expected.classes} classes in classes.dex`)
    }
    assert.equal(strings.size, expected.strings)
    assert.equal(resourceNames.size, expected.names)
    if (expected.application) assert.equal(verified.application, expected.bundle + '.' + expected.application)
    Object.assign(app.android, verified)
    assert.equal(app.android.networkSecurityConfig, !!expected.networkSecurityConfig)
    const issuers = needsIssuers ? publicIssuers(tls.rootCertificates)?.map(s => Buffer.from(s, 'base64')) : undefined
    const bytes = new Uint8Array(archive)
    for (const [path, checksum] of Object.entries(expected.resources ?? {})) {
      const resource = readClassResource(bytes,path)
      assert.ok(resource instanceof Uint8Array, path)
      assert.equal(await digest(resource), checksum, path)
    }
    const resources = { strings, resourceNames, resourceValues, resourceConfiguration }
    const fold = byId.get('galaxy-z-fold8')
    const displays = { phone:first, cover:metrics(fold, false, !!app.landscapeOnly),
      inner:metrics(fold, true), tablet:metrics(byId.get('pixel-tablet')) }
    let rendered = 0
    for (const [name, display] of Object.entries(displays)) {
      const callbacks = [], update = action => callbacks.push(action)
      // Keep manifest-dependent Java TLS initialization available, just as
      // the browser does. No persisted cookies, gateway or real device APIs.
      const network = app.android.internet === true && (!app.android.networkSecurityConfig || verifiedBaseConfig === true) ? {
        issuers, verifiedBaseConfig, localHttp, profile:'offline', update, fetcher:globalThis.fetch,
        store:{ async load() { return {cookies:[]} }, async save() {} },
      } : undefined
      const classReads = new Set()
      const {canvas,draw} = recorder()
      const services = {
        resourceNames, resourceValues, update, request:(_name,reply) => reply(false),
        classResource(path) {
          const data = readClassResource(bytes,path)
          if (data?.length) classReads.add(path)
          return data
        },
        selectResources:(dpi,dark) => refreshResources(bytes,resources,dpi,dark),
        resourceXML:id => readResourceXML(bytes,resources,id),
        resourceFile:id => readResourceFile(bytes,resources,id),
        resourceFont:(id,index) => readResourceFont(bytes,resources,id,index),
      }
      await t.test(`${name} · ${display.px} × ${display.py} · guest UI`, async sub => {
        let guest, nodes, clock = 10000
        // Keep touch timestamps, Compose focus timers and frames on one
        // clock even when the host runs a replay faster than real time.
        sub.mock.method(performance,'now',()=>clock)
        const session = {
          display,
          start() {
            guest?.close()
            callbacks.length = 0
            const preferences = {
              snapshot:session.snapshot,
              save(data) { session.snapshot = data.slice() },
              invalid() { assert.fail('Invalid guest preferences') },
            }
            guest = openDex(dex, app, canvas, strings, network, preferences, services)
            guest.connectivity(false,false)
            session.configure(display)
            session.frame = draw(guest)
          },
          configure(device) {
            nodes = undefined
            guest.configure(device,false)
          },
          async advance() {
            // Bound both simulated time and callback count. Allow Compose
            // transitions to settle without sleeping or forcing long timers.
            for (let i=0; i<8; i++) {
              await Promise.resolve()
              for (const callback of callbacks.splice(0,8)) callback()
              if (guest.wakeDelay() === 1) guest.wake()
              guest.frame(clock += 80)
              session.frame = draw(guest)
              guest.editor()
            }
            nodes = undefined
          },
          clickable() {
            nodes ??= guest.accessibility()
            return nodes.filter(n => !n.disabled && (n.actions & 16) && n.width > 0 && n.height > 0)
          },
          target(label) {
            const node = session.clickable().find(n => n.label === label)
            assert.ok(node, `Missing enabled target “${label}”`)
            return node
          },
          async tap({host,virtual,x,y,width,height,label},semantic=false) {
            if (semantic) assert.ok(guest.accessibilityAction(host,virtual,16,label),label)
            else for (const phase of [0,1]) {
              if (phase === 1) clock += 32
              assert.ok(guest.pointer(phase,x+width/2,y+height/2),label)
            }
            await session.advance()
          },
          click:(label,semantic=false) => session.tap(session.target(label),semantic),
          async deviceBack() {
            guest.back()
            await session.advance()
          },
          editor:() => guest.editor(),
          async keyboard(height) {
            assert.ok(guest.keyboardHeight(height))
            await session.advance()
          },
          async edit(id,value,start,end) {
            assert.equal(guest.edit(value,start,end,id),true)
            await session.advance()
          },
        }
        try {
          session.start()
          const {labels,controls,operations} = session.frame
          assert.ok(labels || controls, 'No text or controls were drawn on the initial frame')
          rendered++
          sub.diagnostic(`${labels} text runs, ${controls} controls, ${operations} Canvas operations`)
          if (expected.replay) await expected.replay(sub,session,name,displays)
        } catch (error) {
          // Keep explicit platform gaps visible. Unexpected parser failures,
          // internal errors, Wasm faults and empty frames must still fail.
          const unsupported = /^Unsupported Android (?:reflective )?(?:method|field|class|TLS provider) /.test(error.message)
          if (expected.replay || process.env.WEB_SIM_ANDROID_REQUIRE_UI === '1' || !unsupported) throw error
          sub.skip((guest ? 'Launch' : 'Before launch') + ' · ' + error.message)
        } finally { guest?.close() }
      })
      if (expected.launchResource) assert.ok(classReads.has(expected.launchResource), `${name} missed the startup class resource`)
    }
    assert.equal(requests, 0)
    assert.equal(await digest(bytes), item.sha256)
    t.diagnostic(`${app.title} · ${images.length} DEX image(s) · ${strings.size} strings · APK SHA-256 unchanged`)
    t.diagnostic(`${rendered}/${Object.keys(displays).length} displays produced guest text or controls · ${requests} requests`)
  })
}
