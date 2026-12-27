import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { parse } from '@plist/parse'
import { strFromU8, unzipSync } from 'fflate'
import { generatedFiles } from '../device/apple/project.mjs'
import { exportProjects } from '../export/projects.mjs'
import { getTemplate, studio } from '../host/project.mjs'
import { importArchive } from '../import/projects.mjs'

const { app, ios } = await getTemplate('daymark')
const icon = 'ios/Assets.xcassets/AppIcon.appiconset/AppIcon.png'
const privacy = 'ios/PrivacyInfo.xcprivacy'
const template = 'templates/daymark/ios/'
const genericIcon = await readFile(join(studio, 'export/native/AppIcon.png'))
const brandedIcon = await readFile(join(studio, template, 'AppIcon.png'))

async function exported(project) {
  const zip = await exportProjects(project)
  const files = unzipSync(zip, { filter: entry => entry.name.startsWith('ios/') })
  const restored = importArchive(zip)
  assert.deepEqual(restored.ios, project.ios)
  const input = { app: restored.app, ios: restored.ios, stem: 'Daymark', scheme: 'Daymark' }
  const regenerated = await generatedFiles(input)
  assert.equal(regenerated.size, Object.keys(files).length)
  for (const [path, data] of regenerated) assert.ok(data.equals(files[path]), path)
  const document = strFromU8(files['ios/Daymark.xcodeproj/project.pbxproj'])
  const { rootObject, objects } = parse(document)
  const target = objects[objects[rootObject].targets[0]]
  const phase = target.buildPhases.map(key => objects[key]).find(obj => obj.isa === 'PBXResourcesBuildPhase')
  const resources = phase.files.map(key => objects[objects[key].fileRef].path)
  return { files, resources, document }
}

test('Daymark exports the calendar icon and copies its privacy manifest into the iOS app', async () => {
  assert.equal(app.id, 'dev.websim.daymark')
  assert.ok(!Object.hasOwn(ios, 'AppIcon.png') && !Object.hasOwn(ios, 'PrivacyInfo.xcprivacy'))
  const { files, resources } = await exported({ app, ios })
  assert.ok(brandedIcon.equals(files[icon]) && !genericIcon.equals(files[icon]))
  assert.deepEqual([brandedIcon.readUInt32BE(16), brandedIcon.readUInt32BE(20), brandedIcon[25]], [1024, 1024, 2])
  assert.deepEqual(resources, ['Assets.xcassets', 'PrivacyInfo.xcprivacy'])
  assert.ok((await readFile(join(studio, template, 'PrivacyInfo.xcprivacy'))).equals(files[privacy]))
  assert.deepEqual(parse(strFromU8(files[privacy])), {
    NSPrivacyTracking: false,
    NSPrivacyTrackingDomains: [],
    NSPrivacyCollectedDataTypes: [],
    NSPrivacyAccessedAPITypes: [{
      NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
      NSPrivacyAccessedAPITypeReasons: ['CA92.1'],
    }],
  })
})

test('changing the bundle ID, source contents or source list removes both Daymark assets', async () => {
  for (const project of [
    { app: { ...app, id: 'org.example.daymark' }, ios },
    { app, ios: { ...ios, 'Daymark.m': ios['Daymark.m'] + '\n' } },
    { app, ios: { ...ios, 'Extra.h': '' } },
    { app, ios: { 'Renamed.m': ios['Daymark.m'] } },
    { app, ios: (await getTemplate('modern')).ios },
  ]) {
    const { files, resources, document } = await exported(project)
    assert.ok(genericIcon.equals(files[icon]))
    assert.ok(!Object.hasOwn(files, privacy))
    assert.doesNotMatch(document, /xcprivacy/)
    assert.deepEqual(resources, ['Assets.xcassets'])
  }
})

test('the Mac runner regenerates from iOS files alone and omits unverified assets', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-ios-export-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  async function copy(path) {
    const dest = join(dir, path)
    await mkdir(dirname(dest), { recursive: true })
    await copyFile(join(studio, path), dest)
  }
  const runner = 'device/apple/project.mjs'
  for (const path of [runner, 'export/native/ios.mjs', 'export/native/AppIcon.png', 'host/project.mjs']) await copy(path)
  const mac = await import(pathToFileURL(join(dir, runner)))
  const input = { app, ios, stem: 'Daymark', scheme: 'Daymark' }
  const minimal = await mac.generatedFiles(input)
  assert.ok(minimal.get(icon).equals(genericIcon) && !minimal.has(privacy))
  for (const file of [...Object.keys(ios), 'AppIcon.png', 'PrivacyInfo.xcprivacy']) await copy(template + file)
  assert.deepEqual(await mac.generatedFiles(input), await generatedFiles(input))
})
