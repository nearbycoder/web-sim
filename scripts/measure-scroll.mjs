// Drive a real foreground session through the same socket as the CLI.
// The browser's Oil meter supplies all frame and input timings.
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { run } from '../agent/client.mjs'

const options = {
  session: { type: 'string', default: process.env.WEB_SIM_SESSION },
  samples: { type: 'string', default: '4' },
  duration: { type: 'string', default: '3600' },
  rate: { type: 'string', default: '120' },
  x: { type: 'string', default: '0.53' },
  from: { type: 'string', default: '0.715' },
  to: { type: 'string', default: '0.31' },
  help: { type: 'boolean' },
}

async function measure() {
  const { values } = parseArgs({ options })
  if (values.help) {
    console.log('node scripts/measure-scroll.mjs --session ID [--samples 4] [--duration 3600] [--rate 120] [--x .53] [--from .715] [--to .31]')
    console.log('Drags a foreground scroll view up and down. Duration is in ms, rate is the maximum requested moves per second. Coordinates are normalized.')
    return
  }
  const { session } = values
  if (!session) throw new Error('Choose a tab with --session ID or WEB_SIM_SESSION.')
  function arg(name, low, high, integer = true) {
    const v = Number(values[name])
    if (!Number.isFinite(v) || v < low || v > high || (integer && !Number.isInteger(v))) {
      throw new Error('Expected --' + name + ' between ' + low + ' and ' + high + '.')
    }
    return v
  }
  const count = arg('samples',1,30), duration = arg('duration',500,30000), rate = arg('rate',1,240)
  const x = arg('x',0,1,false), start = arg('from',0,1,false), end = arg('to',0,1,false)
  if (start === end) throw new Error('Choose distinct --from and --to positions.')
  const controller = new AbortController()
  const { signal } = controller
  const stop = () => controller.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const step = 1000 / rate
  const touch = (action,y) => run('touch',{ action, session, x, y, units:'normalized' })
  let first
  for (let i=0; i<count; i++) {
    const state = await run('status',{session},{signal})
    first ??= state
    if (!state.ready || !state.visible || state.screen !== 'app' || state.touch?.down || state.secondTouch ||
        state.device !== first.device || state.app !== first.app) {
      throw new Error('Keep the same live app in the foreground with both fingers released.')
    }
    let sample, failure, complete = false, moves = 0
    await touch('down',start)
    try {
      const begin = performance.now()
      while (!complete) {
        signal.throwIfAborted()
        const elapsed = performance.now() - begin
        if (elapsed > duration + 3000) throw new Error('The browser stopped responding during a scroll.')
        // Three round trips per window. Never replay missed movements in a
        // burst after a slow frame. Wait for each actual guest response.
        const phase = elapsed * 6 / duration % 2
        await touch('move',start + (end-start) * (1-Math.abs(1-phase)))
        moves++
        if (!sample && elapsed >= 200) {
          sample = run('performance',{session,duration},{signal})
            .catch(error => { failure = error }).finally(() => { complete = true })
        }
        const next = Math.ceil((performance.now()-begin+0.25)/step)*step
        await delay(Math.max(1,begin+next-performance.now()),undefined,{signal})
      }
    } finally {
      await run('touch',{session,action:'cancel'})
    }
    if (failure) throw failure
    const result = await sample
    if (result.app !== first.app || result.device !== first.device || result.backgrounded || !result.visible) {
      throw new Error('Discarded an interrupted sample.')
    }
    if (!result.inputToVisibleUpdate?.groups) throw new Error('No input followed by a visible update.')
    console.log(JSON.stringify({sample:i+1, moves, rate, ...result}))
    if (i+1 < count) await delay(380,undefined,{signal})
  }
}

measure().catch(error => { console.error(error.message); process.exitCode = 1 })
