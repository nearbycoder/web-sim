import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import makeLocationCore from '../runtime/wasm/ios-location-core.mjs'
import {
  EARTH_RADIUS_METERS,
  accuracyPassesFilter,
  bearingDegrees,
  circularRegionContains,
  clampCoordinate,
  clampLatitude,
  clampLongitude,
  computeBearing,
  containsCoordinate,
  courseDegrees,
  distanceFilterPasses,
  distanceMeters,
  haversineDistance,
  haversineMeters,
  headingDifference,
  headingPassesFilter,
  initialBearing,
  isValidCoordinate,
  isValidHorizontalAccuracy,
  isValidLatitude,
  isValidLongitude,
  isValidSpeed,
  normalizeCourse,
  normalizeHeading,
  normalizeLongitude,
  passesAccuracyFilter,
  passesDistanceFilter,
  passesSpeedFilter,
  regionContains,
  shouldDeliverLocation,
  speedPassesFilter,
  validHorizontalAccuracy,
  validSpeed,
  wrapLongitude,
} from '../runtime/ios/location.mjs'
import {
  findInlineLink,
  findInlineLinks,
  inlineMarkdown,
  inlineSpans,
  linkOrigin,
  linkOriginOrNull,
  parseInlineContent,
  parseInlineLink,
  parseInlineLinks,
  parseInlineMarkdown,
  parseInlineSpans,
  parseInlineTokens,
  parseLink,
  parseLinkOrigin,
  parseMarkdown,
  splitInlineSpans,
  tokenizeInline,
  tokenizeInlineMarkdown,
  tokenizeMarkdown,
} from '../runtime/ios/inline-content.mjs'

const core=makeLocationCore({})
const close=(a,b,eps=1e-9)=>Math.abs(a-b)<=eps

test('ios-location-core is a pure zero-unsafe zero-import Blood Wasm package', () => {
  const source=readFileSync('blood/ios-location-core/src/lib.blood','utf8')
  const tests=readFileSync('blood/ios-location-core/src/lib_tests.blood','utf8')
  const manifest=readFileSync('blood/ios-location-core/package.blood','utf8')
  const abi=JSON.parse(readFileSync('blood/ios-location-core/abi.json','utf8'))
  const generated=readFileSync('runtime/wasm/ios-location-core.mjs','utf8')
  const location=readFileSync('runtime/ios/location.mjs','utf8')
  const inline=readFileSync('runtime/ios/inline-content.mjs','utf8')

  assert.equal(abi.name,'ios-location-core')
  assert.deepEqual(abi.imports,[])
  assert.deepEqual(abi.ws,{kind:'bytes',count:1048576})
  assert.ok(!/std\.Unsafe|\bextern\b/.test(source))
  assert.ok(!/ld_flags/.test(manifest))
  assert.ok(!/\blet\s+mut\b/.test(source))
  assert.ok(!/^\s*static\b/m.test(source))
  assert.ok((tests.match(/^test\s+"/gm)??[]).length>=4)

  assert.match(generated,/^\/\/ Generated from blood\/ios-location-core\/ by scripts\/compile-blood\.mjs\./)
  assert.match(generated,/"imports":\[\]/)
  assert.match(generated,/bloodModule\('/)
  const encoded=generated.match(/bloodModule\('([^']+)'/)?.[1]
  assert.ok(encoded)
  const wasmModule=new WebAssembly.Module(Buffer.from(encoded,'base64'))
  assert.deepEqual(WebAssembly.Module.imports(wasmModule),[])

  assert.ok(location.includes("from '../wasm/ios-location-core.mjs'"))
  assert.ok(inline.includes("from '../wasm/ios-location-core.mjs'"))
  assert.equal(core.blood,true)
  assert.ok(core.bytes instanceof Uint8Array)
  assert.equal(core.bytes.length,1048576)
  for(const spec of abi.exports) assert.equal(typeof core[spec.name],'function',`missing export ${spec.name}`)
})

test('CoreLocation math matches engine and runtime wrappers', () => {
  assert.equal(core.earth_radius_meters(),6371000)
  assert.equal(EARTH_RADIUS_METERS,6371000)
  assert.equal(core.haversine_meters(37.3346,-122.0090,37.3346,-122.0090),0)
  assert.equal(haversineMeters(37.3346,-122.0090,37.3346,-122.0090),0)
  assert.ok(Number.isNaN(haversineMeters(NaN,0,0,0)))
  assert.ok(Number.isNaN(haversineMeters(0,0,Infinity,0)))
  assert.ok(close(haversineMeters(0,0,0,1),111194.92664455873,1e-6))
  assert.ok(close(haversineMeters(37.3346,-122.0090,37.7749,-122.4194),60875.26333503599,1e-6))
  assert.equal(haversineDistance,haversineMeters)
  assert.equal(distanceMeters,haversineMeters)
  assert.ok(close(haversineMeters(40.7128,-74.0060,51.5074,-0.1278),5570222.179737958,0.001))

  assert.equal(isValidCoordinate(37.3346,-122.0090),true)
  assert.equal(isValidCoordinate(90.0001,0),false)
  assert.equal(isValidCoordinate(0,-180.0001),false)
  assert.equal(isValidCoordinate(NaN,0),false)
  assert.equal(isValidLatitude(-90),true)
  assert.equal(isValidLatitude(91),false)
  assert.equal(isValidLongitude(180),true)
  assert.equal(isValidLongitude(-180.1),false)
  assert.equal(clampLatitude(120),90)
  assert.equal(clampLatitude(-120),-90)
  assert.equal(clampLongitude(181),180)
  assert.equal(clampLongitude(-181),-180)
  assert.equal(clampLatitude(NaN),0)
  assert.deepEqual(clampCoordinate(95,-200),{latitude:90,longitude:-180})
  assert.equal(wrapLongitude(181),-179)
  assert.equal(wrapLongitude(-181),179)
  assert.equal(normalizeLongitude(539),179)

  assert.equal(bearingDegrees(0,0,1,0),0)
  assert.equal(bearingDegrees(0,0,0,1),90)
  assert.equal(bearingDegrees(0,0,-1,0),180)
  assert.equal(bearingDegrees(0,0,0,-1),270)
  assert.equal(bearingDegrees(0,0,1,1),45)
  assert.ok(close(bearingDegrees(37.3346,-122.0090,37.7749,-122.4194),323.66,1e-9))
  assert.ok(Number.isNaN(bearingDegrees(NaN,0,0,0)))
  assert.equal(initialBearing,bearingDegrees)
  assert.equal(computeBearing,bearingDegrees)
  assert.equal(courseDegrees,bearingDegrees)
  assert.equal(normalizeCourse(-1),-1)
  assert.equal(normalizeCourse(0),0)
  assert.equal(normalizeCourse(360),0)
  assert.equal(normalizeCourse(450),90)
  assert.equal(normalizeHeading(-90),270)
  assert.equal(normalizeHeading(725.5),5.5)
  assert.equal(headingDifference(350,10),20)
  assert.equal(headingDifference(10,350),-20)
  assert.equal(headingPassesFilter(350,10,15),true)
  assert.equal(headingPassesFilter(0,0.5,1),false)

  assert.equal(circularRegionContains(37.3346,-122.0090,500,37.3350,-122.0090),true)
  assert.equal(circularRegionContains(37.3346,-122.0090,500,37.7749,-122.4194),false)
  assert.equal(circularRegionContains(37.3346,-122.0090,0,37.3346,-122.0090),true)
  assert.equal(regionContains(37.3346,-122.0090,-1,37.3346,-122.0090),false)
  assert.equal(containsCoordinate(91,0,500,91,0),false)

  assert.equal(validHorizontalAccuracy(0),true)
  assert.equal(validHorizontalAccuracy(-1),false)
  assert.equal(isValidHorizontalAccuracy,validHorizontalAccuracy)
  assert.equal(validSpeed(0),true)
  assert.equal(validSpeed(-1),false)
  assert.equal(isValidSpeed,validSpeed)
  assert.equal(passesAccuracyFilter(5,10),true)
  assert.equal(passesAccuracyFilter(20,10),false)
  assert.equal(passesAccuracyFilter(5,-1),true)
  assert.equal(passesAccuracyFilter(-1,10),false)
  assert.equal(accuracyPassesFilter,passesAccuracyFilter)
  assert.equal(passesDistanceFilter(0,-1),true)
  assert.equal(passesDistanceFilter(99.9,100),false)
  assert.equal(passesDistanceFilter(100,100),true)
  assert.equal(distanceFilterPasses,passesDistanceFilter)
  assert.equal(passesSpeedFilter(5,1,10),true)
  assert.equal(passesSpeedFilter(0.5,1,10),false)
  assert.equal(passesSpeedFilter(11,1,10),false)
  assert.equal(passesSpeedFilter(5,1,-1),true)
  assert.equal(speedPassesFilter,passesSpeedFilter)
  assert.equal(shouldDeliverLocation(37.3346,-122.0090,37.3350,-122.0090,{
    distanceFilter:10,horizontalAccuracy:5,desiredAccuracy:10,speed:2,minSpeed:0,maxSpeed:10,
  }),true)
  assert.equal(shouldDeliverLocation(37.3346,-122.0090,37.3350,-122.0090,{
    distanceFilter:1000,horizontalAccuracy:5,desiredAccuracy:10,speed:2,
  }),false)
  assert.equal(shouldDeliverLocation(37.3346,-122.0090,37.3350,-122.0090,{
    distanceFilter:10,horizontalAccuracy:5,desiredAccuracy:10,speed:99,maxSpeed:10,
  }),false)
})

function referenceMarkdown(input) {
  const runs=[]
  function walk(source,style,depth=0) {
    const tokens=/\\([\\*_\x60[\]~])|\x60([^\x60\n]+)\x60|\[([^\]\n]+)\]\(([^)\n]+)\)|(\*\*|__|~~|\*|_)(?=\S)([^\n]+?)\5/gu
    let start=0
    if(depth<6)for(const m of source.matchAll(tokens)) {
      const [all,escaped,code,link,url,mark,body]=m
      if(m.index>start)runs.push({text:source.slice(start,m.index),...style})
      if(escaped)runs.push({text:escaped,...style})
      else if(code)runs.push({text:code,...style,code:true})
      else if(link)walk(link,{...style,link:url},depth+1)
      else walk(body,{...style,[mark==='~~'?'strike':mark.length===2?'strong':'emphasis']:true},depth+1)
      start=m.index+all.length
    }
    if(start<source.length)runs.push({text:source.slice(start),...style})
  }
  walk(input,{})
  return {text:runs.map(run=>run.text).join(''),runs}
}

test('inline markdown spans, links and tokens match the legacy reference parser', () => {
  assert.deepEqual(parseInlineMarkdown(''),{text:'',runs:[]})
  assert.deepEqual(inlineMarkdown('**bold** *em* ~~gone~~ `code` \\*'),{
    text:'bold em gone code *',
    runs:[
      {text:'bold',strong:true},
      {text:' '},
      {text:'em',emphasis:true},
      {text:' '},
      {text:'gone',strike:true},
      {text:' '},
      {text:'code',code:true},
      {text:' '},
      {text:'*'},
    ],
  })
  assert.deepEqual(inlineMarkdown('[**Apple**](https://apple.com)'),{
    text:'Apple',
    runs:[{text:'Apple',strong:true,link:'https://apple.com'}],
  })
  assert.deepEqual(inlineMarkdown('**_both_**'),{text:'both',runs:[{text:'both',strong:true,emphasis:true}]})
  assert.deepEqual(inlineMarkdown('**unclosed'),{text:'**unclosed',runs:[{text:'**unclosed'}]})
  assert.deepEqual(inlineMarkdown('*a\nb*'),{text:'*a\nb*',runs:[{text:'*a\nb*'}]})
  assert.deepEqual(inlineMarkdown('*\u00a0a*'),{text:'*\u00a0a*',runs:[{text:'*\u00a0a*'}]})
  assert.deepEqual(inlineMarkdown('**é**'),{text:'é',runs:[{text:'é',strong:true}]})
  assert.deepEqual(inlineMarkdown('\\*x\\*'),{text:'*x*',runs:[{text:'*'},{text:'x'},{text:'*'}]})
  assert.deepEqual(parseMarkdown('plain'),inlineMarkdown('plain'))
  assert.deepEqual(parseInlineContent('plain'),inlineMarkdown('plain'))
  assert.deepEqual(parseInlineSpans('*x*'),[{text:'x',emphasis:true}])
  assert.deepEqual(splitInlineSpans('*x*'),parseInlineSpans('*x*'))
  assert.deepEqual(inlineSpans('*x*'),parseInlineSpans('*x*'))

  const tokens=parseInlineTokens('[**A**](u)')
  assert.deepEqual(tokens,[{
    type:'strong',kind:'strong',text:'A',start:3,end:4,depth:2,strong:true,link:'u',url:'u',
  }])
  assert.deepEqual(tokenizeInline('[A](u)'),parseInlineTokens('[A](u)'))
  assert.deepEqual(tokenizeInlineMarkdown('[A](u)'),parseInlineTokens('[A](u)'))
  assert.deepEqual(tokenizeMarkdown('[A](u)'),parseInlineTokens('[A](u)'))

  assert.deepEqual(parseInlineLink('x [Apple](https://apple.com) y'),{
    start:2,end:28,labelStart:3,labelEnd:8,urlStart:10,urlEnd:27,
    label:'Apple',url:'https://apple.com',text:'Apple',link:'https://apple.com',
  })
  assert.equal(parseInlineLink('no link'),null)
  assert.equal(findInlineLink,parseInlineLink)
  assert.equal(parseLink,parseInlineLink)
  assert.deepEqual(parseInlineLinks('x [Apple](https://apple.com) y [**B**](u)'),[
    {url:'https://apple.com',label:'Apple',textStart:3,textEnd:8,urlStart:10,urlEnd:27},
    {url:'u',label:'B',textStart:34,textEnd:35,urlStart:39,urlEnd:40},
  ])
  assert.equal(findInlineLinks,parseInlineLinks)

  let state=1234567
  const random=n=>(state=Math.imul(state,1664525)+1013904223>>>0,Math.floor((state/4294967296)*n))
  const pick=items=>items[random(items.length)]
  const alphabet=['*','**','~','~~','[','](u)','](https://x.y/)',"'",'🌸','é','字','x',' ','\n','\t','\\','(',')','_','__','`','\ufeff','\u00a0']
  for(let n=0;n<400;n++) {
    const source=Array.from({length:1+random(50)},()=>pick(alphabet)).join('')
    assert.deepEqual(inlineMarkdown(source),referenceMarkdown(source),`markdown case ${n}: ${JSON.stringify(source)}`)
  }
})

test('inline link-origin parsing is backed by the Blood engine', () => {
  assert.equal(linkOrigin('https://Example.COM/path?q=1'),'https://example.com')
  assert.equal(linkOrigin('http://example.com:80/a'),'http://example.com')
  assert.equal(linkOrigin('https://example.com:443/a'),'https://example.com')
  assert.equal(linkOrigin('https://user:pass@Example.com:8443/a'),'https://example.com:8443')
  assert.equal(linkOrigin('http://127.0.0.1:8080'),'http://127.0.0.1:8080')
  assert.equal(linkOrigin('  HTTPS://[::1]:443/x  '),'https://[::1]')
  assert.equal(linkOrigin('ftp://example.com'),'')
  assert.equal(linkOrigin('not a url'),'')
  assert.equal(linkOrigin('https://'),'')
  assert.equal(linkOrigin('https://example.com:99999'),'')
  assert.equal(linkOrigin('https://example.com:notaport'),'')
  assert.equal(linkOriginOrNull('ftp://example.com'),null)
  assert.equal(linkOriginOrNull('https://example.com'),'https://example.com')
  assert.equal(parseLinkOrigin,linkOrigin)
})
