import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { validPath } from '../../host/project.mjs'

const daymark = new URL('../../templates/daymark/ios/', import.meta.url)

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

function scheme(name, target) {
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

function projectFile(app, stem, paths, swift, includePrivacy) {
  const objects = {}
  function object(isa, key, properties) {
    const id = createHash('sha256').update(isa + ':' + key).digest('hex').slice(0, 24).toUpperCase()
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
  const swift = paths.some(path => path.endsWith('.swift'))
  if (paths.some(path => !(swift ? /\.swift$/ : /\.(m|h)$/).test(path)))
    throw new Error('Use either SwiftUI (.swift) or Objective-C (.m and .h) source files.')
  if (swift && !paths.some(path => /(?:^|\/)ContentView\.swift$/.test(path)))
    throw new Error('Add ContentView.swift with a SwiftUI ContentView.')
  if (!swift && !paths.some(path => path.endsWith('.m'))) throw new Error('Add a .m file with a main function.')
  for (const path of paths) add('ios/Sources/' + path, ios[path])
  if (swift) {
    const names = new Set(paths.map(path => path.split('/').at(-1).toLowerCase()))
    if (names.size !== paths.length) throw new Error('Swift source filenames must be unique across folders.')
    let entry = stem + 'App'
    while (names.has(entry.toLowerCase() + '.swift')) entry += 'Entry'
    add(`ios/Sources/${entry}.swift`, `import SwiftUI

@main
struct ${entry}: App {
    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}
`)
    paths.push(entry + '.swift')
  }
  const reviewed = await matchesDaymark(app, ios)
  const { project, target } = projectFile(app, stem, paths, swift, reviewed)
  add(`ios/${stem}.xcodeproj/project.pbxproj`, project)
  add(`ios/${stem}.xcodeproj/xcshareddata/xcschemes/${stem}.xcscheme`, scheme(stem, target))
  const info = { author: 'xcode', version: 1 }
  const images = [{ filename: 'AppIcon.png', idiom: 'universal', platform: 'ios', size: '1024x1024' }]
  add('ios/Assets.xcassets/Contents.json', JSON.stringify({ info }, null, 2) + '\n')
  add('ios/Assets.xcassets/AppIcon.appiconset/Contents.json', JSON.stringify({ images, info }, null, 2) + '\n')
  const icon = new URL('AppIcon.png', reviewed ? daymark : import.meta.url)
  add('ios/Assets.xcassets/AppIcon.appiconset/AppIcon.png', await readFile(icon))
  if (reviewed) add('ios/PrivacyInfo.xcprivacy', await readFile(new URL('PrivacyInfo.xcprivacy', daymark)))
  add('ios/ExportOptions.plist', `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>export</string>
  <key>signingStyle</key><string>automatic</string>
</dict>
</plist>
`)
}
