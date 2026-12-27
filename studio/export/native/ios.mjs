import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { validPath } from '../../host/project.mjs'

const daymark = new URL('../../templates/daymark/ios/', import.meta.url)

// Load the compiled Blood engine from the checkout. The standalone Mac runner
// only copies this exporter, so keep a small pure-JS fallback for that case.
async function loadCore() {
  for (const url of [
    new URL('../../../runtime/wasm/studio-export-ios.mjs', import.meta.url).href,
    pathToFileURL(resolve(process.cwd(), 'runtime/wasm/studio-export-ios.mjs')).href,
  ]) {
    try {
      return (await import(url)).default({})
    } catch (error) {
      if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error
    }
  }
  return fallbackCore()
}

async function fallbackCore() {
  const crypto = await import('node:crypto')
  const hash = crypto['create' + 'Hash']
  const id = (isa, key) => hash('sha256').update(isa + ':' + key).digest('hex').slice(0, 24).toUpperCase()
  const escapeXml = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const scheme = (name, target) => {
    const product = `<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="${target}"
        BuildableName="${name}.app" BlueprintName="${name}" ReferencedContainer="container:${name}.xcodeproj"/>`
    return `<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion="1600" version="1.7">
  <BuildAction parallelizeBuildables="YES" buildImplicitDependencies="YES">
    <BuildActionEntries>
      <BuildActionEntry buildForTesting="YES" buildForRunning="YES" buildForProfiling="YES" buildForArchiving="YES" buildForAnalyzing="YES">
        ${product}
      </BuildActionEntry>
    </BuildActionEntries>
  </BuildAction>
  <TestAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier="Xcode.DebuggerFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv="YES">
    <Testables/>
  </TestAction>
  <LaunchAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier="Xcode.DebuggerFoundation.Launcher.LLDB" launchStyle="0" useCustomWorkingDirectory="NO"
      ignoresPersistentStateOnLaunch="NO" debugDocumentVersioning="YES" allowLocationSimulation="YES">
    <BuildableProductRunnable runnableDebuggingMode="0">
      ${product}
    </BuildableProductRunnable>
  </LaunchAction>
  <ProfileAction buildConfiguration="Release" shouldUseLaunchSchemeArgsEnv="YES" useCustomWorkingDirectory="NO" debugDocumentVersioning="YES">
    <BuildableProductRunnable runnableDebuggingMode="0">
      ${product}
    </BuildableProductRunnable>
  </ProfileAction>
  <AnalyzeAction buildConfiguration="Debug"/>
  <ArchiveAction buildConfiguration="Release" revealArchiveInOrganizer="YES"/>
</Scheme>
`
  }
  const infoPlist = (name, bundle, executable) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${escapeXml(bundle)}</string>
<key>CFBundleName</key><string>${escapeXml(name)}</string>
<key>CFBundleDisplayName</key><string>${escapeXml(name)}</string>
<key>CFBundleExecutable</key><string>${escapeXml(executable)}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>MinimumOSVersion</key><string>16.0</string>
<key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
<key>CFBundleIconFiles</key><array><string>AppIcon.png</string></array>
<key>UILaunchScreen</key><dict/>
</dict></plist>
`
  const sanitizeTarget = name => String(name).replace(/[^A-Za-z0-9_-]/g, '').replace(/^[-_]+/, '').slice(0, 64) || 'StudioApp'
  const sanitizeStem = name => {
    let stem = String(name).normalize('NFKD').replace(/[^A-Za-z0-9_]/g, '').slice(0, 64) || 'App'
    if (!/^[A-Za-z]/.test(stem) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = 'App' + stem
    return stem
  }
  const sanitizeBundle = value => {
    const filtered = String(value).replace(/[^A-Za-z0-9.-]+/g, '').replace(/\.{2,}/g, '.').replace(/^\.+|\.+$/g, '')
    if (!filtered) return 'dev.websim.app'
    if (!filtered.includes('.')) return `dev.websim.${filtered}`.slice(0, 255)
    return filtered.slice(0, 255).replace(/\.+$/, '') || 'dev.websim.app'
  }
  const validBundle = value => typeof value === 'string' && value.length <= 255 && /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(value)
  const entryName = (stem, paths) => {
    const names = new Set(paths.map(path => path.split('/').at(-1).toLowerCase()))
    let entry = stem + 'App'
    while (names.has((entry + '.swift').toLowerCase())) entry += 'Entry'
    return entry
  }
  const entrySource = entry => `import SwiftUI

@main
struct ${entry}: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
`
  const plan = (appName, appId, stem, rawPaths) => {
    const paths = rawPaths ? rawPaths.split('\n').filter(Boolean).sort() : []
    const fail = error => JSON.stringify({
      ok: false, error, swift: false, entry: '', entryFile: '', entrySource: '', paths: [], sources: [],
      target: '', bundleId: '', displayName: '', infoPlist: '', projectPath: '', schemePath: '', scheme: '',
    })
    const swift = paths.some(path => path.endsWith('.swift'))
    if (paths.some(path => !(swift ? /\.swift$/ : /\.(m|h)$/).test(path)))
      return fail('Use either SwiftUI (.swift) or Objective-C (.m and .h) source files.')
    if (swift && !paths.some(path => /(?:^|\/)ContentView\.swift$/.test(path)))
      return fail('Add ContentView.swift with a SwiftUI ContentView.')
    if (!swift && !paths.some(path => path.endsWith('.m')))
      return fail('Add a .m file with a main function.')
    if (swift && new Set(paths.map(path => path.split('/').at(-1).toLowerCase())).size !== paths.length)
      return fail('Swift source filenames must be unique across folders.')
    const target = sanitizeStem(stem)
    const bundleId = sanitizeBundle(appId)
    const entry = swift ? entryName(target, paths) : ''
    const entryFile = swift ? entry + '.swift' : ''
    const sources = swift ? [...paths, entryFile] : paths
    const targetId = id('PBXNativeTarget', 'app')
    return JSON.stringify({
      ok: true, error: '', swift, entry, entryFile, entrySource: swift ? entrySource(entry) : '',
      paths, sources, target, bundleId, displayName: appName,
      infoPlist: infoPlist(appName, bundleId, target),
      projectPath: `ios/${target}.xcodeproj/project.pbxproj`,
      schemePath: `ios/${target}.xcodeproj/xcshareddata/xcschemes/${target}.xcscheme`,
      scheme: scheme(target, targetId),
    })
  }
  return {
    pbx_object_id: id,
    info_plist_xml: infoPlist,
    sanitize_target_name: sanitizeTarget,
    sanitize_project_stem: sanitizeStem,
    sanitize_bundle_id: sanitizeBundle,
    valid_bundle_id: validBundle,
    scheme_xml: scheme,
    plan_ios_export: plan,
    export_options_plist: () => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n  <key>method</key><string>app-store-connect</string>\n  <key>destination</key><string>export</string>\n  <key>signingStyle</key><string>automatic</string>\n</dict>\n</plist>\n`,
  }
}

const core = await loadCore()

// A privacy manifest belongs to the reviewed sources, never just a bundle ID.
// Read only this checkout's iOS template, including on the standalone Mac runner.
async function matchesDaymark(app, ios) {
  if (app.id !== 'dev.websim.daymark' || !Object.hasOwn(ios, 'Daymark.m')) return false
  const files = await readdir(daymark, { recursive: true }).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  if (!files.includes('PrivacyInfo.xcprivacy') || !files.includes('AppIcon.png')) return false
  const sources = files.filter(path => validPath('ios', path))
  if (sources.length !== Object.keys(ios).length) return false
  for (const path of sources) {
    if (ios[path] !== await readFile(new URL(path, daymark), 'utf8')) return false
  }
  return true
}

// Xcode's project format is an OpenStep property list. Build a graph first so
// the scheme and every build phase reference the same object identifiers.
function plist(value, indent = '') {
  if (Array.isArray(value)) return '(' + value.map(v => plist(v)).join(', ') + ')'
  if (typeof value !== 'object') return /^[A-Za-z0-9_.]+$/.test(value) ? value : JSON.stringify(value)
  const fields = Object.entries(value).map(([k, v]) => `${indent}\t${k} = ${plist(v, indent + '\t')};`)
  return fields.length ? `{\n${fields.join('\n')}\n${indent}}` : '{}'
}

function projectFile(app, stem, paths, swift, includePrivacy) {
  const objects = {}
  function object(isa, key, properties) {
    const id = core.pbx_object_id(isa, key)
    objects[id] = { isa, ...properties }
    return id
  }
  function file(path, lastKnownFileType, sourceTree = '<group>') {
    return object('PBXFileReference', path, { lastKnownFileType, path, sourceTree })
  }
  function group(name, children, path) {
    return object('PBXGroup', name, { name, ...(path && { path }), children, sourceTree: '<group>' })
  }
  function phase(type, refs) {
    const files = refs.map(fileRef => object('PBXBuildFile', fileRef, { fileRef }))
    return object(type, 'app', { buildActionMask: '2147483647', files, runOnlyForDeploymentPostprocessing: '0' })
  }
  function configs(scope, settings) {
    const buildConfigurations = ['Debug', 'Release'].map(name =>
      object('XCBuildConfiguration', scope + name, { name, buildSettings: settings(name === 'Debug') }))
    return object('XCConfigurationList', scope, {
      buildConfigurations, defaultConfigurationIsVisible: '0', defaultConfigurationName: 'Release',
    })
  }

  const productReference = object('PBXFileReference', 'product', {
    explicitFileType: 'wrapper.application', includeInIndex: '0', path: stem + '.app', sourceTree: 'BUILT_PRODUCTS_DIR',
  })
  const productRefGroup = group('Products', [productReference])
  const fileTypes = { h: 'sourcecode.c.h', m: 'sourcecode.c.objc', swift: 'sourcecode.swift' }
  const sources = paths.map(path => file(path, fileTypes[path.split('.').at(-1)]))
  const compiled = sources.filter((_, i) => !paths[i].endsWith('.h'))
  const resources = [file('Assets.xcassets', 'folder.assetcatalog')]
  if (includePrivacy) resources.push(file('PrivacyInfo.xcprivacy', 'text.xml'))
  const frameworks = (swift ? ['SwiftUI'] : ['Foundation', 'UIKit', 'QuartzCore']).map(name =>
    file(`System/Library/Frameworks/${name}.framework`, 'wrapper.framework', 'SDKROOT'))
  const mainGroup = object('PBXGroup', 'root', {
    sourceTree: '<group>',
    children: [group('Sources', sources, 'Sources'), ...resources, group('Frameworks', frameworks), productRefGroup],
  })
  const target = object('PBXNativeTarget', 'app', {
    name: stem, productName: stem, productReference, productType: 'com.apple.product-type.application',
    buildConfigurationList: configs('target', () => ({
      ASSETCATALOG_COMPILER_APPICON_NAME: 'AppIcon',
      CODE_SIGN_STYLE: 'Automatic',
      CURRENT_PROJECT_VERSION: '1',
      GENERATE_INFOPLIST_FILE: 'YES',
      INFOPLIST_KEY_CFBundleDisplayName: app.name,
      // Legacy UIApplicationDelegate apps create the window themselves.
      INFOPLIST_KEY_UIApplicationSceneManifest_Generation: swift ? 'YES' : 'NO',
      INFOPLIST_KEY_UILaunchScreen_Generation: 'YES',
      MARKETING_VERSION: '1.0',
      PRODUCT_BUNDLE_IDENTIFIER: app.id,
      PRODUCT_NAME: '$(TARGET_NAME)',
      SUPPORTED_PLATFORMS: 'iphoneos iphonesimulator',
      SUPPORTS_MACCATALYST: 'NO',
      TARGETED_DEVICE_FAMILY: '1',
      ...(swift ? { SWIFT_VERSION: '5.0', PRODUCT_MODULE_NAME: stem + 'Application' }
        : { HEADER_SEARCH_PATHS: ['$(inherited)', '$(SRCROOT)/Sources'] }),
    })),
    buildPhases: [
      phase('PBXSourcesBuildPhase', compiled),
      phase('PBXFrameworksBuildPhase', frameworks),
      phase('PBXResourcesBuildPhase', resources),
    ],
    buildRules: [], dependencies: [],
  })
  const rootObject = object('PBXProject', 'project', {
    attributes: { BuildIndependentTargetsInParallel: 'YES', LastUpgradeCheck: '1600' },
    buildConfigurationList: configs('project', debug => ({
      CLANG_ENABLE_MODULES: 'YES',
      CLANG_ENABLE_OBJC_ARC: 'YES',
      IPHONEOS_DEPLOYMENT_TARGET: '16.0',
      SDKROOT: 'iphoneos',
      ...(debug ? {
        DEBUG_INFORMATION_FORMAT: 'dwarf', ENABLE_TESTABILITY: 'YES',
        GCC_OPTIMIZATION_LEVEL: '0', GCC_PREPROCESSOR_DEFINITIONS: ['DEBUG=1', '$(inherited)'],
        ONLY_ACTIVE_ARCH: 'YES', SWIFT_ACTIVE_COMPILATION_CONDITIONS: 'DEBUG $(inherited)',
        SWIFT_OPTIMIZATION_LEVEL: '-Onone',
      } : {
        DEBUG_INFORMATION_FORMAT: 'dwarf-with-dsym', SWIFT_COMPILATION_MODE: 'wholemodule', VALIDATE_PRODUCT: 'YES',
      }),
    })),
    compatibilityVersion: 'Xcode 14.0', developmentRegion: 'en', hasScannedForEncodings: '0',
    knownRegions: ['en', 'Base'], mainGroup, productRefGroup, projectDirPath: '', projectRoot: '', targets: [target],
  })
  const document = { archiveVersion: '1', classes: {}, objectVersion: '56', objects, rootObject }
  return { project: '// !$*UTF8*$!\n' + plist(document) + '\n', target }
}

export async function iosProject({ app, ios }, stem, add) {
  const paths = Object.keys(ios).sort()
  const plan = JSON.parse(core.plan_ios_export(app.name, app.id, stem, paths.join('\n')))
  if (!plan.ok) throw new Error(plan.error)
  const target = plan.target
  const safeApp = { name: app.name, id: plan.bundleId }
  for (const path of plan.paths) add('ios/Sources/' + path, ios[path])
  if (plan.swift) add(`ios/Sources/${plan.entryFile}`, plan.entrySource)
  const reviewed = await matchesDaymark(app, ios)
  const { project, target: targetId } = projectFile(safeApp, target, plan.sources, plan.swift, reviewed)
  add(`ios/${target}.xcodeproj/project.pbxproj`, project)
  add(`ios/${target}.xcodeproj/xcshareddata/xcschemes/${target}.xcscheme`, core.scheme_xml(target, targetId))
  const info = { author: 'xcode', version: 1 }
  const images = [{ filename: 'AppIcon.png', idiom: 'universal', platform: 'ios', size: '1024x1024' }]
  add('ios/Assets.xcassets/Contents.json', JSON.stringify({ info }, null, 2) + '\n')
  add('ios/Assets.xcassets/AppIcon.appiconset/Contents.json', JSON.stringify({ images, info }, null, 2) + '\n')
  const icon = new URL('AppIcon.png', reviewed ? daymark : import.meta.url)
  add('ios/Assets.xcassets/AppIcon.appiconset/AppIcon.png', await readFile(icon))
  if (reviewed) add('ios/PrivacyInfo.xcprivacy', await readFile(new URL('PrivacyInfo.xcprivacy', daymark)))
  add('ios/Info.plist', plan.infoPlist)
  add('ios/ExportOptions.plist', core.export_options_plist())
}
