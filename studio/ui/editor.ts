import { basicSetup } from 'codemirror'
import { EditorState, RangeSet, StateEffect, StateField, type ChangeSpec, type Text } from '@codemirror/state'
import { EditorView, GutterMarker, keymap, lineNumberMarkers, lineNumbers } from '@codemirror/view'
import { indentWithTab, isolateHistory, redo, toggleComment, undo } from '@codemirror/commands'
import {
  foldService, forceParsing, getIndentUnit, HighlightStyle, indentRange, indentService, indentString,
  indentUnit, language, matchBrackets, StreamLanguage, StringStream, syntaxHighlighting, syntaxTree,
  syntaxTreeAvailable, type StreamParser
} from '@codemirror/language'
import {
  acceptCompletion, autocompletion, closeCompletion, completeAnyWord, snippetCompletion,
  startCompletion, type Completion, type CompletionContext
} from '@codemirror/autocomplete'
import { openSearchPanel, search } from '@codemirror/search'
import { lintGutter, setDiagnostics } from '@codemirror/lint'
import { swift } from '@codemirror/legacy-modes/mode/swift'
import { kotlin, objectiveC } from '@codemirror/legacy-modes/mode/clike'
import { javaLanguage } from '@codemirror/lang-java'
import { autoCloseTags, completeFromSchema, xmlLanguage } from '@codemirror/lang-xml'
import { tags as t } from '@lezer/highlight'

type Hooks = {
  change: (text:string) => void
  cursor: (line:number, column:number) => void
  run: () => void
  save: () => void
  breakpoint: (line:number, enabled:boolean) => void
}
type Issue = {line:number, column?:number, severity:'error'|'warning', message:string}
type Command = 'find'|'undo'|'redo'|'format'|'complete'|'toggleComment'
type Buffer = {state:EditorState, scroll:ReturnType<EditorView['scrollSnapshot']>}

const mono = '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace'
const theme = EditorView.theme({
  '&': {height:'100%', width:'100%', minWidth:0, minHeight:0, backgroundColor:'#141619', color:'#d2d6dc', fontSize:'13px'},
  '&.cm-focused': {outline:'none'},
  '.cm-scroller': {fontFamily:mono, lineHeight:'1.72', overflow:'auto', scrollbarColor:'#40454c transparent', scrollbarWidth:'thin'},
  '.cm-content': {padding:'12px 0 24px', caretColor:'#c1fbdf'},
  '.cm-line': {padding:'0 18px 0 6px'},
  '.cm-cursor, .cm-dropCursor': {borderLeftColor:'#c1fbdf', borderLeftWidth:'2px'},
  '.cm-gutters': {backgroundColor:'#141619', color:'#78808b', border:'none'},
  '.cm-lineNumbers .cm-gutterElement': {minWidth:'4ch', padding:'0 4px 0 15px', position:'relative', cursor:'pointer'},
  '.cm-lineNumbers .cm-gutterElement::before': {
    content:'""', position:'absolute', left:'3px', top:'50%', transform:'translateY(-50%)',
    width:'8px', height:'8px', borderRadius:'50%'
  },
  '.cm-lineNumbers .cm-gutterElement:hover::before': {backgroundColor:'#ec777766'},
  '.cm-lineNumbers .cm-gutterElement.cm-breakpoint::before': {backgroundColor:'#fb777a'},
  '.cm-foldGutter': {width:'16px', textAlign:'center', color:'#67707c'},
  '.cm-foldGutter .cm-gutterElement:hover': {color:'#d2d6dc'},
  '.cm-foldPlaceholder': {color:'#adbac8', background:'#292e35', border:'none', padding:'0 5px'},
  '.cm-activeLine, .cm-activeLineGutter': {backgroundColor:'#1c2024'},
  '.cm-activeLineGutter': {color:'#c1c8d1'},
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {backgroundColor:'#34475b'},
  '.cm-selectionMatch': {backgroundColor:'#405d544f'},
  '.cm-searchMatch': {backgroundColor:'#b37a2c55', outline:'1px solid #b37a2c88'},
  '.cm-searchMatch.cm-searchMatch-selected': {backgroundColor:'#bd8733aa'},
  '&.cm-focused .cm-matchingBracket': {backgroundColor:'#355849', color:'#bdffdd', borderRadius:'2px'},
  '&.cm-focused .cm-nonmatchingBracket': {backgroundColor:'#672d34', color:'#ffb8b8'},
  '.cm-gutter-lint': {width:'15px'},
  '.cm-gutter-lint .cm-gutterElement': {padding:'0 2px', display:'flex', alignItems:'center'},
  '.cm-lint-marker': {width:'11px', height:'11px', backgroundSize:'contain'},
  '.cm-panels, .cm-tooltip': {backgroundColor:'#202429', color:'#d2d6dc', border:'1px solid #363c43', fontSize:'12px'},
  '.cm-tooltip': {borderRadius:'6px', overflow:'hidden', boxShadow:'0 6px 24px #0005'},
  '.cm-tooltip.cm-tooltip-autocomplete > ul': {
    fontFamily:mono, padding:'3px', minWidth:'min(250px, 90vw)', maxHeight:'min(204px, 45vh)', scrollbarWidth:'thin'
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {borderRadius:'3px', padding:'1px 7px', lineHeight:'1.65'},
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {background:'#324e4b', color:'#f2f8f7'},
  '.cm-completionMatchedText': {textDecoration:'none', color:'#91e6c0', fontWeight:600},
  '.cm-completionDetail': {color:'#a2adb9', fontStyle:'normal', fontSize:'11px', marginLeft:'12px'},
  '.cm-panel.cm-search': {padding:'6px 28px 6px 10px', lineHeight:'1.7', colorScheme:'dark'},
  '.cm-panel.cm-search label': {display:'inline-flex', alignItems:'center', verticalAlign:'middle', gap:'3px', fontSize:'11px'},
  '.cm-panel.cm-search input[type=checkbox]': {margin:0, accentColor:'#88d9bd'},
  '.cm-panel.cm-search button': {color:'#d2d6dc', cursor:'pointer', padding:'3px 7px'},
  '.cm-panel.cm-search button[name=close]': {fontSize:'17px', lineHeight:1, top:'5px', right:'3px'},
  '.cm-button, .cm-textfield': {border:'1px solid #40454d', background:'#292e34', borderRadius:'4px', color:'#d2d6dc', fontSize:'12px'},
  '.cm-button:hover': {background:'#384048'},
  '.cm-textfield': {background:'#141619', padding:'3px 6px', fontFamily:mono, width:'14ch', maxWidth:'100%'},
  '.cm-textfield:focus, .cm-button:focus-visible': {outline:'1px solid #7ecbb2'}
}, {dark:true})

const colors = syntaxHighlighting(HighlightStyle.define([
  {tag:t.comment, color:'#84958f'},
  {tag:[t.keyword, t.modifier, t.meta, t.processingInstruction], color:'#c6a3f4'},
  {tag:[t.string, t.character, t.attributeValue], color:'#edb184'},
  {tag:[t.number, t.bool, t.null, t.atom, t.escape], color:'#e9cd8d'},
  {tag:[t.typeName, t.className, t.tagName, t.namespace], color:'#8cbcf6'},
  {tag:[t.propertyName, t.attributeName, t.function(t.variableName), t.definition(t.variableName),
        t.function(t.propertyName), t.standard(t.variableName)], color:'#88d9bd'},
  {tag:[t.operator, t.punctuation], color:'#abb6c3'},
  {tag:t.invalid, color:'#ff858d'}
]))

// Stream modes tokenize some framework types and selectors as plain variables.
// Retain each mode's parser state, indentation and comment handling.
function stream(parser:StreamParser<unknown>) {
  const language = StreamLanguage.define({
    ...parser,
    token(input, state) {
      const style = parser.token(input, state)
      if (style !== 'variable' && style !== 'def') return style
      const word = input.current()
      if (parser === swift && /^(some|any|macro|package|borrowing|consuming)$/.test(word)) return 'keyword'
      if (parser === objectiveC && word === '@' && input.peek() === '"') return 'string'
      if (/^[A-Z]/.test(word)) return 'type'
      if (input.string[input.start - 1] === '.' || input.match(/^\s*\(/, false)) return 'property'
      if (parser === objectiveC && input.match(/^\s*[:\]]/, false)) return 'property'
      return style
    },
    indent(state, line, context) {
      const depth = parser.indent?.(state, line, context) ?? null
      if (parser === swift && depth !== null && /^\.[a-zA-Z_]/.test(line)) return depth + context.unit
      return depth
    }
  })
  return [language, foldService.of((state, from, to) => {
    const open = state.sliceDoc(from, to).search(/[{[(]\s*(?:\/\/.*)?$/)
    if (open < 0) return null
    const pos = from + open
    if (/comment|string/i.test(syntaxTree(state).resolveInner(pos, 1).name)) return null
    const pair = matchBrackets(state, pos, 1, {maxScanDistance:state.doc.length})
    return pair?.matched && pair.end && pair.end.from > to ? {from:pos + 1, to:pair.end.from} : null
  })]
}

const modes = {
  swift:stream(swift), kotlin:stream(kotlin), objc:stream(objectiveC), java:javaLanguage,
  xml:[xmlLanguage, autoCloseTags], text:[]
}
type Mode = keyof typeof modes
function modeFor(path:string):Mode {
  switch (path.split('.').pop()?.toLowerCase()) {
    case 'swift': return 'swift'
    case 'kt': case 'kts': return 'kotlin'
    case 'm': case 'mm': case 'h': return 'objc'
    case 'java': return 'java'
    case 'xml': case 'plist': return 'xml'
    default: return 'text'
  }
}

function words(type:string, list:string):Completion[] {
  return list.split(' ').map(label => ({label, type}))
}
function snippet(label:string, template:string, detail:string, type='function') {
  return snippetCompletion(template, {label, detail, type, boost:8})
}

const androidTypes = words('class', 'Activity Bundle Intent Context View ViewGroup LinearLayout FrameLayout ScrollView TextView Button EditText ImageView Color Gravity Toast SharedPreferences')
const onCreate = {
  kotlin:'onCreate(savedInstanceState: Bundle?) {\n\tsuper.onCreate(savedInstanceState)\n\t#{}\n}',
  java:'onCreate(Bundle savedInstanceState) {\n\tsuper.onCreate(savedInstanceState);\n\t#{}\n}'
}
const viewDidLoad = 'viewDidLoad {\n\t[super viewDidLoad];\n\t#{}\n}'
const catalog = {
  swift:[
    ...words('keyword', 'import struct class protocol extension enum func var let private public static return if else for in switch case guard self some async await try throws true false nil'),
    ...words('class', 'SwiftUI View App Scene WindowGroup Color Image Label List ScrollView Spacer NavigationStack NavigationLink ForEach Divider String Bool Int Double'),
    ...words('property', 'body background cornerRadius opacity bold onAppear onTapGesture navigationTitle'),
    snippet('padding', 'padding(#{})', 'SwiftUI', 'method'),
    snippet('font', 'font(.#{headline})', 'SwiftUI', 'method'),
    snippet('frame', 'frame(width: #{width}, height: #{height})', 'SwiftUI', 'method'),
    snippet('foregroundStyle', 'foregroundStyle(.#{primary})', 'SwiftUI', 'method'),
    snippet('struct', 'struct #{ContentView}: View {\n\tvar body: some View {\n\t\t#{}\n\t}\n}', 'SwiftUI view'),
    snippet('@State', '@State private var #{1:count} = #{2:0}', 'SwiftUI state'),
    snippet('Text', 'Text("#{Hello}")', 'SwiftUI'),
    snippet('Button', 'Button("#{Title}") {\n\t#{}\n}', 'SwiftUI'),
    snippet('VStack', 'VStack(spacing: #{1:12}) {\n\t#{0}\n}', 'SwiftUI'),
    snippet('HStack', 'HStack(spacing: #{1:8}) {\n\t#{0}\n}', 'SwiftUI'),
    snippet('func', 'func #{name}(#{}) {\n\t#{}\n}', 'Function'),
    snippet('print', 'print(#{value})', 'Console')
  ],
  kotlin:[
    ...androidTypes,
    ...words('keyword', 'package import class data object interface fun val var private public override return when if else for in is as this super suspend true false null'),
    ...words('class', 'String Int Float Boolean List MutableList Unit'),
    ...words('property', 'text textSize gravity orientation layoutParams visibility setTextColor setBackgroundColor setPadding setContentView addView findViewById'),
    snippet('fun', 'fun #{name}(#{}) {\n\t#{}\n}', 'Function'),
    snippet('apply', 'apply {\n\t#{}\n}', 'Kotlin', 'method'),
    snippet('setOnClickListener', 'setOnClickListener {\n\t#{}\n}', 'View', 'method'),
    snippet('println', 'println(#{value})', 'Console')
  ],
  objc:[
    ...words('keyword', '#import @interface @implementation @end @property @selector @class @autoreleasepool static const void int float unsigned return if else for self super nil YES NO'),
    ...words('class', 'NSObject NSString NSArray NSDictionary NSInteger CGFloat BOOL UIViewController UIView UILabel UIButton UITextField UIImageView UIScrollView UIColor UIFont CGRect'),
    ...words('property', 'view text font textColor textAlignment backgroundColor frame bounds layer cornerRadius hidden enabled'),
    snippet('viewDidLoad', '- (void)' + viewDidLoad, 'UIViewController'),
    snippet('@property', '@property (nonatomic, strong) #{UIView} *#{view};', 'Property'),
    snippet('alloc', '[[#{UIView} alloc] initWithFrame:#{CGRectZero}]', 'UIKit'),
    snippet('addSubview', '[#{self.view} addSubview:#{view}];', 'UIView'),
    snippet('CGRectMake', 'CGRectMake(#{x}, #{y}, #{width}, #{height})', 'Core Graphics'),
    snippet('NSLog', 'NSLog(@"#{message}");', 'Console')
  ],
  java:[
    ...androidTypes,
    ...words('keyword', 'package import public private protected class extends implements interface new static final void int boolean float double long this super return if else for while switch case try catch throw true false null'),
    ...words('class', 'String Integer Boolean List ArrayList Map HashMap'),
    ...words('method', 'setContentView findViewById addView setText setTextSize setTextColor setGravity setOrientation setPadding setBackgroundColor setLayoutParams setVisibility'),
    snippet('setOnClickListener', 'setOnClickListener(v -> {\n\t#{}\n});', 'View', 'method'),
    snippet('for', 'for (int #{i} = 0; #{i} < #{count}; #{i}++) {\n\t#{}\n}', 'Loop'),
    snippet('Log', 'android.util.Log.d("#{TAG}", "#{message}");', 'Console')
  ]
}

function codeCompletions(mode:keyof typeof catalog, before:string) {
  const member = before.endsWith('.')
  const choices = new Map<string, Completion>()
  for (const item of catalog[mode]) {
    if (!member || item.type === 'method' || item.type === 'property') choices.set(item.label, item)
  }
  if (mode === 'kotlin' || mode === 'java') {
    if (/\bsuper\.$/.test(before)) {
      const call = 'onCreate(#{savedInstanceState})' + (mode === 'java' ? ';' : '')
      choices.set('onCreate', snippet('onCreate', call, 'Activity', 'method'))
    } else if (!member) {
      const prefix = mode === 'kotlin'
        ? /\bfun\s+$/.test(before) ? '' : /\boverride\s+$/.test(before) ? 'fun ' : 'override fun '
        : /\bvoid\s+$/.test(before) ? '' : /\b(public|protected)\s+$/.test(before) ? 'void ' : '@Override\nprotected void '
      choices.set('onCreate', snippet('onCreate', prefix + onCreate[mode], 'Activity'))
    }
  } else if (mode === 'objc') {
    if (/\[[^\]\n]+\s+$/.test(before)) {
      choices.set('addSubview', snippet('addSubview', 'addSubview:#{view}', 'UIView', 'method'))
      for (const item of words('method', 'alloc init viewDidLoad')) choices.set(item.label, item)
    } else if (/[-+]\s*\(void\)\s*$/.test(before)) {
      choices.set('viewDidLoad', snippet('viewDidLoad', viewDidLoad, 'UIViewController'))
    }
  }
  return choices
}

const dimensions = ['match_parent', 'wrap_content', '0dp']
const xmlSchema = completeFromSchema(
  'manifest uses-sdk uses-permission application activity service intent-filter action category resources string color style item dimen LinearLayout FrameLayout ScrollView TextView Button EditText ImageView View'.split(' ').map(name => ({name})),
  [
    {name:'xmlns:android', global:true, values:['http://schemas.android.com/apk/res/android']},
    ...Object.entries({
      layout_width:dimensions, layout_height:dimensions, orientation:['horizontal', 'vertical'],
      exported:['true', 'false'], gravity:['center', 'start', 'end'], visibility:['visible', 'gone', 'invisible'],
      name:[], label:[], theme:[], id:[], text:[], textSize:[], textColor:[], background:[], padding:[], layout_margin:[]
    }).map(([name, values]) => ({name:'android:' + name, global:true, values}))
  ]
)
const xmlSnippets:Record<string, string> = {
  TextView:'TextView\n\tandroid:layout_width="wrap_content"\n\tandroid:layout_height="wrap_content"\n\tandroid:text="#{Hello}" />',
  LinearLayout:'LinearLayout xmlns:android="http://schemas.android.com/apk/res/android"\n\tandroid:layout_width="match_parent"\n\tandroid:layout_height="match_parent"\n\tandroid:orientation="vertical">\n\t#{}\n</LinearLayout>',
  activity:'activity android:name=".#{MainActivity}" android:exported="#{false}" />',
  string:'string name="#{key}">#{value}</string>'
}

function xmlCompletions(context:CompletionContext) {
  const result = xmlSchema(context)
  if (!result || result instanceof Promise) return result
  return {...result, options:result.options.map(option => {
    const body = xmlSnippets[option.label.replace(/^</, '')]
    return body ? snippet(option.label, (option.label.startsWith('<') ? '<' : '') + body, 'Android XML', 'type') : option
  })}
}

// Index only code tokens. Reuse the index across cursor moves, and let it go
// with the syntax tree when CodeMirror reparses a changed document.
const symbolCache = new WeakMap<ReturnType<typeof syntaxTree>, Completion[]>()
function symbols(state:EditorState) {
  const tree = syntaxTree(state)
  const cached = symbolCache.get(tree)
  if (cached) return cached
  const entries = new Map<string, Completion>()
  tree.iterate({enter(node) {
    if (node.name === 'AttributeValue') {
      const value = state.sliceDoc(node.from + 1, node.to - 1)
      const tag = node.node.parent?.parent?.getChild('TagName')
      const attr = node.node.parent?.getChild('AttributeName')
      const kind = tag && attr && state.sliceDoc(attr.from, attr.to) === 'name' && state.sliceDoc(tag.from, tag.to)
      const label = value.startsWith('@+id/') ? value.replace('@+', '@')
        : kind && /^(string|color|dimen|style|bool|integer)$/.test(kind) ? '@' + kind + '/' + value : null
      if (label) entries.set(label, {label, type:'constant'})
      return
    }
    if (!/^(Definition|TypeName|typeName|propertyName|variableName(?:\.definition)?)$/.test(node.name)) return
    const label = state.sliceDoc(node.from, node.to).replace(/^\./, '')
    if (!/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(label) || entries.has(label)) return
    const type = /^[A-Z]/.test(label) ? 'class'
      : node.name === 'propertyName' ? 'property'
      : state.sliceDoc(node.to, node.to + 1) === '(' ? 'function' : 'variable'
    entries.set(label, {label, type})
  }})
  const result = [...entries.values()]
  symbolCache.set(tree, result)
  return result
}

function completions(mode:Mode, buffers:Map<string, Buffer>) {
  return (context:CompletionContext) => {
    if (mode === 'text') return completeAnyWord(context)
    const {state, pos, explicit} = context
    const node = syntaxTree(state).resolveInner(pos, -1)
    if (/comment|string|characterliteral|textblock|cdata/i.test(node.name)) return null
    const word = context.matchBefore(mode === 'xml' ? /@[\w/]*$/ : /[@#]?[\p{L}\p{N}_$]*$/u)
    if (mode === 'xml' && !word) return xmlCompletions(context)
    const from = word?.from ?? pos
    const before = state.sliceDoc(Math.max(state.doc.lineAt(from).from, from - 96), from)
    const member = before.endsWith('.')
    if (!explicit && !word?.text && !member) return null
    const resource = /\bR\.(\w+)\.$/.exec(before)?.[1]
    const choices = mode === 'xml' || resource ? new Map<string, Completion>() : codeCompletions(mode, before)
    function addSymbols(source:EditorState, path?:string) {
      for (const symbol of symbols(source)) {
        if (resource && !symbol.label.startsWith('@' + resource + '/')) continue
        if (member && !resource && symbol.type !== 'property' && symbol.type !== 'function') continue
        const label = resource ? symbol.label.slice(resource.length + 2) : symbol.label
        if (label === word?.text || choices.has(label)) continue
        choices.set(label, {...symbol, label, detail:path?.split('/').pop(), boost:path ? 2 : 6})
      }
    }
    if (!resource) addSymbols(state)
    for (const [path, file] of buffers) {
      const other = modeFor(path)
      if (resource ? other === 'xml' : mode === other ||
          (mode === 'java' || mode === 'kotlin') && (other === 'java' || other === 'kotlin')) {
        addSymbols(file.state, path)
      }
    }
    return {from, options:[...choices.values()], validFor:mode === 'xml' ? /^@[\w/]*$/ : /^[@#]?[\p{L}\p{N}_$]*$/u}
  }
}

const setPoints = StateEffect.define<number[]>()
const dot = new class extends GutterMarker { elementClass = 'cm-breakpoint' }()
const points = StateField.define<Set<number>>({
  create:() => new Set(),
  update(lines, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setPoints)) {
        return new Set(effect.value.filter(n => Number.isInteger(n) && n > 0 && n <= tr.newDoc.lines))
      }
    }
    if (!tr.docChanged || !lines.size) return lines
    const mapped = new Set<number>()
    for (const n of lines) {
      const pos = tr.changes.mapPos(tr.startState.doc.line(n).from, 1)
      mapped.add(tr.newDoc.lineAt(pos).number)
    }
    return mapped
  },
  provide:field => lineNumberMarkers.compute([field, 'doc'], state =>
    RangeSet.of([...state.field(field)].map(n => dot.range(state.doc.line(n).from)), true))
})

function position(doc:Text, line:number, column=1) {
  const target = doc.line(Math.max(1, Math.min(doc.lines, Math.trunc(line) || 1)))
  return target.from + Math.max(0, Math.min(target.length, (Math.trunc(column) || 1) - 1))
}

// Leading spaces may be part of a literal, including on a closing delimiter.
const preserveLiterals = indentService.of(({state}, pos) => {
  const tree = syntaxTree(state)
  if (/^(string|TextBlock|Cdata|AttributeValue)$/.test(tree.resolveInner(pos, 1).name)) return null
  if (xmlLanguage.isActiveAt(state, pos)) {
    const previous = tree.resolveInner(pos, -1)
    if (previous.name === 'Text' && /\S/.test(state.sliceDoc(previous.from, previous.to))) return null
  }
})

// Feed each stream parser the newly indented lines in order. Re-running its
// indent query against the old document for every line can misalign nested
// continuations and repeatedly tokenize thousands of preceding characters.
function indentStream(state:EditorState, parser:StreamParser<unknown>, from:number, to:number) {
  const unit = getIndentUnit(state)
  const context = parser.startState?.(unit)
  const tree = syntaxTree(state)
  const edits:ChangeSpec[] = []
  let pos = 0, previous = ''
  for (const line of state.doc.iterLines()) {
    if (pos > to || pos > tree.length) break
    const body = line.trimStart(), width = line.length - body.length
    let text = line
    if (pos + line.length >= from && tree.resolveInner(pos, 1).name !== 'string') {
      let depth = parser.indent?.(context, body, {unit})
      if (depth != null) {
        if (parser === swift) {
          if (/^\.\w/.test(body) && previous !== '}') depth += unit
          if (/^(?:case .+|default):/.test(body)) depth = Math.max(0, depth - unit)
        }
        const space = body ? indentString(state, depth) : ''
        if (space !== line.slice(0, width)) {
          edits.push({from:pos, to:pos + width, insert:space})
          text = space + body
        }
      }
    }
    // Swift closure arguments after an opening brace aren't column anchors.
    if (parser === swift) text = text.replace(/\{\s+[\w@, :()[\]]+ in\s*$/, '{')
    const input = new StringStream(text, state.tabSize, unit)
    while (!input.eol()) {
      input.start = input.pos
      parser.token(input, context)
      if (input.pos === input.start) input.next()
    }
    if (!body.startsWith('.')) previous = body
    pos += line.length + 1
  }
  return state.changes(edits)
}

function format(view:EditorView) {
  const {empty, from, to} = view.state.selection.main
  const end = empty ? view.state.doc.length : to - 1
  forceParsing(view, end)
  const mode = view.state.facet(language)
  const parser = [swift, kotlin, objectiveC].find(p => p.name === mode?.name)
  const changes = parser ? indentStream(view.state, parser, empty ? 0 : from, end)
    : indentRange(view.state, empty ? 0 : from, end)
  if (!changes.empty) view.dispatch({changes, annotations:isolateHistory.of('full'), userEvent:'input.indent'})
  return true
}

export function createEditor(parent:HTMLElement, hooks:Hooks) {
  const buffers = new Map<string, Buffer>()
  let current:string | undefined
  let parseTimer:number | undefined

  // Stream modes normally stop at the viewport. Finish long folds and the
  // symbol index in short slices, yielding to typing between them.
  function finishParsing(view:EditorView, delay = 0) {
    window.clearTimeout(parseTimer)
    if (!view.state.facet(language) || syntaxTreeAvailable(view.state)) return
    function step() {
      if (!forceParsing(view, view.state.doc.length, 10)) parseTimer = window.setTimeout(step, 16)
    }
    parseTimer = window.setTimeout(step, delay)
  }

  function reportCursor(state:EditorState) {
    const {head} = state.selection.main
    const line = state.doc.lineAt(head)
    hooks.cursor(line.number, head - line.from + 1)
  }
  function togglePoint(view:EditorView, pos = view.state.selection.main.head) {
    const line = view.state.doc.lineAt(pos).number
    const lines = new Set(view.state.field(points))
    const enabled = !lines.delete(line)
    if (enabled) lines.add(line)
    view.dispatch({effects:setPoints.of([...lines])})
    hooks.breakpoint(line, enabled)
    return true
  }
  const run = () => { hooks.run(); return true }
  const save = () => { hooks.save(); return true }
  const common = [
    keymap.of([
      {key:'Ctrl-Enter', run, stopPropagation:true}, {mac:'Cmd-Enter', run, stopPropagation:true},
      {key:'Ctrl-s', run:save, stopPropagation:true}, {mac:'Cmd-s', run:save, stopPropagation:true},
      {key:'Shift-Alt-f', run:format}, {key:'F9', run:togglePoint},
      {key:'Tab', run:acceptCompletion}, indentWithTab
    ]),
    lintGutter(), lineNumbers({domEventHandlers:{click:(view, block) => togglePoint(view, block.from)}}),
    points, basicSetup, search({top:true}), theme, colors, preserveLiterals,
    EditorState.tabSize.of(4), indentUnit.of('    '),
    EditorView.updateListener.of(update => {
      if (update.docChanged) {
        finishParsing(update.view, 120)
        hooks.change(update.state.sliceDoc())
        const before = update.startState.field(points), after = update.state.field(points)
        for (const line of before) if (!after.has(line)) hooks.breakpoint(line, false)
        for (const line of after) if (!before.has(line)) hooks.breakpoint(line, true)
      }
      if (update.selectionSet || update.docChanged) reportCursor(update.state)
    })
  ]
  function makeState(path:string, text:string) {
    const mode = modeFor(path)
    return EditorState.create({doc:text, extensions:[
      common, modes[mode],
      // Let CodeMirror split mixed line endings itself. A fixed separator
      // would leave lone LF characters embedded in the middle of a line.
      text.includes('\r\n') && !/(?<!\r)\n|\r(?!\n)/.test(text) ? EditorState.lineSeparator.of('\r\n') : [],
      EditorView.contentAttributes.of({'aria-label':path || 'Code editor', autocapitalize:'off', autocorrect:'off', spellcheck:'false'}),
      autocompletion({override:[completions(mode, buffers)], maxRenderedOptions:40, interactionDelay:35})
    ]})
  }

  const view = new EditorView({parent, state:makeState('', '')})
  return {
    open(path:string, text:string) {
      if (path === current && view.state.sliceDoc() === text) return
      if (current !== undefined && path !== current) {
        closeCompletion(view)
        buffers.set(current, {state:view.state, scroll:view.scrollSnapshot()})
      }
      current = path
      const cached = buffers.get(path)
      buffers.delete(path)
      // External changes must not resurrect undo entries for a different file revision.
      if (cached && cached.state.sliceDoc() === text) {
        view.setState(cached.state)
        view.dispatch({effects:cached.scroll})
      } else {
        view.setState(makeState(path, text))
        view.scrollDOM.scrollTop = view.scrollDOM.scrollLeft = 0
      }
      finishParsing(view)
      reportCursor(view.state)
    },
    value:() => view.state.sliceDoc(),
    goto(line:number, column=1) {
      const anchor = position(view.state.doc, line, column)
      view.dispatch({selection:{anchor}, effects:EditorView.scrollIntoView(anchor, {y:'center'})})
      view.focus()
    },
    focus:() => view.focus(),
    diagnostics(items:Issue[]) {
      const {state} = view
      const marks = items.flatMap(({line, column, severity, message}) => {
        if (!Number.isInteger(line) || line < 1 || line > state.doc.lines) return []
        const row = state.doc.line(line)
        const from = column && column > 1 ? position(state.doc, line, column)
          : row.from + Math.max(0, row.text.search(/\S/))
        const word = state.wordAt(from)
        const to = word && word.to > from ? word.to : Math.min(from + 1, row.to)
        return [{from, to, severity, message}]
      })
      view.dispatch(setDiagnostics(state, marks))
    },
    breakpoints(lines:number[]) {
      view.dispatch({effects:setPoints.of(lines)})
    },
    command(name:Command) {
      view.focus()
      const commands = {find:openSearchPanel, undo, redo, format, complete:startCompletion, toggleComment}
      commands[name](view)
    },
    dispose() {
      window.clearTimeout(parseTimer)
      buffers.clear()
      view.destroy()
    }
  }
}
