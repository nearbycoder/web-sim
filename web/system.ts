import { observations } from '../runtime/agent.mjs'
import { supportsPlatform } from '../runtime/platforms.mjs'
import { newShell, readShell, runShell, shell, compose, pageNames, type SystemPage } from './launcher'
import { Paint } from './paint'
import {
  DYNAMIC_TYPE_PRESETS,
  SIMULATOR_LOCATIONS,
  Services,
  type AppearanceMode,
  type BiometricKind,
  type BiometricOutcome,
  type BiometricRequest,
  type LocationRouteId,
  type Notification,
  type ShakeEvent,
  type SimulatedLocation,
} from './services'
import type { App, Device, Display, Session, Touch } from './types'
import makeWebSystemCore from '../runtime/wasm/web-system-core.mjs'

const systemCore = makeWebSystemCore({})

type Host = {
  get:()=>{device:Device,display:Display,apps:App[],available:App[],app?:App,session?:Session,tasks:App[]}
  screen:(page:SystemPage,old:SystemPage)=>void
  launch:(app:App,message?:Notification)=>void
  install:(app:App)=>void
  close:(app:App)=>void
  preview:(id:string)=>HTMLCanvasElement|null
  update:()=>void
  receive:(message:Notification)=>void
  importBuild:()=>void
  shake?:(event:ShakeEvent)=>void
  location?:(loc:SimulatedLocation)=>void
  rotate?:()=>void
  isRecording?:()=>boolean
  toggleRecording?:()=>void
}
type View = SystemPage|'permission'
const milli=(value:number)=>Math.round(value*1000)
const SVG_NS = 'http://www.w3.org/2000/svg'

function svgIcon(paths:string[], size = 18, viewBox = '0 0 24 24') {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, 'path')
    p.setAttribute('d', d)
    svg.appendChild(p)
  }
  return svg
}

const ICONS = {
  faceId: [
    'M7 3H5a2 2 0 0 0-2 2v2',
    'M17 3h2a2 2 0 0 1 2 2v2',
    'M7 21H5a2 2 0 0 1-2-2v-2',
    'M17 21h2a2 2 0 0 0 2-2v-2',
    'M9 9v2',
    'M15 9v2',
    'M12 9v4h-1',
    'M9 16c1.5 1.3 4.5 1.3 6 0',
  ],
  touchId: [
    'M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4',
    'M14 13.12c0 2.38 0 6.38-1 8.88',
    'M17.29 21.02c.12-.6.43-2.3.5-3.02',
    'M2 12a10 10 0 0 1 18-6',
    'M2 16h.01',
    'M21.8 16c.2-2 .131-5.354 0-6',
    'M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2',
    'M8.65 22c.21-.66.45-1.32.57-2',
    'M9 6.8a6 6 0 0 1 9 5.2v2',
  ],
  check: ['M5 12.5l4.2 4.2L19 7'],
  cross: ['M18 6L6 18', 'M6 6l12 12'],
  shift: ['M12 4l8 8h-5v8H9v-8H4l8-8z'],
  backspace: ['M21 5H9l-7 7 7 7h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2z', 'M12 9l6 6', 'M18 9l-6 6'],
  dismiss: ['M6 9l6 6 6-6'],
  volume: ['M11 5L6 9H2v6h4l5 4V5z', 'M15.54 8.46a5 5 0 0 1 0 7.07', 'M19.07 4.93a10 10 0 0 1 0 14.14'],
  volumeMuted: ['M11 5L6 9H2v6h4l5 4V5z', 'M23 9l-6 6', 'M17 9l6 6'],
  bell: ['M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0'],
  timer: ['M10 2h4', 'M12 14l3-3', 'M12 6a8 8 0 1 0 8 8 8 8 0 0 0-8-8z'],
  audio: ['M9 18V5l12-2v13', 'M6 18a3 3 0 1 0 3-3 3 3 0 0 0-3 3z', 'M18 16a3 3 0 1 0 3-3 3 3 0 0 0-3 3z'],
  record: ['M12 12m-6 0a6 6 0 1 0 12 0a6 6 0 1 0 -12 0'],
  live: ['M12 3v3', 'M12 18v3', 'M4.93 4.93l2.12 2.12', 'M16.95 16.95l2.12 2.12', 'M3 12h3', 'M18 12h3', 'M4.93 19.07l2.12-2.12', 'M16.95 7.05l2.12-2.12'],
}

export type KeyboardMode = 'letters'|'numbers'|'symbols'|'emoji'
  |'pad-number'|'pad-signed'|'pad-decimal'|'pad-signed-decimal'|'pad-phone'|'pad-date'|'pad-time'|'pad-datetime'
export type ShiftState = 'off'|'once'|'caps'
export type KeySpec = {
  id:string, label:string, kind:'char'|'shift'|'backspace'|'mode'|'space'|'return'|'dismiss',
  value?:string, targetMode?:KeyboardMode, ariaLabel?:string,
}

export type EmojiCategoryId = 'smileys'|'gestures'|'objects'|'symbols'
export type EmojiCategory = {
  id:EmojiCategoryId
  label:string
  icon:string
  emojis:readonly string[]
}

export const EMOJI_CATEGORIES:readonly Readonly<EmojiCategory>[] = Object.freeze([
  Object.freeze({
    id:'smileys' as const,
    label:'Smileys',
    icon:'😀',
    emojis:Object.freeze(['😀','😂','😊','😍','🥳','😎','🤔','😭','🤩','😴']),
  }),
  Object.freeze({
    id:'gestures' as const,
    label:'Gestures',
    icon:'👋',
    emojis:Object.freeze(['👋','👍','👎','👏','🙌','🙏','🤝','💪','👌','🤞']),
  }),
  Object.freeze({
    id:'objects' as const,
    label:'Objects',
    icon:'🚀',
    emojis:Object.freeze(['🚀','📱','💻','🎧','📷','☕','🍕','🎉','🎁','💡']),
  }),
  Object.freeze({
    id:'symbols' as const,
    label:'Symbols',
    icon:'✨',
    emojis:Object.freeze(['💖','🔥','✨','⭐','✅','❌','💯','⚡','🔔','🌈']),
  }),
])

export const BACKSPACE_REPEAT_DELAY_MS = 380
export const BACKSPACE_REPEAT_INTERVAL_MS = 65
export const LONG_PRESS_ACCENT_DELAY_MS = 400
export const LONG_PRESS_DELAY_MS = LONG_PRESS_ACCENT_DELAY_MS
export const LONG_PRESS_MS = LONG_PRESS_ACCENT_DELAY_MS
export const ACCENT_HOLD_MS = LONG_PRESS_ACCENT_DELAY_MS
export const ACCENT_LONG_PRESS_MS = LONG_PRESS_ACCENT_DELAY_MS
export const SPACEBAR_SCRUB_THRESHOLD_PX = 4

export const ACCENT_TABLE: Readonly<Record<string, readonly string[]>> = Object.freeze({
  a: Object.freeze(['ä', 'á', 'à', 'â', 'ã', 'å', 'æ']),
  e: Object.freeze(['é', 'è', 'ê', 'ë', 'ē', 'ė', 'ę']),
  i: Object.freeze(['î', 'ï', 'í', 'ì', 'ī', 'į']),
  o: Object.freeze(['ô', 'ö', 'ò', 'ó', 'õ', 'ø', 'œ']),
  u: Object.freeze(['ü', 'û', 'ú', 'ù', 'ū', 'ů']),
  c: Object.freeze(['ç', 'ć', 'č', 'ĉ', 'ċ']),
  n: Object.freeze(['ñ', 'ń', 'ň', 'ņ']),
})
export const ACCENT_POPUP_TABLE = ACCENT_TABLE
export const ACCENT_MAP = ACCENT_TABLE
export const ACCENTS = ACCENT_TABLE
export const LONG_PRESS_ACCENTS = ACCENT_TABLE
export const ACCENT_LETTERS: readonly string[] = Object.freeze(['a', 'e', 'i', 'o', 'u', 'c', 'n'])

export function accentsFor(key: string): readonly string[] {
  const normalized = String(key ?? '').toLowerCase()
  return ACCENT_TABLE[normalized] ?? []
}

export const accentOptionsFor = accentsFor

// Map a horizontal spacebar drag to a new caret position. Dragging across
// the full spacebar width moves across the whole text field, with at least
// one character of movement past the scrub threshold.
export function scrubSpacebarCaret(startCaret:number,deltaX:number,width:number,maxCaret:number,threshold=SPACEBAR_SCRUB_THRESHOLD_PX):number {
  return Number(systemCore.scrub_spacebar_caret(startCaret,deltaX,width,maxCaret,threshold))
}

export const computeSpacebarScrub = scrubSpacebarCaret
export const spacebarScrubCaret = scrubSpacebarCaret

function pointerX(event?: Event | { clientX?: number, pageX?: number }): number | undefined {
  if (!event) return undefined
  const raw = event as { clientX?: unknown, pageX?: unknown }
  if (typeof raw.clientX === 'number' && Number.isFinite(raw.clientX)) return raw.clientX
  if (typeof raw.pageX === 'number' && Number.isFinite(raw.pageX)) return raw.pageX
  return undefined
}

const PREDICTIVE_DICTIONARY:readonly string[] = [
  'the', 'to', 'and', 'you', 'that', 'this', 'with', 'for', 'have', 'not', 'are', 'but',
  'from', 'they', 'your', 'just', 'like', 'know', 'what', 'when', 'where', 'which', 'about',
  'hello', 'help', 'helpful', 'held', 'here', 'hey', 'home', 'how', 'happy', 'hope', 'house', 'hour', 'hours',
  'thank', 'thanks', 'their', 'there', 'think', 'thing', 'things', 'time', 'today', 'tomorrow', 'tonight',
  'good', 'great', 'going', 'getting', 'give', 'glad', 'game', 'group', 'guess',
  'please', 'perfect', 'phone', 'photo', 'people', 'place', 'plan', 'plans', 'pretty', 'probably',
  'awesome', 'after', 'again', 'always', 'already', 'almost', 'also', 'around', 'available',
  'because', 'before', 'better', 'best', 'back', 'been', 'bring', 'busy', 'build', 'button',
  'check', 'coming', 'come', 'could', 'course', 'call', 'cool', 'coffee', 'close', 'change',
  'dinner', 'doing', 'done', 'donate', 'down', 'during', 'device', 'design', 'dark', 'data', 'days',
  'email', 'enjoy', 'enough', 'evening', 'everyone', 'everything', 'excited', 'early', 'easy',
  'family', 'finish', 'first', 'follow', 'friday', 'friend', 'friends', 'funny', 'fast', 'fine', 'find',
  'ideas', 'important', 'inside', 'instead', 'iphone', 'android', 'simulator', 'studio', 'swift', 'kotlin',
  'join', 'keep', 'kind', 'later', 'launch', 'leave', 'let', 'life', 'little', 'live', 'location', 'long', 'look', 'looking', 'love', 'lunch',
  'make', 'making', 'maybe', 'meeting', 'message', 'might', 'minute', 'minutes', 'mobile', 'monday', 'money', 'more', 'morning', 'most', 'movie', 'much', 'music',
  'need', 'never', 'new', 'next', 'nice', 'night', 'nothing', 'now', 'number',
  'office', 'okay', 'online', 'only', 'open', 'order', 'other', 'outside', 'over',
  'party', 'pick', 'play', 'point', 'post', 'project', 'push',
  'quick', 'quiet', 'quite',
  'ready', 'really', 'remember', 'reply', 'right', 'room', 'running',
  'same', 'saturday', 'save', 'schedule', 'school', 'screen', 'search', 'second', 'see', 'send', 'sending', 'sent', 'settings', 'share', 'short', 'should', 'show', 'since', 'sleep', 'small', 'smile', 'some', 'someone', 'something', 'sometimes', 'soon', 'sorry', 'sound', 'sounds', 'start', 'still', 'stop', 'store', 'sunday', 'super', 'sure', 'system',
  'table', 'take', 'taking', 'talk', 'talking', 'team', 'tell', 'test', 'testing', 'text', 'thursday', 'together', 'travel', 'try', 'trying', 'tuesday',
  'under', 'understand', 'until', 'update', 'usually',
  'very', 'video', 'visit',
  'wait', 'waiting', 'want', 'watch', 'water', 'way', 'weather', 'wednesday', 'week', 'weekend', 'welcome', 'well', 'were', 'while', 'will', 'without', 'wonderful', 'work', 'working', 'world', 'would', 'write',
  'yeah', 'year', 'yes', 'yesterday', 'yet', 'young',
  "I'm", "don't", "can't", "won't", "it's", "that's", "you're", "we're", "they're",
  "didn't", "couldn't", "wouldn't", "shouldn't", "let's", "what's", "there's", "here's",
  "haven't", "hasn't", "isn't", "aren't", "wasn't", "weren't", "I'll", "I've", "we'll",
]

const CONTRACTION_ALIASES:Record<string,string> = {
  im:"I'm", ill:"I'll", ive:"I've", id:"I'd",
  dont:"don't", cant:"can't", wont:"won't", didnt:"didn't", doesnt:"doesn't",
  couldnt:"couldn't", wouldnt:"wouldn't", shouldnt:"shouldn't",
  havent:"haven't", hasnt:"hasn't", isnt:"isn't", arent:"aren't", wasnt:"wasn't", werent:"weren't",
  its:"it's", thats:"that's", whats:"what's", theres:"there's", heres:"here's",
  youre:"you're", were:"we're", theyre:"they're", lets:"let's", well:"we'll",
}

const NEXT_WORD_MAP:Record<string,readonly [string,string,string]> = {
  i: ["am", "have", "think"],
  im: ["on", "here", "ready"],
  "i'm": ["on", "here", "ready"],
  hey: ["there", "how", "everyone"],
  hi: ["there", "everyone", "how"],
  hello: ["there", "world", "everyone"],
  thank: ["you", "you!", "so"],
  thanks: ["so", "a", "for"],
  good: ["morning", "night", "luck"],
  how: ["are", "is", "much"],
  see: ["you", "ya", "what"],
  on: ["my", "the", "time"],
  sounds: ["good", "great", "good!"],
  let: ["me", "us", "you"],
  "let's": ["go", "meet", "do"],
  can: ["you", "we", "I"],
  do: ["you", "not", "this"],
  "don't": ["forget", "worry", "know"],
  what: ["time", "are", "do"],
  where: ["are", "is", "did"],
  running: ["late", "now", "tests"],
}

function matchWordCasing(word:string, typed:string):string {
  if (!typed) return word
  if (typed.length > 1 && typed === typed.toUpperCase() && /[A-Z]/.test(typed)) return word.toUpperCase()
  if (typed[0] >= 'A' && typed[0] <= 'Z') return word[0].toUpperCase() + word.slice(1)
  return word
}

export function predictWords(text:string, caret = text.length):[string,string,string] {
  const safeCaret = Math.max(0, Math.min(text.length, Number.isFinite(caret) ? Math.trunc(caret) : text.length))
  const before = text.slice(0, safeCaret)
  const partialMatch = before.match(/([A-Za-z']+)$/)
  if (!partialMatch) {
    const trimmed = before.trimEnd()
    if (!trimmed || /[.!?]\s*$/.test(before)) return ['I', 'The', 'Hey']
    const prevWordMatch = trimmed.match(/([A-Za-z']+)$/)
    if (prevWordMatch) {
      const prev = prevWordMatch[1].toLowerCase()
      const next = NEXT_WORD_MAP[prev]
      if (next) return [next[0], next[1], next[2]]
    }
    return ['the', 'to', 'and']
  }
  const raw = partialMatch[1]
  const lower = raw.toLowerCase()
  const compact = lower.replace(/'/g, '')
  const picks:string[] = []
  const seen = new Set<string>()
  const push = (candidate:string) => {
    const formatted = matchWordCasing(candidate, raw)
    const key = formatted.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    picks.push(formatted)
  }
  if (Object.hasOwn(CONTRACTION_ALIASES, compact)) {
    push(CONTRACTION_ALIASES[compact])
  }
  for (const entry of PREDICTIVE_DICTIONARY) {
    if (picks.length >= 3) break
    const el = entry.toLowerCase()
    if (el.startsWith(lower) || (compact.length >= 2 && el.replace(/'/g, '').startsWith(compact))) {
      push(entry)
    }
  }
  if (picks.length < 3) push(raw)
  const quickSuffixes = [raw + '!', raw + '?', "don't", 'the', 'to']
  for (const fallback of quickSuffixes) {
    if (picks.length >= 3) break
    push(fallback)
  }
  return [picks[0] ?? 'I', picks[1] ?? 'the', picks[2] ?? 'to']
}

const oilKeyboardLayouts:Record<Exclude<KeyboardMode,'emoji'>,KeySpec[][]>=readShell(shell.keyboard_layouts)
export const KEYBOARD_LAYOUTS:Record<KeyboardMode,KeySpec[][]>={
  ...oilKeyboardLayouts,
  emoji:EMOJI_CATEGORIES.map(cat=>cat.emojis.map((emoji,idx)=>({
    id:`emoji-${cat.id}-${idx}`,
    label:emoji,
    kind:'char' as const,
    value:emoji,
    ariaLabel:`${cat.label} ${emoji}`,
  }))),
}

function hasClass(el:HTMLElement,name:string) {
  if (typeof el.classList?.contains==='function') return el.classList.contains(name)
  return typeof el.className==='string' && el.className.split(/\s+/).includes(name)
}

export function isGuestTextInput(node:unknown):node is HTMLInputElement|HTMLTextAreaElement {
  if (!node || typeof node !== 'object') return false
  const el = node as HTMLElement
  const tag = el.tagName?.toUpperCase?.()
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return false
  return hasClass(el,'guest-text-input')
}

function isEditableTarget(node:unknown):boolean {
  if (!node || typeof node !== 'object') return false
  if (typeof HTMLInputElement !== 'undefined' && node instanceof HTMLInputElement) return true
  if (typeof HTMLTextAreaElement !== 'undefined' && node instanceof HTMLTextAreaElement) return true
  if (typeof HTMLSelectElement !== 'undefined' && node instanceof HTMLSelectElement) return true
  const tag = (node as HTMLElement).tagName?.toUpperCase?.()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

function dispatchInputEvent(target:HTMLElement, data:string|null, inputType:string) {
  const evt = typeof InputEvent === 'function'
    ? new InputEvent('input', { bubbles:true, cancelable:false, data, inputType })
    : typeof Event === 'function'
      ? new Event('input', { bubbles:true })
      : ({ type:'input', bubbles:true, data, inputType, isComposing:false } as unknown as Event)
  if (typeof target.dispatchEvent === 'function') target.dispatchEvent(evt)
  else (target as HTMLInputElement).oninput?.(evt as InputEvent)
}

function dispatchKeyEvent(target:HTMLElement, type:'keydown'|'keyup', key:string, code:string) {
  let evt:KeyboardEvent
  if (typeof KeyboardEvent === 'function') {
    evt = new KeyboardEvent(type, { key, code, bubbles:true, cancelable:true })
  } else {
    const mock = {
      type, key, code, bubbles:true, cancelable:true, defaultPrevented:false,
      metaKey:false, ctrlKey:false, shiftKey:false, isComposing:false,
      preventDefault() { mock.defaultPrevented = true },
      stopPropagation() {},
    }
    evt = mock as unknown as KeyboardEvent
  }
  if (typeof target.dispatchEvent === 'function') target.dispatchEvent(evt)
  else if (type === 'keydown') (target as HTMLInputElement).onkeydown?.(evt)
  else (target as HTMLInputElement).onkeyup?.(evt)
  return evt
}

type Editor = HTMLInputElement|HTMLTextAreaElement
const keyboardEvents={
  androidFocused:()=>androidEditor(activeEditor()),
  input(target:Editor,data:string|undefined,kind:string){dispatchInputEvent(target,data??null,kind)},
  key(target:Editor,type:'keydown'|'keyup',code:string){return dispatchKeyEvent(target,type,code,code)},
}
export function applyKeyToInput(target:Editor,action:'insert'|'backspace'|'return'|'dismiss',text='') {
  const submitted=runShell(shell.apply_key,keyboardEvents,target,action,text)
  return {value:target.value,submitted}
}
function activeEditor() {
  const active=document.activeElement
  return isGuestTextInput(active)?active:undefined
}
const androidEditor=(input?:Editor)=>!!input && hasClass(input,'android-text-input')
const prevent=(e:Event)=>{e.preventDefault();e.stopPropagation()}

type KeyboardView={
  rows:HTMLElement[],chars:[HTMLButtonElement,string][],enter:HTMLButtonElement,shift?:HTMLButtonElement,
  shifted?:boolean,
}
export class SoftKeyboard {
  readonly root=document.createElement('div')
  private readonly dock=document.createElement('div')
  readonly suggestionBar=document.createElement('div')
  readonly callout=document.createElement('div')
  readonly accentPopup=document.createElement('div')
  private readonly suggestionButtons:HTMLButtonElement[]=[]
  private readonly oil=newShell()
  private readonly views=new Map<KeyboardMode,KeyboardView>()
  private current?:KeyboardView
  private lastTarget?:Editor
  private androidField?:WeakRef<Editor>
  private emojiCategory:EmojiCategoryId|'all'='all'
  private repeatDelay=0
  private repeatInterval=0
  private calloutTimer=0
  private currentSuggestions:[string,string,string]=['I','The','Hey']
  private accentTimer=0
  private accentKey=''
  private consumedAccentKey=''
  private pendingKey?:{spec:KeySpec,button:HTMLButtonElement}
  private spaceDrag?:{
    spec:KeySpec,button:HTMLButtonElement,pointerId:number,startX:number,
    startCaret:number,maxCaret:number,moved:boolean,hasX:boolean,
  }

  constructor(host:HTMLElement,private options:{isIOS?:()=>boolean,onChange?:(state:{visible:boolean,enabled:boolean})=>void}={}) {
    this.root.id=this.root.className='ios-soft-keyboard'
    this.root.setAttribute('role','region')
    this.root.setAttribute('aria-label','iOS software keyboard')
    this.root.hidden=true
    this.dock.className='ios-kbd-dock'
    this.suggestionBar.className='ios-kbd-suggestions'
    this.suggestionBar.setAttribute('role','listbox')
    this.suggestionBar.setAttribute('aria-label','Predictive text suggestions')
    for (let i=0;i<3;i++) {
      const btn=document.createElement('button')
      btn.type='button'
      btn.tabIndex=-1
      btn.className='ios-kbd-suggestion'
      btn.setAttribute('role','option')
      btn.setAttribute('data-suggestion-index',String(i))
      btn.addEventListener('pointerdown',e=>{
        prevent(e)
        const text=btn.getAttribute('data-suggestion')||btn.textContent||''
        if (text) this.applySuggestion(text)
      })
      btn.addEventListener('mousedown',prevent)
      this.suggestionButtons.push(btn)
      this.suggestionBar.appendChild(btn)
    }
    this.callout.className='ios-kbd-callout'
    this.callout.setAttribute('aria-hidden','true')
    this.callout.setAttribute('data-visible','false')
    this.callout.hidden=true
    this.accentPopup.className='ios-kbd-accent-popup'
    this.accentPopup.setAttribute('role','listbox')
    this.accentPopup.setAttribute('aria-label','Accent characters')
    this.accentPopup.setAttribute('aria-hidden','true')
    this.accentPopup.setAttribute('data-visible','false')
    this.accentPopup.hidden=true
    // Keep dock as root.children[0] for deterministic row access; CSS order:-1
    // renders the predictive bar directly above the keyboard rows.
    this.root.appendChild(this.dock)
    this.root.appendChild(this.suggestionBar)
    this.root.appendChild(this.callout)
    this.root.appendChild(this.accentPopup)
    this.root.addEventListener('pointerdown',prevent)
    this.root.addEventListener('mousedown',prevent)
    this.root.addEventListener('pointerup',this.onPointerRelease)
    this.root.addEventListener('pointercancel',this.onPointerRelease)
    this.root.addEventListener('click',e=>e.stopPropagation())
    host.appendChild(this.root)
    this.render()
    document.addEventListener?.('focusin',this.onFocusIn,true)
    document.addEventListener?.('focusout',this.onFocusOut,true)
    document.addEventListener?.('input',this.onDocInput,true)
    if (typeof window!=='undefined') {
      window.addEventListener?.('pointerup',this.onGlobalPointerRelease)
      window.addEventListener?.('pointercancel',this.onGlobalPointerRelease)
      window.addEventListener?.('pointermove',this.onGlobalPointerMove)
    }
  }
  get visible():boolean { return this.oil.keyboard_visible() }
  get enabled():boolean { return this.oil.keyboard_enabled() }
  get shift():ShiftState { return this.oil.keyboard_shift() }
  get mode():KeyboardMode { return this.oil.keyboard_mode() }
  get androidFocused():boolean { return keyboardEvents.androidFocused() }
  get suggestions():readonly [string,string,string] { return this.currentSuggestions }
  get activeEmojiCategory():EmojiCategoryId|'all' { return this.emojiCategory }

  private onFocusIn=(e:Event)=>{
    if (isGuestTextInput(e.target)) this.transition('focus',false,e.target)
  }
  private onFocusOut=(event?:Event)=>{
    const input = event?.target
    const lostAndroid = isGuestTextInput(input) && androidEditor(input)
    queueMicrotask(()=>this.transition(lostAndroid?'blur-android':'blur'))
  }
  private onDocInput=(e:Event)=>{
    if (this.visible && isGuestTextInput(e.target)) this.updateSuggestions(e.target)
  }
  private onPointerRelease=(e?:Event)=>{
    e?.stopPropagation?.()
    this.stopBackspaceRepeat()
    this.hideCallout()
    this.clearAccentTimer()
    this.finishSpaceDrag(e)
  }
  private onGlobalPointerRelease=()=>{
    this.stopBackspaceRepeat()
    this.hideCallout()
    this.clearAccentTimer()
    this.finishSpaceDrag()
  }
  private onGlobalPointerMove=(e:Event)=>{
    if (this.spaceDrag) this.moveSpaceDrag(e)
  }
  private clearAccentTimer() {
    if (this.accentTimer && typeof clearTimeout==='function') {
      clearTimeout(this.accentTimer)
      this.accentTimer=0
    }
    this.pendingKey=undefined
  }
  private startAccentHold(spec:KeySpec,button:HTMLButtonElement) {
    this.clearAccentTimer()
    this.consumedAccentKey=''
    if (!accentsFor(spec.label||spec.id).length) return
    this.pendingKey={spec,button}
    if (typeof setTimeout!=='function') return
    this.accentTimer=setTimeout(()=>{
      this.accentTimer=0
      if (!this.visible) return
      const pending=this.pendingKey
      if (!pending) return
      this.pendingKey=undefined
      this.openAccentPopup(pending.spec,pending.button)
    },LONG_PRESS_ACCENT_DELAY_MS) as unknown as number
  }
  private openAccentPopup(spec:KeySpec,button:HTMLButtonElement) {
    const accents=accentsFor(spec.label||spec.id)
    if (!accents.length) { this.pressKey(spec); return }
    this.accentKey=spec.id
    this.accentPopup.setAttribute('data-key',spec.id)
    this.accentPopup.replaceChildren()
    for (let i=0;i<accents.length;i++) {
      const accent=accents[i]
      const option=document.createElement('button')
      option.type='button'
      option.tabIndex=-1
      option.className='ios-kbd-accent-key'
      option.textContent=accent
      option.setAttribute('role','option')
      option.setAttribute('data-accent',accent)
      option.setAttribute('data-accent-key',spec.id)
      option.setAttribute('data-accent-index',String(i))
      option.setAttribute('aria-label',`Insert ${accent}`)
      option.addEventListener('pointerdown',e=>{prevent(e);this.chooseAccent(accent,spec)})
      option.addEventListener('pointerup',e=>{prevent(e);this.chooseAccent(accent,spec)})
      option.addEventListener('click',e=>{prevent(e);this.chooseAccent(accent,spec)})
      option.addEventListener('mousedown',prevent)
      this.accentPopup.appendChild(option)
    }
    this.accentPopup.hidden=false
    this.accentPopup.setAttribute('aria-hidden','false')
    this.accentPopup.setAttribute('data-visible','true')
    this.hideCallout()
    const rootRect=this.root.getBoundingClientRect?.()
    const keyRect=button.getBoundingClientRect?.()
    if (this.accentPopup.style && rootRect && keyRect && keyRect.width>0 && keyRect.height>0) {
      const cx=Number(systemCore.keyboard_popup_center(rootRect.left,keyRect.left,keyRect.width))
      const top=Number(systemCore.keyboard_popup_top(rootRect.top,keyRect.top,keyRect.height,Number(systemCore.keyboard_accent_lift())))
      this.accentPopup.style.left=systemCore.keyboard_popup_left(cx,20)+'px'
      this.accentPopup.style.top=systemCore.keyboard_popup_top_clamped(top,4)+'px'
    }
  }
  private chooseAccent(accent:string,spec:KeySpec) {
    if (this.accentKey!==spec.id) return
    const target=this.target()
    const shifted=this.shift!=='off'
    const text=shifted?accent.toUpperCase():accent
    if (target) {
      applyKeyToInput(target,'insert',text)
      this.updateSuggestions(target)
    } else {
      this.pressKey({...spec,value:text,label:text})
    }
    this.consumedAccentKey=spec.id
    this.closeAccentPopup()
  }
  private closeAccentPopup() {
    this.clearAccentTimer()
    this.accentKey=''
    this.accentPopup.hidden=true
    this.accentPopup.setAttribute('aria-hidden','true')
    this.accentPopup.setAttribute('data-visible','false')
    this.accentPopup.replaceChildren()
  }
  get accentPopupVisible():boolean { return !this.accentPopup.hidden }
  private releaseCharKey(spec:KeySpec,e?:Event) {
    e?.stopPropagation?.()
    this.clearAccentTimer()
    this.hideCallout()
    if (this.consumedAccentKey===spec.id) {
      this.consumedAccentKey=''
      return
    }
    if (!this.accentKey) this.pressKey(spec)
  }
  private startSpaceDrag(spec:KeySpec,button:HTMLButtonElement,e?:Event) {
    this.cancelSpaceDrag()
    const target=this.target()
    const text=typeof target?.value==='string'?target.value:''
    const caret=typeof target?.selectionStart==='number'?target.selectionStart:text.length
    const x=pointerX(e)
    this.spaceDrag={
      spec,button,
      pointerId:typeof (e as unknown as {pointerId?:unknown})?.pointerId==='number'?(e as unknown as {pointerId:number}).pointerId:-1,
      startX:x??0,startCaret:caret,maxCaret:text.length,moved:false,hasX:x!==undefined,
    }
  }
  private moveSpaceDrag(e?:Event) {
    const drag=this.spaceDrag
    if (!drag) return
    const x=pointerX(e)
    if (x===undefined) return
    if (!drag.hasX) { drag.hasX=true; drag.startX=x; return }
    const dx=x-drag.startX
    if (Math.abs(dx)<SPACEBAR_SCRUB_THRESHOLD_PX) return
    const target=this.target()
    if (!target) return
    const rect=drag.button.getBoundingClientRect?.()
    const width=rect && rect.width>0?rect.width:240
    const next=scrubSpacebarCaret(drag.startCaret,dx,width,drag.maxCaret)
    drag.moved=true
    target.setSelectionRange?.(next,next)
    drag.button.setAttribute('data-scrubbing','true')
    this.updateSuggestions(target)
  }
  private finishSpaceDrag(e?:Event) {
    const drag=this.spaceDrag
    if (!drag) return
    if (e) this.moveSpaceDrag(e)
    const moved=drag.moved
    this.spaceDrag=undefined
    drag.button.setAttribute('data-scrubbing','false')
    if (!moved) this.pressKey(drag.spec)
  }
  private cancelSpaceDrag() {
    const drag=this.spaceDrag
    this.spaceDrag=undefined
    if (drag) drag.button.setAttribute('data-scrubbing','false')
  }
  private target() {
    const active=activeEditor()
    // A pinned iOS keyboard can recover its editor after a toolbar click.
    // Android fields belong to a guest scene and must still hold focus.
    if (active) return active.isConnected===false?undefined:active
    if (this.lastTarget?.isConnected===false) this.lastTarget=undefined
    return this.lastTarget
  }
  private stopBackspaceRepeat() {
    if (this.repeatDelay) {
      if (typeof clearTimeout==='function') clearTimeout(this.repeatDelay)
      this.repeatDelay=0
    }
    if (this.repeatInterval) {
      if (typeof clearInterval==='function') clearInterval(this.repeatInterval)
      this.repeatInterval=0
    }
  }
  private startBackspaceRepeat(spec:KeySpec) {
    this.stopBackspaceRepeat()
    this.pressKey(spec)
    if (typeof setTimeout!=='function') return
    this.repeatDelay=setTimeout(()=>{
      this.repeatDelay=0
      if (!this.visible) return
      this.pressKey(spec)
      if (typeof setInterval!=='function') return
      this.repeatInterval=setInterval(()=>{
        if (!this.visible) {
          this.stopBackspaceRepeat()
          return
        }
        this.pressKey(spec)
      },BACKSPACE_REPEAT_INTERVAL_MS) as unknown as number
    },BACKSPACE_REPEAT_DELAY_MS) as unknown as number
  }
  private showCallout(button:HTMLButtonElement,spec:KeySpec) {
    if (this.root.getAttribute('data-os')==='android') return
    if (this.root.getAttribute('data-reduced-motion')==='true') return
    if (this.calloutTimer && typeof clearTimeout==='function') {
      clearTimeout(this.calloutTimer)
      this.calloutTimer=0
    }
    const label=button.textContent||spec.label
    this.callout.textContent=label
    this.callout.setAttribute('data-key',spec.id)
    this.callout.setAttribute('data-visible','true')
    this.callout.hidden=false
    const rootRect=this.root.getBoundingClientRect?.()
    const keyRect=button.getBoundingClientRect?.()
    if (this.callout.style && rootRect && keyRect && keyRect.width>0 && keyRect.height>0) {
      const cx=Number(systemCore.keyboard_popup_center(rootRect.left,keyRect.left,keyRect.width))
      const top=Number(systemCore.keyboard_popup_top(rootRect.top,keyRect.top,keyRect.height,Number(systemCore.keyboard_callout_lift())))
      this.callout.style.left=systemCore.keyboard_popup_left(cx,0)+'px'
      this.callout.style.top=systemCore.keyboard_popup_top_clamped(top,-1000)+'px'
      this.callout.style.minWidth=Number(systemCore.keyboard_callout_min_width(
        keyRect.width,Number(systemCore.keyboard_callout_min_px()),Number(systemCore.keyboard_callout_extra_px())))+'px'
    }
    if (typeof setTimeout==='function') {
      this.calloutTimer=setTimeout(()=>this.hideCallout(),Number(systemCore.keyboard_popup_dismiss_ms())) as unknown as number
    }
  }
  private hideCallout() {
    if (this.calloutTimer && typeof clearTimeout==='function') {
      clearTimeout(this.calloutTimer)
      this.calloutTimer=0
    }
    this.callout.hidden=true
    this.callout.setAttribute('data-visible','false')
  }
  private updateSuggestions(target=this.target()) {
    const mode=this.mode
    const showBar=mode==='letters'||mode==='numbers'||mode==='symbols'
    this.suggestionBar.hidden=!showBar
    this.suggestionBar.setAttribute('data-visible',String(showBar))
    const text=typeof target?.value==='string'?target.value:''
    const caret=typeof target?.selectionStart==='number'?target.selectionStart:text.length
    const next=predictWords(text,caret)
    this.currentSuggestions=next
    for (let i=0;i<this.suggestionButtons.length;i++) {
      const btn=this.suggestionButtons[i]
      const word=next[i]??''
      btn.textContent=word
      btn.setAttribute('data-suggestion',word)
      btn.setAttribute('aria-label',`Insert suggestion ${word}`)
    }
  }
  applySuggestion(suggestion:string):boolean {
    const target=this.target()
    if (!target || !suggestion) return false
    const value=typeof target.value==='string'?target.value:''
    const start=typeof target.selectionStart==='number'?target.selectionStart:value.length
    const end=typeof target.selectionEnd==='number'?target.selectionEnd:value.length
    const before=value.slice(0,start)
    const partial=before.match(/([A-Za-z']+)$/)
    const replaceStart=partial?start-partial[1].length:start
    const hasTrailingSpace=value[end]===' '
    const insertion=hasTrailingSpace?suggestion:suggestion+' '
    const nextValue=value.slice(0,replaceStart)+insertion+value.slice(end)
    target.value=nextValue
    const caret=replaceStart+suggestion.length+1
    if (typeof target.setSelectionRange==='function') target.setSelectionRange(caret,caret)
    dispatchInputEvent(target,insertion,'insertReplacementText')
    this.updateSuggestions(target)
    return true
  }
  insertEmoji(emoji:string):boolean {
    const target=this.target()
    if (!target || !emoji) return false
    applyKeyToInput(target,'insert',emoji)
    this.updateSuggestions(target)
    return true
  }
  setEmojiCategory(category:EmojiCategoryId|'all') {
    this.emojiCategory=category
    if (this.mode==='emoji') this.renderEmojiContents()
  }
  private transition(event:string,pin=false,active=activeEditor(),ios=this.options.isIOS?.()??true) {
    const android=androidEditor(active)
    if (!ios || android) this.lastTarget=undefined
    else if (active) this.lastTarget=active
    const command=this.oil.keyboard_event(event,ios,!!active,android,pin)
    if (command==='show') {
      // A DEX connection owns a single field. Remember its identity across
      // refocuses without keeping it or its contents alive after retirement.
      if (android && active && this.androidField?.deref()!==active) {
        this.androidField=new WeakRef(active)
        this.oil.keyboard_input(Number(active.getAttribute('data-android-input-type'))>>>0)
      } else if (!android) this.androidField=undefined
      this.root.setAttribute('data-os',android?'android':'ios')
      this.root.setAttribute('aria-label',android?'Android software keyboard':'iOS software keyboard')
      this.render()
    }
    if (command) {
      const visible=this.visible
      if (!visible) {
        this.stopBackspaceRepeat()
        this.hideCallout()
        this.closeAccentPopup()
        this.cancelSpaceDrag()
      }
      this.root.hidden=!visible
      this.root.setAttribute('data-visible',String(visible))
      if (visible) this.updateSuggestions(active??this.target())
      this.options.onChange?.({visible,enabled:this.enabled})
    }
    return command==='show'
  }
  syncDevice(isIOS:boolean,reduceMotion=false) {
    this.root.setAttribute('data-reduced-motion',String(reduceMotion))
    if (reduceMotion) this.hideCallout()
    this.transition('device',false,activeEditor(),isIOS)
  }
  show(pinned=false) { return this.transition('show',pinned) }
  hide() {
    this.stopBackspaceRepeat()
    this.hideCallout()
    this.closeAccentPopup()
    this.cancelSpaceDrag()
    this.transition('hide')
  }
  toggle() { return this.transition('toggle') }
  pressKey(spec:KeySpec) {
    const command=runShell(this.oil.press_key,keyboardEvents,this.target(),spec)
    if (command==='render') this.render()
    if (command==='hide') this.hide()
    else this.updateSuggestions()
  }

  private emojiTabsRow?:HTMLElement
  private emojiGridEl?:HTMLElement

  private renderEmojiContents() {
    if (!this.emojiTabsRow || !this.emojiGridEl) return
    for (const tab of Array.from(this.emojiTabsRow.children)) {
      const id=tab.getAttribute?.('data-emoji-tab')
      tab.setAttribute?.('aria-selected',String(id===this.emojiCategory))
      tab.classList?.toggle?.('active',id===this.emojiCategory)
    }
    const categories=this.emojiCategory==='all'
      ? EMOJI_CATEGORIES
      : EMOJI_CATEGORIES.filter(c=>c.id===this.emojiCategory)
    const sections:HTMLElement[]=[]
    for (const cat of categories) {
      const section=document.createElement('div')
      section.className='ios-kbd-emoji-section'
      section.setAttribute('data-emoji-category',cat.id)
      const heading=document.createElement('div')
      heading.className='ios-kbd-emoji-heading'
      heading.textContent=cat.label
      const grid=document.createElement('div')
      grid.className='ios-kbd-emoji-cells'
      for (let i=0;i<cat.emojis.length;i++) {
        const emoji=cat.emojis[i]
        const btn=document.createElement('button')
        btn.type='button'
        btn.tabIndex=-1
        btn.className='ios-kbd-key ios-kbd-emoji-key'
        btn.textContent=emoji
        btn.setAttribute('data-key',`emoji-${cat.id}-${i}`)
        btn.setAttribute('data-kind','emoji')
        btn.setAttribute('data-emoji',emoji)
        btn.setAttribute('aria-label',`${cat.label} ${emoji}`)
        btn.addEventListener('pointerdown',e=>{prevent(e);this.insertEmoji(emoji)})
        btn.addEventListener('mousedown',prevent)
        grid.appendChild(btn)
      }
      section.appendChild(heading)
      section.appendChild(grid)
      sections.push(section)
    }
    this.emojiGridEl.replaceChildren(...sections)
  }

  private createEmojiView():KeyboardView {
    const tabs=document.createElement('div')
    tabs.className='ios-kbd-emoji-tabs'
    tabs.setAttribute('role','tablist')
    tabs.setAttribute('aria-label','Emoji categories')
    const tabItems:{id:EmojiCategoryId|'all',label:string,text:string}[]=[
      {id:'all',label:'All emojis',text:'All'},
      ...EMOJI_CATEGORIES.map(c=>({id:c.id,label:c.label,text:`${c.icon} ${c.label}`})),
    ]
    for (const item of tabItems) {
      const btn=document.createElement('button')
      btn.type='button'
      btn.tabIndex=-1
      btn.className='ios-kbd-emoji-tab'
      btn.setAttribute('role','tab')
      btn.setAttribute('data-emoji-tab',item.id)
      btn.setAttribute('aria-label',item.label)
      btn.textContent=item.text
      btn.addEventListener('pointerdown',e=>{prevent(e);this.setEmojiCategory(item.id)})
      btn.addEventListener('mousedown',prevent)
      tabs.appendChild(btn)
    }
    const grid=document.createElement('div')
    grid.className='ios-kbd-emoji-grid'
    this.emojiTabsRow=tabs
    this.emojiGridEl=grid

    const bottomSpecs:KeySpec[]=[
      {id:'mode-abc',label:'ABC',kind:'mode',targetMode:'letters',ariaLabel:'Letters'},
      {id:'space',label:'space',kind:'space',value:' ',ariaLabel:'Space'},
      {id:'return',label:'return',kind:'return',ariaLabel:'Return'},
      {id:'backspace',label:'⌫',kind:'backspace',ariaLabel:'Delete'},
      {id:'dismiss',label:'⌄',kind:'dismiss',ariaLabel:'Dismiss keyboard'},
    ]
    const bottom=document.createElement('div')
    bottom.className='ios-kbd-row ios-kbd-emoji-bottom'
    let enter!:HTMLButtonElement
    for (const spec of bottomSpecs) {
      const button=document.createElement('button'),kind=spec.kind
      button.type='button'
      button.tabIndex=-1
      button.className=this.oil.key_style(kind)
      button.setAttribute('data-key',spec.id)
      button.setAttribute('data-kind',kind)
      if (kind==='backspace'||kind==='dismiss') {
        button.appendChild(svgIcon(ICONS[kind],17))
      } else {
        button.textContent=spec.label
        if (kind==='return') enter=button
      }
      button.setAttribute('aria-label',spec.ariaLabel||spec.label)
      if (kind==='backspace') {
        button.addEventListener('pointerdown',e=>{prevent(e);this.startBackspaceRepeat(spec)})
        button.addEventListener('pointerup',this.onPointerRelease)
        button.addEventListener('pointercancel',this.onPointerRelease)
        button.addEventListener('pointerleave',this.onPointerRelease)
      } else if (kind==='space') {
        button.addEventListener('pointerdown',e=>{prevent(e);this.startSpaceDrag(spec,button,e)})
        button.addEventListener('pointermove',e=>this.moveSpaceDrag(e))
        button.addEventListener('pointerup',e=>{prevent(e);this.finishSpaceDrag(e)})
        button.addEventListener('pointercancel',e=>{prevent(e);this.cancelSpaceDrag()})
      } else {
        button.addEventListener('pointerdown',e=>{prevent(e);this.pressKey(spec)})
      }
      button.addEventListener('mousedown',prevent)
      bottom.appendChild(button)
    }
    this.renderEmojiContents()
    const view:KeyboardView={rows:[tabs,grid,bottom],chars:[],enter}
    this.views.set('emoji',view)
    return view
  }

  // Bind a button once, even when a shift tap, submit hint, or page switch
  // updates the keys. Preventing pointer defaults keeps the guest focused.
  private createView(mode:KeyboardMode):KeyboardView {
    if (mode==='emoji') return this.createEmojiView()
    const chars:KeyboardView['chars']=[]
    let enter!:HTMLButtonElement,shift:HTMLButtonElement|undefined
    const rows=KEYBOARD_LAYOUTS[mode].map((keys,index)=>{
      const row=document.createElement('div')
      row.className=index===1 && mode==='letters'?'ios-kbd-row ios-kbd-row-inset':'ios-kbd-row'
      for (const spec of keys) {
        const button=document.createElement('button'),kind=spec.kind
        button.type='button'
        button.tabIndex=-1
        button.className=this.oil.key_style(kind)
        button.setAttribute('data-key',spec.id)
        button.setAttribute('data-kind',kind)
        if (kind==='shift'||kind==='backspace'||kind==='dismiss') {
          button.appendChild(svgIcon(ICONS[kind],kind==='shift'?16:17))
          if (kind==='shift') shift=button
        } else {
          button.textContent=spec.label
          if (kind==='return') enter=button
          if (kind==='char' && mode==='letters') chars.push([button,spec.label])
        }
        button.setAttribute('aria-label',spec.ariaLabel||spec.label)
        if (kind==='backspace') {
          button.addEventListener('pointerdown',e=>{prevent(e);this.startBackspaceRepeat(spec)})
          button.addEventListener('pointerup',this.onPointerRelease)
          button.addEventListener('pointercancel',this.onPointerRelease)
          button.addEventListener('pointerleave',this.onPointerRelease)
        } else if (kind==='char') {
          button.addEventListener('pointerdown',e=>{
            prevent(e)
            this.closeAccentPopup()
            this.showCallout(button,spec)
            if (accentsFor(spec.label||spec.id).length) this.startAccentHold(spec,button)
            else this.pressKey(spec)
          })
          button.addEventListener('pointerup',e=>{
            prevent(e)
            if (accentsFor(spec.label||spec.id).length) this.releaseCharKey(spec,e)
            else this.hideCallout()
          })
          button.addEventListener('pointercancel',()=>{this.clearAccentTimer();this.hideCallout();if(this.accentKey===spec.id)this.closeAccentPopup()})
          button.addEventListener('pointerleave',()=>{
            if (this.pendingKey?.spec.id===spec.id) {
              this.clearAccentTimer()
              this.hideCallout()
            }
          })
        } else if (kind==='space') {
          button.addEventListener('pointerdown',e=>{
            prevent(e)
            if (pointerX(e)===undefined) this.pressKey(spec)
            else this.startSpaceDrag(spec,button,e)
          })
          button.addEventListener('pointermove',e=>this.moveSpaceDrag(e))
          button.addEventListener('pointerup',e=>{prevent(e);this.finishSpaceDrag(e)})
          button.addEventListener('pointercancel',e=>{prevent(e);this.cancelSpaceDrag()})
        } else {
          button.addEventListener('pointerdown',e=>{prevent(e);this.pressKey(spec)})
        }
        button.addEventListener('mousedown',prevent)
        row.appendChild(button)
      }
      return row
    })
    const view={rows,chars,enter,shift}
    this.views.set(mode,view)
    return view
  }
  render() {
    const mode=this.mode,shift=this.shift,shifted=shift!=='off'
    const view=this.views.get(mode)??this.createView(mode)
    this.dock.setAttribute('data-mode',mode)
    this.dock.setAttribute('data-shift',shift)
    if (view.shift) {
      view.shift.setAttribute('aria-pressed',String(shifted))
      view.shift.setAttribute('aria-label',this.oil.shift_label())
      if (view.shifted!==shifted) {
        for (const [button,raw] of view.chars) {
          const label=shifted?raw.toUpperCase():raw
          button.textContent=label
          button.setAttribute('aria-label',label)
        }
        view.shifted=shifted
      }
    }
    const label=runShell(this.oil.return_label,this.target())
    view.enter.textContent=label
    view.enter.setAttribute('aria-label',label)
    if (mode==='emoji') this.renderEmojiContents()
    if (this.current!==view) {
      this.current=view
      this.dock.replaceChildren(...view.rows)
    }
    this.updateSuggestions()
  }
  dispose() {
    this.stopBackspaceRepeat()
    this.hideCallout()
    this.closeAccentPopup()
    this.cancelSpaceDrag()
    document.removeEventListener?.('focusin',this.onFocusIn,true)
    document.removeEventListener?.('focusout',this.onFocusOut,true)
    document.removeEventListener?.('input',this.onDocInput,true)
    if (typeof window!=='undefined') {
      window.removeEventListener?.('pointerup',this.onGlobalPointerRelease)
      window.removeEventListener?.('pointercancel',this.onGlobalPointerRelease)
      window.removeEventListener?.('pointermove',this.onGlobalPointerMove)
    }
    this.lastTarget=undefined
    this.androidField=undefined
    this.root.remove?.()
  }
}

export type SafeAreaSide = 'top'|'bottom'|'left'|'right'
export type SafeAreaBandGeometry = {
  side:SafeAreaSide
  inset:number
  label:string
  left:number
  top:number
  width:number
  height:number
}
export type SafeAreaOverlayGeometry = {
  unit:'pt'|'dp'
  gridStep:number
  logicalWidth:number
  logicalHeight:number
  frameWidth:number
  frameHeight:number
  orientation:'portrait'|'landscape'
  foldable:boolean
  open:boolean
  hinges:number
  bands:SafeAreaBandGeometry[]
  usable:{left:number,top:number,width:number,height:number,logicalWidth:number,logicalHeight:number}
  centerAxis:{x:number,y:number}
  foldCreases:{orientation:'vertical'|'horizontal',position:number}[]
}

export function computeSafeAreaGeometry(
  display:Pick<Display,'width'|'height'|'top'|'bottom'|'left'|'right'|'landscape'|'open'|'hinges'>,
  device:Pick<Device,'os'|'hinges'>,
  frameWidth = display.width,
  frameHeight = display.height,
):SafeAreaOverlayGeometry {
  const unit=String(systemCore.safe_area_unit(device.os==='ios')) as 'pt'|'dp'
  const lw=Number(systemCore.safe_dimension(Number(display.width)||1)), lh=Number(systemCore.safe_dimension(Number(display.height)||1))
  const fw=Number(systemCore.safe_dimension(Number(frameWidth)||lw)), fh=Number(systemCore.safe_dimension(Number(frameHeight)||lh))
  const sx=Number(systemCore.safe_scale(fw,lw)), sy=Number(systemCore.safe_scale(fh,lh))
  const top=Number(systemCore.safe_inset(Number(display.top)||0)), bottom=Number(systemCore.safe_inset(Number(display.bottom)||0))
  const left=Number(systemCore.safe_inset(Number(display.left)||0)), right=Number(systemCore.safe_inset(Number(display.right)||0))
  const midHeight=Number(systemCore.safe_mid_height(lh,top,bottom,sy))
  const round=(v:number)=>Number(systemCore.safe_round(v)), bands:SafeAreaBandGeometry[]=[]
  if(top>0){const i=round(top); bands.push({side:'top',inset:i,label:`Top ${i}${unit}`,left:0,top:0,width:fw,height:Number(systemCore.safe_span(top,sy))})}
  if(bottom>0){const i=round(bottom); bands.push({side:'bottom',inset:i,label:`Bottom ${i}${unit}`,left:0,top:Number(systemCore.safe_tail(fh,bottom,sy)),width:fw,height:Number(systemCore.safe_span(bottom,sy))})}
  if(left>0){const i=round(left); bands.push({side:'left',inset:i,label:`Left ${i}${unit}`,left:0,top:Number(systemCore.safe_span(top,sy)),width:Number(systemCore.safe_span(left,sx)),height:midHeight})}
  if(right>0){const i=round(right); bands.push({side:'right',inset:i,label:`Right ${i}${unit}`,left:Number(systemCore.safe_tail(fw,right,sx)),top:Number(systemCore.safe_span(top,sy)),width:Number(systemCore.safe_span(right,sx)),height:midHeight})}
  const usableLogicalW=Number(systemCore.safe_usable_logical(lw,left,right)), usableLogicalH=Number(systemCore.safe_usable_logical(lh,top,bottom))
  const hinges=Number(systemCore.safe_hinges(Number(display.hinges??device.hinges??0)||0)), open=!!display.open
  const landscape=!!systemCore.safe_landscape(!!display.landscape,lw,lh), foldHorizontal=!!systemCore.safe_fold_horizontal(landscape,hinges)
  const foldCreases:{orientation:'vertical'|'horizontal',position:number}[]=[]
  if(hinges>0&&open) for(let i=1;i<=hinges;i++) foldCreases.push({orientation:foldHorizontal?'horizontal':'vertical',position:Number(systemCore.safe_fold_position(fw,fh,i,hinges,foldHorizontal))})
  return {
    unit,gridStep:Number(systemCore.safe_grid_step()),logicalWidth:round(lw),logicalHeight:round(lh),frameWidth:fw,frameHeight:fh,
    orientation:landscape?'landscape':'portrait',foldable:hinges>0,open,hinges,bands,
    usable:{left:Number(systemCore.safe_span(left,sx)),top:Number(systemCore.safe_span(top,sy)),
      width:Number(systemCore.safe_usable_span(fw,left,right,sx)),height:Number(systemCore.safe_usable_span(fh,top,bottom,sy)),
      logicalWidth:usableLogicalW,logicalHeight:usableLogicalH},
    centerAxis:{x:Number(systemCore.safe_center(fw)),y:Number(systemCore.safe_center(fh))},foldCreases,
  }
}

export function renderSafeAreaOverlay(
  frameEl:HTMLElement,
  display:Pick<Display,'width'|'height'|'top'|'bottom'|'left'|'right'|'landscape'|'open'|'hinges'>,
  device:Pick<Device,'os'|'hinges'>,
  frameWidth = display.width,
  frameHeight = display.height,
):SafeAreaOverlayGeometry {
  const geom = computeSafeAreaGeometry(display, device, frameWidth, frameHeight)
  frameEl.setAttribute('data-unit', geom.unit)
  frameEl.setAttribute('data-os', device.os)
  frameEl.setAttribute('data-orientation', geom.orientation)
  frameEl.setAttribute('data-foldable', String(geom.foldable))
  frameEl.setAttribute('data-open', String(geom.open))
  frameEl.setAttribute('data-grid-step', String(geom.gridStep))
  frameEl.setAttribute('data-logical-width', String(geom.logicalWidth))
  frameEl.setAttribute('data-logical-height', String(geom.logicalHeight))

  const nodes:Element[] = []

  // Crisp 8pt/8dp alignment grid + 32pt major grid + H/V center axes
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('class', 'safe-area-grid-svg')
  svg.setAttribute('viewBox', `0 0 ${geom.logicalWidth} ${geom.logicalHeight}`)
  svg.setAttribute('preserveAspectRatio', 'none')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('data-grid-step', String(geom.gridStep))
  svg.setAttribute('data-grid-cols', String(Math.floor(geom.logicalWidth / geom.gridStep)))
  svg.setAttribute('data-grid-rows', String(Math.floor(geom.logicalHeight / geom.gridStep)))

  const defs = document.createElementNS(SVG_NS, 'defs')
  const patMinor = document.createElementNS(SVG_NS, 'pattern')
  patMinor.setAttribute('id', 'safe-grid-minor-8')
  patMinor.setAttribute('width', String(geom.gridStep))
  patMinor.setAttribute('height', String(geom.gridStep))
  patMinor.setAttribute('patternUnits', 'userSpaceOnUse')
  const minorPath = document.createElementNS(SVG_NS, 'path')
  minorPath.setAttribute('d', `M ${geom.gridStep} 0 L 0 0 0 ${geom.gridStep}`)
  minorPath.setAttribute('fill', 'none')
  minorPath.setAttribute('stroke', 'rgba(6, 182, 212, 0.24)')
  minorPath.setAttribute('stroke-width', '0.6')
  minorPath.setAttribute('vector-effect', 'non-scaling-stroke')
  patMinor.appendChild(minorPath)

  const majorStep = geom.gridStep * 4
  const patMajor = document.createElementNS(SVG_NS, 'pattern')
  patMajor.setAttribute('id', 'safe-grid-major-32')
  patMajor.setAttribute('width', String(majorStep))
  patMajor.setAttribute('height', String(majorStep))
  patMajor.setAttribute('patternUnits', 'userSpaceOnUse')
  const majorPath = document.createElementNS(SVG_NS, 'path')
  majorPath.setAttribute('d', `M ${majorStep} 0 L 0 0 0 ${majorStep}`)
  majorPath.setAttribute('fill', 'none')
  majorPath.setAttribute('stroke', 'rgba(236, 72, 153, 0.28)')
  majorPath.setAttribute('stroke-width', '0.85')
  majorPath.setAttribute('vector-effect', 'non-scaling-stroke')
  patMajor.appendChild(majorPath)

  defs.appendChild(patMinor)
  defs.appendChild(patMajor)
  svg.appendChild(defs)

  const minorRect = document.createElementNS(SVG_NS, 'rect')
  minorRect.setAttribute('width', String(geom.logicalWidth))
  minorRect.setAttribute('height', String(geom.logicalHeight))
  minorRect.setAttribute('fill', 'url(#safe-grid-minor-8)')
  svg.appendChild(minorRect)

  const majorRect = document.createElementNS(SVG_NS, 'rect')
  majorRect.setAttribute('width', String(geom.logicalWidth))
  majorRect.setAttribute('height', String(geom.logicalHeight))
  majorRect.setAttribute('fill', 'url(#safe-grid-major-32)')
  svg.appendChild(majorRect)

  const vAxis = document.createElementNS(SVG_NS, 'line')
  vAxis.setAttribute('class', 'safe-area-axis safe-area-axis-v')
  vAxis.setAttribute('data-axis', 'vertical')
  vAxis.setAttribute('x1', String(geom.logicalWidth / 2))
  vAxis.setAttribute('y1', '0')
  vAxis.setAttribute('x2', String(geom.logicalWidth / 2))
  vAxis.setAttribute('y2', String(geom.logicalHeight))
  vAxis.setAttribute('stroke', 'rgba(6, 182, 212, 0.78)')
  vAxis.setAttribute('stroke-width', '1')
  vAxis.setAttribute('stroke-dasharray', '4 3')
  vAxis.setAttribute('vector-effect', 'non-scaling-stroke')
  svg.appendChild(vAxis)

  const hAxis = document.createElementNS(SVG_NS, 'line')
  hAxis.setAttribute('class', 'safe-area-axis safe-area-axis-h')
  hAxis.setAttribute('data-axis', 'horizontal')
  hAxis.setAttribute('x1', '0')
  hAxis.setAttribute('y1', String(geom.logicalHeight / 2))
  hAxis.setAttribute('x2', String(geom.logicalWidth))
  hAxis.setAttribute('y2', String(geom.logicalHeight / 2))
  hAxis.setAttribute('stroke', 'rgba(236, 72, 153, 0.78)')
  hAxis.setAttribute('stroke-width', '1')
  hAxis.setAttribute('stroke-dasharray', '4 3')
  hAxis.setAttribute('vector-effect', 'non-scaling-stroke')
  svg.appendChild(hAxis)
  nodes.push(svg)

  // Translucent pink/cyan safe-area inset bands + dimension callout pills
  for (const band of geom.bands) {
    const el = document.createElement('div')
    el.className = `safe-area-band safe-area-band-${band.side}`
    el.setAttribute('data-safe-side', band.side)
    el.setAttribute('data-inset', String(band.inset))
    if (el.style) {
      el.style.left = band.left + 'px'
      el.style.top = band.top + 'px'
      el.style.width = band.width + 'px'
      el.style.height = band.height + 'px'
    }
    const pill = document.createElement('span')
    pill.className = 'safe-area-pill'
    pill.setAttribute('data-safe-pill', band.side)
    pill.textContent = band.label
    el.appendChild(pill)
    nodes.push(el)
  }

  // Foldable hinge crease guides when unfolded
  for (let i = 0; i < geom.foldCreases.length; i++) {
    const crease = geom.foldCreases[i]
    const el = document.createElement('div')
    el.className = `safe-area-fold-crease safe-area-fold-${crease.orientation}`
    el.setAttribute('data-fold-crease', String(i + 1))
    if (el.style) {
      if (crease.orientation === 'vertical') el.style.left = crease.position + 'px'
      else el.style.top = crease.position + 'px'
    }
    nodes.push(el)
  }

  // Usable safe-area outline & summary pill
  const usableEl = document.createElement('div')
  usableEl.className = 'safe-area-usable'
  usableEl.setAttribute('data-usable', `${geom.usable.logicalWidth}x${geom.usable.logicalHeight}${geom.unit}`)
  if (usableEl.style) {
    usableEl.style.left = geom.usable.left + 'px'
    usableEl.style.top = geom.usable.top + 'px'
    usableEl.style.width = geom.usable.width + 'px'
    usableEl.style.height = geom.usable.height + 'px'
  }
  const tag = document.createElement('span')
  tag.className = 'safe-area-usable-tag'
  tag.textContent = `Safe ${geom.usable.logicalWidth}×${geom.usable.logicalHeight}${geom.unit} · ${geom.gridStep}${geom.unit} grid`
  usableEl.appendChild(tag)
  nodes.push(usableEl)

  frameEl.replaceChildren(...nodes)
  return geom
}

export function keyboardGridHitTest(mode:KeyboardMode,x:number,y:number,width:number,height:number,gap=5,padding=6) {
  const p=systemCore.keyboard_hit_mode(mode,x,y,width,height,gap,padding,padding)
  if(!systemCore.keyboard_hit_valid(p)) return null
  const row=Number(systemCore.keyboard_hit_row(p)), column=Number(systemCore.keyboard_hit_col(p))
  return {row,column,index:Number(systemCore.keyboard_hit_index(mode,p))}
}
export function keyboardKeyRect(mode:KeyboardMode,row:number,column:number,width:number,height:number,gap=5,padding=6) {
  const rows=Number(systemCore.keyboard_layout_rows(mode))
  const columns=row>=0&&row<rows?Number(systemCore.keyboard_row_columns(mode,row)):0
  if(row<0||row>=rows||column<0||column>=columns) return null
  const pad=padding+Number(systemCore.keyboard_row_inset(width,row,mode))
  const kw=Number(systemCore.keyboard_grid_key_width(width,columns,gap,pad)), kh=Number(systemCore.keyboard_grid_key_height(height,rows,gap,padding))
  return {row,column,columns,left:Number(systemCore.keyboard_grid_key_x(pad,column,kw,gap)),top:Number(systemCore.keyboard_grid_key_y(padding,row,kh,gap)),width:kw,height:kh}
}
export function shadePullDecision(page:SystemPage,startX:number,startY:number,dx:number,dy:number,
  width:number,height:number,apple:boolean,atTop=true):string {
  return String(systemCore.shade_pull_route(page,startX,startY,dx,dy,width,height,apple,atTop))
}
export function appSwitcherLayout(count:number,focus:number,width:number,height:number) {
  const cw=Number(systemCore.deck_card_width(width)), ch=Number(systemCore.deck_card_height(width,height)), y=Number(systemCore.deck_card_y(width,height))
  return Array.from({length:Math.max(0,Math.trunc(count))},(_,index)=>({index,y,width:cw,height:ch,
    x:Number(systemCore.deck_card_x(index,focus,width)),scale:Number(systemCore.deck_card_scale(index,focus)),
    opacity:Number(systemCore.deck_card_opacity(index,focus)),visible:!!systemCore.deck_card_visible(index,focus,width)}))
}
export function appSwitcherSnap(offset:number,velocity:number,width:number,count:number) { return {index:Number(systemCore.deck_snap_index(offset,velocity,width,count)),offset:Number(systemCore.deck_snap_offset(offset,velocity,width,count))} }
export function homeIndicatorGeometry(width:number,height:number,safeBottom=0) {
  return {left:Number(systemCore.home_indicator_left(width)),top:Number(systemCore.home_indicator_y(height,safeBottom)),
    width:Number(systemCore.home_indicator_width(width)),height:Number(systemCore.home_indicator_height()),
    hitTop:Number(systemCore.home_indicator_hit_y(height,safeBottom)),hitHeight:Number(systemCore.home_indicator_hit_height())}
}
export function hitTestHomeIndicator(x:number,y:number,width:number,height:number,safeBottom=0):boolean {
  return !!systemCore.home_indicator_hit_test(x,y,width,height,safeBottom)
}
export function lockScreenGeometry(width:number,height:number,topInset:number,safeBottom:number) {
  const clockY=Number(systemCore.lock_clock_center_y(height,topInset)), clockSize=Number(systemCore.lock_clock_font_size(width))
  return {clockY,clockSize,dateY:Number(systemCore.lock_date_y(clockY,clockSize)),hintY:Number(systemCore.lock_hint_y(height,safeBottom)),
    unlockThreshold:Number(systemCore.lock_unlock_threshold(height)),mediaCardWidth:Number(systemCore.lock_media_card_width(width)),
    mediaCardY:Number(systemCore.lock_media_card_y(height,topInset))}
}
export function statusBarLayout(width:number,topInset:number,leftInset:number,rightInset:number,apple:boolean) {
  const height=Number(systemCore.status_bar_height(topInset,apple)), batteryX=Number(systemCore.status_bar_battery_x(width,rightInset,apple)), wifiX=Number(systemCore.status_bar_wifi_x(batteryX,apple))
  return {height,contentY:Number(systemCore.status_bar_content_y(height,apple)),timeX:Number(systemCore.status_bar_time_x(width,leftInset,apple)),
    batteryX,batteryY:Number(systemCore.status_bar_battery_y(height,apple)),batteryWidth:Number(systemCore.status_bar_battery_width(apple)),
    batteryHeight:Number(systemCore.status_bar_battery_height()),wifiX,cellularX:Number(systemCore.status_bar_cellular_x(wifiX,apple)),
    islandWidth:Number(systemCore.status_bar_island_width(width,apple)),islandHeight:Number(systemCore.status_bar_island_height(apple)),
    islandX:Number(systemCore.status_bar_island_x(width,apple)),islandY:Number(systemCore.status_bar_island_y(height,apple))}
}

export type BiometricDecision = 'match'|'fail'|'cancel'
export type BiometricPromptOptions = {
  kind:BiometricKind, reason?:string, enrolled?:boolean, reduceMotion?:boolean
  /** An Android prompt names itself and its cancel button. */
  title?:string, negative?:string
}

export class BiometricPill {
  readonly root:HTMLElement
  private readonly iconSlot:HTMLElement
  private readonly titleEl:HTMLElement
  private readonly subtitleEl:HTMLElement
  private readonly actionsEl:HTMLElement
  private timer = 0
  private pendingDecision?:(decision:BiometricDecision)=>void

  constructor(host:HTMLElement) {
    this.root = document.createElement('div')
    this.root.id = 'ios-biometric-pill'
    this.root.className = 'ios-biometric-pill'
    this.root.setAttribute('role', 'status')
    this.root.setAttribute('aria-live', 'polite')
    this.root.setAttribute('data-interactive', 'false')
    this.root.hidden = true

    const header = document.createElement('div')
    header.className = 'ios-biometric-header'
    this.iconSlot = document.createElement('span')
    this.iconSlot.className = 'ios-biometric-icon'
    const copy = document.createElement('span')
    copy.className = 'ios-biometric-copy'
    this.titleEl = document.createElement('strong')
    this.subtitleEl = document.createElement('small')
    copy.append(this.titleEl, this.subtitleEl)
    header.append(this.iconSlot, copy)

    this.actionsEl = document.createElement('div')
    this.actionsEl.className = 'ios-biometric-actions'
    this.actionsEl.hidden = true

    this.root.append(header, this.actionsEl)
    host.append(this.root)
  }

  get pending():boolean { return !!this.pendingDecision }

  prompt(options:BiometricPromptOptions, onDecision:(decision:BiometricDecision)=>void) {
    clearTimeout(this.timer)
    this.pendingDecision = onDecision
    const touch = options.kind === 'touchId'
    this.root.setAttribute('role', 'dialog')
    this.root.setAttribute('aria-label', touch ? 'Touch ID authentication' : 'Face ID authentication')
    this.root.setAttribute('data-state', 'prompt')
    this.root.setAttribute('data-kind', options.kind)
    this.root.setAttribute('data-interactive', 'true')
    this.root.setAttribute('data-reduced-motion', options.reduceMotion ? 'true' : 'false')
    this.titleEl.textContent = options.title || (touch ? 'Touch ID' : 'Face ID')
    this.subtitleEl.textContent = options.reason || (options.enrolled === false ? 'Not Enrolled' : 'Authenticate to continue')
    this.iconSlot.replaceChildren(svgIcon(ICONS[touch ? 'touchId' : 'faceId'], 20))

    const makeBtn = (decision:BiometricDecision, label:string, cls:string) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'ios-biometric-btn ' + cls
      btn.textContent = label
      btn.setAttribute('data-bio-action', decision)
      btn.onclick = () => { this.resolvePrompt(decision) }
      return btn
    }
    this.actionsEl.replaceChildren(
      makeBtn('match', 'Match', 'sim-btn-ok'),
      makeBtn('fail', 'Fail', 'sim-btn-warn'),
      makeBtn('cancel', options.negative || 'Cancel', 'sim-btn-cancel'),
    )
    this.actionsEl.hidden = false
    this.root.hidden = false
  }

  resolvePrompt(decision:BiometricDecision):boolean {
    const fn = this.pendingDecision
    this.pendingDecision = undefined
    this.actionsEl.hidden = true
    this.actionsEl.replaceChildren()
    this.root.setAttribute('data-interactive', 'false')
    this.root.setAttribute('role', 'status')
    if (!fn) return false
    fn(decision)
    return true
  }

  show(outcome:BiometricOutcome, reduceMotion = false) {
    clearTimeout(this.timer)
    this.pendingDecision = undefined
    this.actionsEl.hidden = true
    this.actionsEl.replaceChildren()
    const view:{title:string,subtitle:string,glyph:keyof typeof ICONS,delay:number}=readShell(shell.biometric_feedback,outcome)
    this.root.setAttribute('role', 'status')
    this.root.setAttribute('data-interactive', 'false')
    this.root.setAttribute('data-state', outcome.result)
    this.root.setAttribute('data-kind', outcome.kind)
    this.root.setAttribute('data-reduced-motion', reduceMotion ? 'true' : 'false')
    this.titleEl.textContent=view.title
    this.subtitleEl.textContent=view.subtitle
    this.iconSlot.replaceChildren(svgIcon(ICONS[view.glyph],20))
    this.root.hidden = false
    this.timer = window.setTimeout(() => { this.root.hidden = true },view.delay)
  }

  showCancelled(kind:BiometricKind, reduceMotion = false) {
    clearTimeout(this.timer)
    this.pendingDecision = undefined
    this.actionsEl.hidden = true
    this.actionsEl.replaceChildren()
    const touch = kind === 'touchId'
    this.root.setAttribute('role', 'status')
    this.root.setAttribute('data-interactive', 'false')
    this.root.setAttribute('data-state', 'cancelled')
    this.root.setAttribute('data-kind', kind)
    this.root.setAttribute('data-reduced-motion', reduceMotion ? 'true' : 'false')
    this.titleEl.textContent = touch ? 'Touch ID' : 'Face ID'
    this.subtitleEl.textContent = 'Cancelled'
    this.iconSlot.replaceChildren(svgIcon(ICONS.cross, 20))
    this.root.hidden = false
    this.timer = window.setTimeout(() => { this.root.hidden = true }, 1400)
  }

  hide() {
    clearTimeout(this.timer)
    this.pendingDecision = undefined
    this.actionsEl.hidden = true
    this.actionsEl.replaceChildren()
    this.root.setAttribute('data-interactive', 'false')
    this.root.hidden = true
  }
}

export class VolumeHud {
  readonly root:HTMLElement
  private readonly iconSlot:HTMLElement
  private readonly trackEl:HTMLElement
  private readonly fillEl:HTMLElement
  private readonly labelEl:HTMLElement
  private timer = 0
  private _level = 70
  private _muted = false

  constructor(host:HTMLElement) {
    this.root = document.createElement('div')
    this.root.id = 'ios-volume-hud'
    this.root.className = 'ios-volume-hud'
    this.root.setAttribute('role', 'status')
    this.root.setAttribute('aria-live', 'polite')
    this.root.hidden = true

    this.iconSlot = document.createElement('span')
    this.iconSlot.className = 'ios-volume-icon'
    this.trackEl = document.createElement('span')
    this.trackEl.className = 'ios-volume-track'
    this.fillEl = document.createElement('span')
    this.fillEl.className = 'ios-volume-fill'
    this.trackEl.append(this.fillEl)
    this.labelEl = document.createElement('span')
    this.labelEl.className = 'ios-volume-label'
    this.root.append(this.iconSlot, this.trackEl, this.labelEl)
    host.append(this.root)
  }

  get level():number { return this._level }
  get muted():boolean { return this._muted }

  adjust(delta:number, reduceMotion = false):number {
    clearTimeout(this.timer)
    this._level = Math.max(0, Math.min(100, Math.round(this._level + delta)))
    if (delta > 0 && this._level > 0) this._muted = false
    const silent = this._muted || this._level === 0
    this.root.setAttribute('data-mode', 'volume')
    this.root.setAttribute('data-level', String(this._level))
    this.root.setAttribute('data-muted', String(silent))
    this.root.setAttribute('data-reduced-motion', reduceMotion ? 'true' : 'false')
    this.iconSlot.replaceChildren(svgIcon(ICONS[silent ? 'volumeMuted' : 'volume'], 18))
    this.trackEl.hidden = false
    this.fillEl.style.width = this._level + '%'
    this.labelEl.textContent = silent ? 'Muted' : this._level + '%'
    this.root.hidden = false
    this.timer = window.setTimeout(() => { this.root.hidden = true }, 1600)
    return this._level
  }

  showMute(muted:boolean, reduceMotion = false):boolean {
    clearTimeout(this.timer)
    this._muted = !!muted
    this.root.setAttribute('data-mode', 'mute')
    this.root.setAttribute('data-muted', String(this._muted))
    this.root.setAttribute('data-reduced-motion', reduceMotion ? 'true' : 'false')
    this.iconSlot.replaceChildren(svgIcon(ICONS[this._muted ? 'volumeMuted' : 'volume'], 18))
    this.trackEl.hidden = true
    this.labelEl.textContent = this._muted ? 'Silent Mode' : 'Ringer On'
    this.root.hidden = false
    this.timer = window.setTimeout(() => { this.root.hidden = true }, 1600)
    return this._muted
  }

  hide() {
    clearTimeout(this.timer)
    this.root.hidden = true
  }
}

export type DynamicIslandKind = 'idle' | 'notification' | 'timer' | 'audio' | 'recording' | 'live'
export type DynamicIslandState = 'hidden' | 'compact' | 'expanded'
export type DynamicIslandActivity = {
  id: string
  kind: Exclude<DynamicIslandKind, 'idle'>
  app?: string
  title: string
  subtitle?: string
  badge?: string
  notificationId?: string
  timestamp?: number
  onOpen?: () => void
  onDismiss?: () => void
}

export function hasDynamicIsland(device: Pick<Device, 'os' | 'shell'> | null | undefined): boolean {
  return !!device && device.os === 'ios' && device.shell === 'island'
}

const ISLAND_GLYPH: Record<DynamicIslandKind, keyof typeof ICONS> = {
  idle: 'live',
  notification: 'bell',
  timer: 'timer',
  audio: 'audio',
  recording: 'record',
  live: 'live',
}

const ISLAND_TAG: Record<DynamicIslandKind, string> = {
  idle: 'READY',
  notification: 'ALERT',
  timer: 'TIMER',
  audio: 'AUDIO',
  recording: 'REC',
  live: 'LIVE',
}

export class DynamicIsland {
  readonly root: HTMLElement
  private readonly pillBtn: HTMLButtonElement
  private readonly leadingEl: HTMLElement
  private readonly lensEl: HTMLElement
  private readonly trailingEl: HTMLElement
  private readonly expandedEl: HTMLElement
  private readonly expandedIconEl: HTMLElement
  private readonly expandedTitleEl: HTMLElement
  private readonly expandedSubtitleEl: HTMLElement
  private readonly expandedTagEl: HTMLElement
  private readonly openBtn: HTMLButtonElement
  private readonly dismissBtn: HTMLButtonElement
  private _supported = false
  private _expanded = false
  private _activity: DynamicIslandActivity | null = null
  private _appTitle = 'Web Sim'
  private readonly onDocPointerDown: (e: Event) => void
  private readonly onDocKeyDown: (e: KeyboardEvent) => void

  constructor(
    host: HTMLElement,
    private options: {
      onOpen?: (activity: DynamicIslandActivity | null) => void
      onDismiss?: (activity: DynamicIslandActivity | null) => void
      onStateChange?: (state: DynamicIslandState, activity: DynamicIslandActivity | null) => void
    } = {},
  ) {
    this.root = document.createElement('div')
    this.root.id = 'ios-dynamic-island'
    this.root.className = 'ios-dynamic-island'
    this.root.setAttribute('role', 'region')
    this.root.setAttribute('aria-label', 'Dynamic Island')
    this.root.setAttribute('data-state', 'hidden')
    this.root.setAttribute('data-kind', 'idle')
    this.root.setAttribute('data-has-activity', 'false')
    this.root.setAttribute('aria-expanded', 'false')
    this.root.hidden = true

    this.pillBtn = document.createElement('button')
    this.pillBtn.type = 'button'
    this.pillBtn.className = 'ios-island-compact'
    this.pillBtn.setAttribute('aria-label', 'Expand Dynamic Island')
    this.pillBtn.setAttribute('aria-expanded', 'false')

    this.leadingEl = document.createElement('span')
    this.leadingEl.className = 'ios-island-leading'
    this.lensEl = document.createElement('span')
    this.lensEl.className = 'ios-island-lens'
    this.lensEl.setAttribute('aria-hidden', 'true')
    this.trailingEl = document.createElement('span')
    this.trailingEl.className = 'ios-island-trailing'
    this.pillBtn.append(this.leadingEl, this.lensEl, this.trailingEl)

    this.expandedEl = document.createElement('div')
    this.expandedEl.className = 'ios-island-expanded'
    this.expandedEl.hidden = true

    const head = document.createElement('div')
    head.className = 'ios-island-head'
    this.expandedIconEl = document.createElement('span')
    this.expandedIconEl.className = 'ios-island-icon'
    const copy = document.createElement('span')
    copy.className = 'ios-island-copy'
    this.expandedTitleEl = document.createElement('strong')
    this.expandedSubtitleEl = document.createElement('small')
    copy.append(this.expandedTitleEl, this.expandedSubtitleEl)
    this.expandedTagEl = document.createElement('span')
    this.expandedTagEl.className = 'ios-island-tag'
    head.append(this.expandedIconEl, copy, this.expandedTagEl)

    const actions = document.createElement('div')
    actions.className = 'ios-island-actions'
    this.openBtn = document.createElement('button')
    this.openBtn.type = 'button'
    this.openBtn.className = 'ios-island-btn ios-island-btn-primary'
    this.openBtn.setAttribute('data-island-action', 'open')
    this.openBtn.textContent = 'Open'
    this.openBtn.onclick = e => {
      e?.stopPropagation?.()
      this.openCurrent()
    }

    this.dismissBtn = document.createElement('button')
    this.dismissBtn.type = 'button'
    this.dismissBtn.className = 'ios-island-btn'
    this.dismissBtn.setAttribute('data-island-action', 'dismiss')
    this.dismissBtn.textContent = 'Dismiss'
    this.dismissBtn.onclick = e => {
      e?.stopPropagation?.()
      this.dismissCurrent()
    }

    actions.append(this.openBtn, this.dismissBtn)
    this.expandedEl.append(head, actions)

    this.pillBtn.onclick = e => {
      e?.stopPropagation?.()
      this.toggle()
    }
    this.root.addEventListener?.('pointerdown', e => e.stopPropagation?.())
    this.root.append(this.pillBtn, this.expandedEl)
    host.append(this.root)

    this.onDocPointerDown = (e: Event) => {
      if (!this._expanded) return
      const target = e.target as Node | null
      if (target && typeof this.root.contains === 'function' && this.root.contains(target)) return
      this.collapse()
    }
    this.onDocKeyDown = (e: KeyboardEvent) => {
      if (!this._expanded) return
      if (e.key === 'Escape') {
        e.preventDefault?.()
        e.stopPropagation?.()
        this.collapse()
      }
    }
    document.addEventListener?.('pointerdown', this.onDocPointerDown, true)
    document.addEventListener?.('keydown', this.onDocKeyDown, true)
    this.render()
  }

  get supported(): boolean { return this._supported }
  get expanded(): boolean { return this._expanded }
  get activity(): DynamicIslandActivity | null { return this._activity }
  get state(): DynamicIslandState {
    if (!this._supported) return 'hidden'
    return this._expanded ? 'expanded' : 'compact'
  }

  syncDevice(
    device: Pick<Device, 'os' | 'shell'> | null | undefined,
    options: { reduceMotion?: boolean, landscape?: boolean, appTitle?: string } = {},
  ): boolean {
    const nextSupported = hasDynamicIsland(device) && !options.landscape
    if (options.appTitle) this._appTitle = options.appTitle
    this.root.setAttribute('data-reduced-motion', String(!!options.reduceMotion))
    this.root.setAttribute('data-landscape', String(!!options.landscape))
    if (this._supported !== nextSupported) {
      this._supported = nextSupported
      if (!nextSupported) this._expanded = false
    }
    this.render()
    return this._supported
  }

  setActivity(activity: DynamicIslandActivity | null, options: { expand?: boolean } = {}): boolean {
    this._activity = activity ? { ...activity } : null
    if (!this._activity) this._expanded = false
    else if (options.expand && this._supported) this._expanded = true
    this.render()
    this.options.onStateChange?.(this.state, this._activity)
    return !!this._activity
  }

  clearActivity(id?: string): boolean {
    if (!this._activity) return false
    if (id && this._activity.id !== id) return false
    this._activity = null
    this._expanded = false
    this.render()
    this.options.onStateChange?.(this.state, null)
    return true
  }

  expand(): boolean {
    if (!this._supported || this._expanded) return false
    this._expanded = true
    this.render()
    this.options.onStateChange?.(this.state, this._activity)
    return true
  }

  collapse(): boolean {
    if (!this._expanded) return false
    this._expanded = false
    this.render()
    this.options.onStateChange?.(this.state, this._activity)
    return true
  }

  toggle(): boolean {
    return this._expanded ? this.collapse() : this.expand()
  }

  openCurrent(): boolean {
    const current = this._activity
    this._expanded = false
    this.render()
    if (current?.onOpen) current.onOpen()
    else this.options.onOpen?.(current)
    this.options.onStateChange?.(this.state, this._activity)
    return true
  }

  dismissCurrent(): boolean {
    const current = this._activity
    this._activity = null
    this._expanded = false
    this.render()
    if (current?.onDismiss) current.onDismiss()
    else this.options.onDismiss?.(current)
    this.options.onStateChange?.(this.state, null)
    return true
  }

  private render() {
    const state = this.state
    const act = this._activity
    const kind: DynamicIslandKind = act?.kind ?? 'idle'
    this.root.hidden = !this._supported
    this.root.setAttribute('data-state', state)
    this.root.setAttribute('data-kind', kind)
    this.root.setAttribute('data-has-activity', String(!!act))
    this.root.setAttribute('aria-expanded', String(this._expanded))
    this.pillBtn.setAttribute('aria-expanded', String(this._expanded))
    this.pillBtn.setAttribute('aria-label', this._expanded ? 'Collapse Dynamic Island' : 'Expand Dynamic Island')
    this.pillBtn.hidden = this._expanded
    this.expandedEl.hidden = !this._expanded

    if (act) {
      this.leadingEl.replaceChildren(svgIcon(ICONS[ISLAND_GLYPH[kind]], 13))
      this.trailingEl.textContent = act.badge || ISLAND_TAG[kind]
    } else {
      this.leadingEl.replaceChildren()
      this.trailingEl.textContent = ''
    }

    this.expandedIconEl.replaceChildren(svgIcon(ICONS[ISLAND_GLYPH[kind]], 18))
    this.expandedTitleEl.textContent = act ? (act.app ? `${act.app} · ${act.title}` : act.title) : this._appTitle
    this.expandedSubtitleEl.textContent = act
      ? (act.subtitle || 'Live Activity active')
      : 'Dynamic Island · Tap Open for notifications'
    this.expandedTagEl.textContent = act?.badge || ISLAND_TAG[kind]
    this.openBtn.textContent = kind === 'recording' ? 'Stop' : (act ? 'Open' : 'Notifications')
    this.dismissBtn.textContent = act ? 'Dismiss' : 'Close'
  }

  dispose() {
    document.removeEventListener?.('pointerdown', this.onDocPointerDown, true)
    document.removeEventListener?.('keydown', this.onDocKeyDown, true)
    this._activity = null
    this._expanded = false
    this.root.remove?.()
  }
}

export type NotificationAction = {
  id: string
  title: string
  destructive?: boolean
}

export function extractNotificationActions(notification: Notification | null | undefined): NotificationAction[] {
  if (!notification) return []
  const rec = notification as Notification & { actions?: unknown }
  const data = notification.data && typeof notification.data === 'object' ? notification.data : {}
  const aps = data.aps && typeof data.aps === 'object' ? (data.aps as Record<string, unknown>) : undefined
  const nested = data.notification && typeof data.notification === 'object'
    ? (data.notification as Record<string, unknown>) : undefined
  const raw = Array.isArray(rec.actions)
    ? rec.actions
    : Array.isArray(data.actions)
      ? data.actions
      : Array.isArray(aps?.actions)
        ? aps.actions
        : Array.isArray(nested?.actions)
          ? nested.actions
          : []
  const out: NotificationAction[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (out.length >= 3) break
    let id = ''
    let title = ''
    let destructive = false
    if (typeof item === 'string') {
      title = item.trim().slice(0, 40)
      id = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `action-${out.length + 1}`
    } else if (item && typeof item === 'object') {
      const entry = item as Record<string, unknown>
      const rawTitle = typeof entry.title === 'string' ? entry.title : typeof entry.label === 'string' ? entry.label : ''
      const rawId = typeof entry.id === 'string' ? entry.id : typeof entry.action === 'string' ? entry.action : ''
      title = rawTitle.trim().slice(0, 40) || rawId.trim().slice(0, 40)
      id = (rawId.trim() || title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')).slice(0, 48)
      destructive = entry.destructive === true
    }
    if (!id || !title || id === 'open' || id === 'dismiss' || seen.has(id)) continue
    seen.add(id)
    out.push({ id, title, ...(destructive ? { destructive: true } : {}) })
  }
  return out
}

export type NotificationBannerOptions = {
  appTitle?: string
  appIcon?: string
  apple?: boolean
  dark?: boolean
  reduceMotion?: boolean
  onOpen?: (notification: Notification) => void
  onDismiss?: (notification: Notification, reason: 'button' | 'swipe' | 'timeout' | 'action' | 'open') => void
  onAction?: (notification: Notification, action: NotificationAction) => void
}

export class NotificationBanner {
  readonly root: HTMLElement
  private readonly mainEl: HTMLElement
  private readonly iconEl: HTMLElement
  private readonly appEl: HTMLElement
  private readonly timeEl: HTMLElement
  private readonly titleEl: HTMLElement
  private readonly bodyEl: HTMLElement
  private readonly actionsEl: HTMLElement
  private readonly grabberEl: HTMLElement
  private _current: Notification | null = null
  private _actions: NotificationAction[] = []
  private _callbacks: Pick<NotificationBannerOptions, 'onOpen' | 'onDismiss' | 'onAction'> = {}
  private dragging = false
  private pointerId = -1
  private startY = 0
  private dragY = 0

  constructor(host: HTMLElement) {
    this.root = document.createElement('div')
    this.root.id = 'ios-notification-banner'
    this.root.className = 'ios-notification-banner'
    this.root.setAttribute('role', 'alert')
    this.root.setAttribute('aria-live', 'polite')
    this.root.setAttribute('data-visible', 'false')
    this.root.setAttribute('data-swiping', 'false')
    this.root.hidden = true

    this.mainEl = document.createElement('div')
    this.mainEl.className = 'ios-banner-main'

    this.iconEl = document.createElement('span')
    this.iconEl.className = 'ios-banner-icon'

    const content = document.createElement('div')
    content.className = 'ios-banner-content'
    const meta = document.createElement('div')
    meta.className = 'ios-banner-meta'
    this.appEl = document.createElement('span')
    this.appEl.className = 'ios-banner-app'
    this.timeEl = document.createElement('span')
    this.timeEl.className = 'ios-banner-time'
    meta.append(this.appEl, this.timeEl)

    this.titleEl = document.createElement('strong')
    this.titleEl.className = 'ios-banner-title'
    this.bodyEl = document.createElement('p')
    this.bodyEl.className = 'ios-banner-body'
    content.append(meta, this.titleEl, this.bodyEl)
    this.mainEl.append(this.iconEl, content)

    this.actionsEl = document.createElement('div')
    this.actionsEl.className = 'ios-banner-actions'

    this.grabberEl = document.createElement('div')
    this.grabberEl.className = 'ios-banner-grabber'
    this.grabberEl.setAttribute('aria-hidden', 'true')

    this.root.append(this.mainEl, this.actionsEl, this.grabberEl)
    host.append(this.root)

    this.mainEl.onclick = e => {
      e?.stopPropagation?.()
      if (Math.abs(this.dragY) > Number(systemCore.banner_tap_tolerance())) return
      this.open()
    }
    this.root.onpointerdown = e => this.onPointerDown(e)
    this.root.onpointermove = e => this.onPointerMove(e)
    this.root.onpointerup = e => this.onPointerEnd(e, false)
    this.root.onpointercancel = e => this.onPointerEnd(e, true)
  }

  get visible(): boolean { return !this.root.hidden && !!this._current }
  get current(): Notification | null { return this._current }
  get actions(): NotificationAction[] { return [...this._actions] }

  show(notification: Notification, options: NotificationBannerOptions = {}) {
    this._current = notification
    this._actions = extractNotificationActions(notification)
    this._callbacks = {
      onOpen: options.onOpen,
      onDismiss: options.onDismiss,
      onAction: options.onAction,
    }
    this.resetDrag()
    this.root.setAttribute('data-os', options.apple === false ? 'android' : 'ios')
    this.root.setAttribute('data-dark', String(!!options.dark))
    this.root.setAttribute('data-reduced-motion', String(!!options.reduceMotion))
    this.root.setAttribute('data-notification-id', notification.id)
    this.root.setAttribute('data-visible', 'true')

    if (options.appIcon) {
      const img = document.createElement('img')
      img.src = options.appIcon
      img.alt = ''
      this.iconEl.replaceChildren(img)
    } else {
      this.iconEl.replaceChildren(svgIcon(ICONS.bell, 16))
    }

    this.appEl.textContent = options.appTitle || notification.app
    this.timeEl.textContent = 'now'
    this.titleEl.textContent = notification.title || options.appTitle || notification.app
    this.bodyEl.textContent = notification.body || ''
    this.bodyEl.hidden = !notification.body

    const buttons: HTMLButtonElement[] = []
    for (const act of this._actions) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = act.destructive
        ? 'ios-banner-btn ios-banner-btn-custom ios-banner-btn-destructive'
        : 'ios-banner-btn ios-banner-btn-custom'
      btn.textContent = act.title
      btn.setAttribute('data-banner-action', 'custom')
      btn.setAttribute('data-action-id', act.id)
      if (act.destructive) btn.setAttribute('data-destructive', 'true')
      btn.onclick = e => {
        e?.stopPropagation?.()
        this.triggerAction(act.id)
      }
      buttons.push(btn)
    }

    const openBtn = document.createElement('button')
    openBtn.type = 'button'
    openBtn.className = 'ios-banner-btn ios-banner-btn-primary'
    openBtn.textContent = 'Open'
    openBtn.setAttribute('data-banner-action', 'open')
    openBtn.onclick = e => {
      e?.stopPropagation?.()
      this.open()
    }
    buttons.push(openBtn)

    const dismissBtn = document.createElement('button')
    dismissBtn.type = 'button'
    dismissBtn.className = 'ios-banner-btn'
    dismissBtn.textContent = 'Dismiss'
    dismissBtn.setAttribute('data-banner-action', 'dismiss')
    dismissBtn.onclick = e => {
      e?.stopPropagation?.()
      this.dismiss('button')
    }
    buttons.push(dismissBtn)

    this.actionsEl.replaceChildren(...buttons)
    this.root.hidden = false
  }

  open(): boolean {
    const note = this._current
    if (!note) return false
    const cb = this._callbacks.onOpen
    this.hide()
    cb?.(note)
    return true
  }

  triggerAction(actionId: string): boolean {
    const note = this._current
    if (!note) return false
    const action = this._actions.find(a => a.id === actionId)
    if (!action) return false
    const onAction = this._callbacks.onAction
    const onDismiss = this._callbacks.onDismiss
    this.hide()
    onAction?.(note, action)
    onDismiss?.(note, 'action')
    return true
  }

  swipeDismiss(deltaY = -48): boolean {
    if (!this.visible) return false
    if (systemCore.banner_should_dismiss(deltaY)) {
      this.dismiss('swipe')
      return true
    }
    this.resetDrag()
    return false
  }

  dismiss(reason: 'button' | 'swipe' | 'timeout' | 'action' | 'open' = 'button'): boolean {
    const note = this._current
    if (!note) return false
    const onDismiss = this._callbacks.onDismiss
    this.root.setAttribute('data-dismiss-reason', reason)
    this.hide()
    onDismiss?.(note, reason)
    return true
  }

  hide() {
    this._current = null
    this._actions = []
    this.resetDrag()
    this.root.hidden = true
    this.root.setAttribute('data-visible', 'false')
  }

  private resetDrag() {
    this.dragging = false
    this.pointerId = -1
    this.dragY = 0
    this.root.setAttribute('data-swiping', 'false')
    if (this.root.style) {
      this.root.style.transform = ''
      this.root.style.opacity = ''
    }
  }

  private onPointerDown(e: PointerEvent) {
    if (!this.visible) return
    const target = e.target as HTMLElement | null
    if (target?.tagName?.toUpperCase?.() === 'BUTTON' || target?.closest?.('button')) return
    e.stopPropagation?.()
    this.dragging = true
    this.pointerId = typeof e.pointerId === 'number' ? e.pointerId : 1
    this.startY = typeof e.clientY === 'number' ? e.clientY : 0
    this.dragY = 0
    this.root.setAttribute('data-swiping', 'true')
    this.root.setPointerCapture?.(this.pointerId)
  }

  private onPointerMove(e: PointerEvent) {
    if (!this.dragging) return
    if (typeof e.pointerId === 'number' && this.pointerId >= 0 && e.pointerId !== this.pointerId) return
    e.stopPropagation?.()
    const raw = (typeof e.clientY === 'number' ? e.clientY : this.startY) - this.startY
    this.dragY = Number(systemCore.banner_drag_translation(raw))
    if (this.root.style) {
      this.root.style.transform = `translate(-50%, ${Math.round(this.dragY)}px)`
      this.root.style.opacity = String(systemCore.banner_drag_opacity(raw))
    }
  }

  private onPointerEnd(e: PointerEvent, cancelled: boolean) {
    if (!this.dragging) return
    if (typeof e.pointerId === 'number' && this.pointerId >= 0 && e.pointerId !== this.pointerId) return
    e.stopPropagation?.()
    const finalY = !cancelled && typeof e.clientY === 'number' ? e.clientY - this.startY : this.dragY
    this.root.releasePointerCapture?.(this.pointerId)
    this.dragging = false
    if (!cancelled && systemCore.banner_should_dismiss(finalY)) {
      this.dismiss('swipe')
    } else {
      this.resetDrag()
    }
  }

  dispose() {
    this.hide()
    this.root.remove?.()
  }
}

export type FpsHudTier = 'good'|'warn'|'poor'|'idle'

export function fpsHudTier(fps:number):FpsHudTier { return runShell(shell.fps_tier,fps) }
export function formatFpsHud(fps:number,frameTimeMs:number):string {
  return readShell(shell.fps_caption,fps,frameTimeMs)
}

export class FpsHud {
  readonly root:HTMLElement
  private readonly dotEl:HTMLElement
  private readonly readoutEl:HTMLElement
  private readonly oil=newShell()
  private readonly stats=new Float64Array(this.oil.cells.buffer,this.oil.cells.byteOffset,3)
  private rafId=0
  private onChange?:(enabled:boolean)=>void
  private onVisibility:()=>void

  constructor(host:HTMLElement, options:{ onChange?:(enabled:boolean)=>void } = {}) {
    this.onChange = options.onChange
    this.root = document.createElement('div')
    this.root.id = 'ios-fps-hud'
    this.root.className = 'ios-fps-hud'
    this.root.setAttribute('role', 'status')
    this.root.setAttribute('aria-live', 'off')
    this.root.setAttribute('aria-label', 'Performance HUD')
    this.root.setAttribute('data-tier', 'idle')
    this.root.setAttribute('data-visible', 'false')
    this.root.hidden = true

    this.dotEl = document.createElement('span')
    this.dotEl.className = 'ios-fps-dot'
    this.dotEl.setAttribute('aria-hidden', 'true')
    this.readoutEl = document.createElement('span')
    this.readoutEl.className = 'ios-fps-readout'
    this.readoutEl.textContent = formatFpsHud(0, 0)
    this.root.append(this.dotEl, this.readoutEl)
    host.append(this.root)

    this.onVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        this.stopLoop()
      } else if (this.visible) {
        this.startLoop()
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener?.('visibilitychange', this.onVisibility)
    }
  }

  get visible():boolean { return this.oil.hud_enabled() }
  get active():boolean { return this.rafId!==0 }
  get fps():number { return this.stats[1] }
  get frameTimeMs():number { return this.stats[2] }

  setEnabled(on:boolean):boolean {
    const next=!!on
    this.oil.hud_enable(next)
    this.root.hidden=!next
    this.root.setAttribute('data-visible',String(next))
    if (next) {
      this.renderReadout(0,0)
      this.startLoop()
    } else this.stopLoop()
    this.onChange?.(next)
    return next
  }
  toggle():boolean { return this.setEnabled(!this.visible) }
  show():boolean { return this.setEnabled(true) }
  hide():boolean { return this.setEnabled(false) }

  private renderReadout(fps:number, frameMs:number) {
    this.readoutEl.textContent = formatFpsHud(fps, frameMs)
    this.root.setAttribute('data-tier', fpsHudTier(fps))
  }

  private startLoop() {
    if (this.rafId || !this.visible) return
    if (typeof document !== 'undefined' && document.hidden) return
    if (typeof requestAnimationFrame !== 'function') return
    this.rafId = requestAnimationFrame(this.tick)
  }

  private stopLoop() {
    if (this.rafId) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.oil.hud_suspend()
  }

  private tick=(now:number)=>{
    this.rafId=0
    if (!this.visible || document.hidden) return
    this.stats[0]=now
    if (this.oil.hud_sample()) this.renderReadout(this.fps,this.frameTimeMs)
    this.startLoop()
  }

  dispose() {
    this.setEnabled(false)
    if (typeof document !== 'undefined') {
      document.removeEventListener?.('visibilitychange', this.onVisibility)
    }
    this.root.remove?.()
  }
}

export type SimulatorControlsHost = {
  services:Services
  getDevice:()=>Device
  getApp:()=>App|undefined
  biometricKind:()=>BiometricKind
  onScreenshot:()=>void
  onShake:()=>void
  onToggleKeyboard:()=>void
  isKeyboardVisible:()=>boolean
  onBiometrics:(matched:boolean)=>BiometricOutcome
  onNotice?:(message:string)=>void
  onLocation?:(location:SimulatedLocation)=>SimulatedLocation|void
  onRoute?:(route:LocationRouteId)=>LocationRouteId|void
  isMuted?:()=>boolean
  onToggleAudio?:()=>void
  isFpsHudVisible?:()=>boolean
  onToggleFpsHud?:(visible:boolean)=>void
  onOpenURL?:(url:string)=>unknown
  onClipboard?:(action:'get'|'set', text?:string)=>string|void|Promise<string|void>
  onClearData?:()=>void|Promise<void>
  onExportSnapshot?:()=>void|Promise<void>
  onImportSnapshot?:()=>void|Promise<void>
  onAppearanceMode?:(mode:AppearanceMode)=>void
}

const locations=new Map(Object.entries(SIMULATOR_LOCATIONS))

export class SimulatorControls {
  readonly root:HTMLElement
  private readonly view:{root:HTMLElement}
  constructor(parent:HTMLElement,host:SimulatorControlsHost) {
    this.view=readShell(shell.mount_controls,parent,host,locations,DYNAMIC_TYPE_PRESETS)
    this.root=this.view.root
  }
  applyLocation():SimulatedLocation|null { return readShell(shell.apply_location,this.view)??null }
  sendPush():ReturnType<Services['deliver']>|{delivered:false,reason:'no_app'} {
    return readShell(shell.test_push,this.view)
  }
  sync() { runShell(shell.sync_controls,this.view) }
}

export class Phone {
  services = new Services(sessionStorage)
  private oil=this.services.oil
  get page():SystemPage { return this.oil.page() }
  canvas=document.createElement('canvas')
  readonly biometricPill:BiometricPill
  readonly notificationBanner:NotificationBanner
  private background={}
  private paint?:Paint
  private timer=0
  private updateTimer=0
  private query=''
  private summary?:string
  private pendingFrame=0
  private hits=document.createElement('div')
  private pendingBio?:{resolve:(outcome:BiometricOutcome)=>void}
  private guestBio?:{app:string,request:BiometricRequest,shown:boolean}
  constructor(private host:Host,root:HTMLElement) {
    const c=this.canvas
    c.id='system'; c.hidden=true; c.tabIndex=0; c.setAttribute('aria-label','Simulated operating system')
    this.hits.id='system-actions'
    root.append(c,this.hits)
    this.biometricPill=new BiometricPill(root)
    this.notificationBanner=new NotificationBanner(root)
    this.services.active=app=>supportsPlatform(app,host.get().device.os)
    this.services.changed=()=>{ this.draw(); host.update() }
    this.services.onBiometrics=outcome=>runShell(shell.device_event,this,'biometrics',outcome)
    this.services.onBiometricRequest=(app,request)=>{
      if (this.guestBio?.shown && this.guestBio.app===app) this.hideBiometrics()
      if (request) this.guestBio={app,request,shown:false}
      else if (this.guestBio?.app===app) this.guestBio=undefined
      this.syncBiometrics()
    }
    this.services.onShake=event=>runShell(shell.device_event,this,'device.shake',event)
    this.services.onLocation=loc=>runShell(shell.device_event,this,'location',loc)
    this.services.receive=(message,alert,token)=>{
      const duration=runShell(shell.receive_message,this,message,alert,token)
      if (!duration) return
      clearTimeout(this.timer)
      const state=this.host.get()
      const hw=this.services.state.hardware
      const appObj=state.apps.find(a=>a.id===message.app)
      this.notificationBanner.show(message,{
        appTitle:appObj?.title || message.app,
        appIcon:appObj?.icon || (appObj ? '/builds/'+appObj.id+'/icon.png' : undefined),
        apple:state.device.os==='ios',
        dark:!!hw.dark,
        reduceMotion:!!hw.reduceMotion,
        onOpen:note=>{
          try { this.openNotification(note.id) } catch {}
        },
        onDismiss:()=>{
          this.dismissBanner(token)
        },
        onAction:(note,action)=>{
          const detail={id:note.id,action:action.id,title:action.title,data:note.data}
          this.services.log(note.app,'notification.action',detail)
          const live=this.host.get()
          if (live.session && typeof live.session.event==='function') {
            live.session.event('notification.action',JSON.stringify(detail))
          }
        },
      })
      this.timer=window.setTimeout(()=>this.dismissBanner(token),duration)
      this.draw()
    }
    window.addEventListener('keydown',e=>runShell(shell.search_keydown,this,e,isEditableTarget(e.target)),true)
  }
  biometricKind():BiometricKind { return runShell(shell.biometric_kind,this) }
  // Keep a guest's sheet with its app. Going Home hides the sheet without
  // answering it, and returning to the app shows it again.
  private syncBiometrics() {
    const guest=this.guestBio
    if (!guest) return
    const visible=this.page==='app' && this.host.get().app?.id===guest.app
    if (visible===guest.shown) return
    guest.shown=visible
    if (visible) void this.requestBiometrics(guest.request.reason,guest.request)
    else this.hideBiometrics()
  }
  private hideBiometrics() {
    this.pendingBio=undefined
    this.biometricPill.hide()
  }
  requestBiometrics(reason?:string,labels:BiometricRequest={}):Promise<BiometricOutcome> {
    if (this.pendingBio) this.cancelBiometrics()
    const kind=this.biometricKind()
    const enrolled=this.services.biometrics.enrolled
    const reduceMotion=!!this.services.state.hardware.reduceMotion
    return new Promise<BiometricOutcome>(resolve=>{
      this.pendingBio={resolve}
      this.biometricPill.prompt({kind,reason,enrolled,reduceMotion,title:labels.title,negative:labels.negative},decision=>{
        if (decision==='match') this.triggerBiometrics(true)
        else if (decision==='fail') this.triggerBiometrics(false)
        else this.cancelBiometrics()
      })
    })
  }
  triggerBiometrics(matched:boolean):BiometricOutcome {
    // Any answer settles the sheet. A guest that keeps its prompt open
    // after a mismatch asks again.
    if (this.guestBio?.shown) this.guestBio=undefined
    const outcome:BiometricOutcome=readShell(shell.trigger_biometrics,this,matched)
    const pending=this.pendingBio
    this.pendingBio=undefined
    pending?.resolve(outcome)
    return outcome
  }
  cancelBiometrics():BiometricOutcome {
    if (this.guestBio?.shown) this.guestBio=undefined
    const state=this.host.get()
    const app=this.page==='app' && state.app ? state.app.id : 'system'
    const kind=this.biometricKind()
    const enrolled=this.services.biometrics.enrolled
    const outcome:BiometricOutcome={
      ok:false, enrolled, kind, result:'cancelled', cancelled:true, app, time:Date.now(),
    }
    this.services.log(app,'biometrics.cancel',{enrolled,kind,result:'cancelled'})
    this.biometricPill.showCancelled(kind,!!this.services.state.hardware.reduceMotion)
    if (this.page==='app' && state.app && typeof state.session?.event==='function') {
      state.session.event('biometrics',JSON.stringify(outcome))
    }
    const pending=this.pendingBio
    this.pendingBio=undefined
    pending?.resolve(outcome)
    return outcome
  }
  triggerShake(source:ShakeEvent['source']='ui'):ShakeEvent { return readShell(shell.trigger_shake,this,source) }
  setLocation(loc:Partial<SimulatedLocation>|string):SimulatedLocation { return readShell(shell.change_location,this,loc) }
  get notifications():Notification[] {
    return observations.notifications(this.host.get().apps,this.services.state.notifications)
  }
  deviceChanged() { runShell(shell.reset_display,this) }
  get view():View { return this.oil.shell_view() }
  get active():boolean { return this.oil.shell_active() }
  private dismissBanner(token=this.oil.banner_id()) {
    this.notificationBanner.hide()
    if (this.oil.dismiss_banner(token)) { clearTimeout(this.timer); this.draw() }
  }
  refresh=()=>{
    if (!this.pendingFrame) this.pendingFrame=requestAnimationFrame(()=>{this.pendingFrame=0; this.draw()})
  }
  go=(page:SystemPage)=>runShell(shell.change_page,this,page)
  unlock() { runShell(shell.unlock_phone,this) }
  answer(granted:boolean) { runShell(shell.answer_prompt,this,granted) }
  openNotification(id?:string) { runShell(shell.open_notification,this,id) }
  key=(code:string,up=false)=>runShell(shell.dispatch,this,this.oil.shell_key(code,up),undefined)
  private search(value:string) { runShell(shell.search_apps,this,value) }
  private touch:Touch=(action,point)=>{
    const {display:m,device}=this.host.get(),pt={x:point.x*m.width/m.px,y:point.y*m.height/m.py}
    runShell(shell.dispatch,this,this.oil.shell_touch(action,milli(pt.x),milli(pt.y),milli(m.width),milli(m.height),device.os==='ios'),pt)
  }
  readonly session:Session={
    cancel:()=>this.oil.cancel_touch(),
    scroll:dy=>{this.oil.scroll_by(milli(dy));this.refresh()},
    restart:()=>this.go('home'),resize:()=>this.draw(),framebuffer:()=>this.canvas,
    capture:()=>readShell(shell.capture_phone,this)??null,
    inspect:()=>({...this.paint!.inspect(),description:this.summary}),
    key:this.key,touch:this.touch,sound:()=>{},dispose:()=>{},text:v=>this.search(v),
  }
  draw() {
    this.syncBiometrics()
    const c=this.canvas
    clearTimeout(this.updateTimer)
    c.hidden=this.hits.hidden=!this.active
    this.hits.replaceChildren()
    this.oil.set_max(0)
    if (c.hidden) { this.paint=undefined; return }
    const {device,display,apps}=this.host.get(),{hardware:hw,badges,notifications}=this.services.state
    const p=this.paint=new Paint(c,display)
    const summary=this.summary=shell.view_summary(this.view,this.page)
    c.setAttribute('aria-label',summary)
    c.style.clipPath=''
    compose(p,this,this.background,{
      apps,apple:device.os==='ios',hw,badges,go:this.go,launch:app=>this.host.launch(app),refresh:this.refresh,
    },page=>{
      const data=observations.panel(page,this.host.get(),this.query,notifications,this.services.banner)
      return {rows:{...data,phone:this,hw,prompt:this.services.prompt,names:pageNames},preview:i=>this.host.preview(data.tasks[i].id)}
    })
    for (const control of p.controls) {
      const button=document.createElement('button')
      button.setAttribute('aria-label',control.label)
      Object.assign(button.style,{left:control.x+'px',top:control.y+'px',width:control.width+'px',height:control.height+'px'})
      button.onclick=control.perform
      this.hits.append(button)
    }
    const recordingPulse = this.page === 'quick' && !!this.host.isRecording?.()
    const frozenClock = typeof hw.clockMs === 'number' && Number.isFinite(hw.clockMs)
    const tick = recordingPulse
      ? 450
      : (frozenClock && !(this.page === 'clock' && this.oil.watch_running())
        ? 0 : this.oil.refresh_delay(Date.now()))
    if (tick) this.updateTimer=window.setTimeout(this.refresh,tick)
  }
}
