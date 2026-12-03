import assert from 'node:assert/strict'
import { lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const configPath = 'export-kit/kit.config.json'
const readmePath = 'export-kit/kit/README.template.md'
const config = JSON.parse(readFileSync(repositoryEntry(configPath, true), 'utf8'))
const readme = readFileSync(repositoryEntry(readmePath, true), 'utf8')
const pkg = JSON.parse(readFileSync(repositoryEntry('package.json', true), 'utf8'))
const placeholders = ['{{NM_PROGRAM_NAME}}', '{{NM_ENGINE_VERSION}}', '{{NM_EFFECT_LIST}}']
const repositoryUrl = 'https://github.com/noisefactorllc/noisemaker-for-cpu'
const forbiddenRoots = ['export-kit', 'parity', 'scripts', 'test', '.github']
const forbiddenMarkers = ['shaders.noisedeck.app', 'kits.noisedeck.app', 'cdn.noisefactor.io', '/2.5', '/3.0']

function repositoryRelativePath(value) {
  assert.equal(typeof value, 'string', 'repository paths must be strings')
  assert.ok(value.trim(), 'repository paths must not be empty')
  assert.ok(!path.isAbsolute(value) && !path.win32.isAbsolute(value), 'repository paths must be relative')
  assert.ok(!value.includes('\\') && !/^[a-z][a-z\d+.-]*:/i.test(value), 'repository paths must use relative file names')
  let depth = 0
  for (const part of value.split('/')) {
    if (!part || part === '.') continue
    depth += part === '..' ? -1 : 1
    assert.ok(depth >= 0, 'path must not leave the repository even temporarily')
  }
  const relative = path.relative(root, path.resolve(root, value))
  assert.ok(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative), 'path must stay below the repository root')
  return relative.split(path.sep).join('/')
}

function validateEntryKinds(kinds, fileOnly = false) {
  assert.ok(kinds.length > 0, 'a repository entry must have a path')
  assert.ok(kinds.slice(0, -1).every(kind => kind === 'directory'), 'path ancestors must be real directories')
  assert.ok(['file', 'directory'].includes(kinds.at(-1)), 'repository entries must not be symlinks or special files')
  if (fileOnly) assert.equal(kinds.at(-1), 'file', 'metadata must be a regular file')
}

function entryKind(fullPath) {
  const entry = lstatSync(fullPath)
  return entry.isSymbolicLink() ? 'symlink' : entry.isFile() ? 'file' : entry.isDirectory() ? 'directory' : 'other'
}

function repositoryEntry(value, fileOnly = false, kindAt = entryKind) {
  repositoryRelativePath(value)
  // Keep parent segments until their preceding components have been inspected.
  const parts = value.split('/').filter(part => part && part !== '.')
  let current = root
  const kinds = []
  for (const part of parts) {
    current = path.join(current, part)
    kinds.push(kindAt(current))
    // Validate each component before attempting to traverse through it.
    validateEntryKinds(kinds)
  }
  validateEntryKinds(kinds, fileOnly)
  return current
}

function validateKitConfig(value) {
  const expected = {
    configVersion: 1,
    id: 'cpu',
    series: '0.1',
    shaderSource: 'kit',
    engineSource: 'kit',
    pageTemplate: false,
    forbidDirs: ['shaders'],
    requireFiles: ['engine/bin/noisemaker-cpu.js', 'engine/src/index.js'],
    licenses: [{ from: 'LICENSE', to: 'LICENSES/noisemaker-for-cpu-LICENSE.txt' }],
    inject: { type: 'dsl-file', target: 'program.dsl' },
    compat: { mode: 'list', fromJsonList: 'export-kit/compat-effects.json' },
  }
  for (const [field, expectedValue] of Object.entries(expected)) {
    assert.deepEqual(value[field], expectedValue, `export config ${field}`)
  }
  assert.ok(Array.isArray(value.subtrees) && value.subtrees.length > 0, 'the kit must declare its sources')
  const paths = [...value.subtrees.map(subtree => subtree.from), ...value.licenses.map(license => license.from), value.compat.fromJsonList]
  for (const source of paths) repositoryRelativePath(source)
  for (const marker of forbiddenMarkers) {
    assert.ok(!JSON.stringify(value).toLowerCase().includes(marker), `export config contains ${marker}`)
  }
  return paths
}

function validateReadme(value) {
  const tokens = [...new Set(value.match(/\{\{[\s\S]*?\}\}/g) ?? [])].sort()
  assert.deepEqual(tokens, [...placeholders].sort(), 'the README must use only the supported placeholders')
  for (const marker of forbiddenMarkers) {
    assert.ok(!value.toLowerCase().includes(marker), `README contains ${marker}`)
  }
  const urls = value.match(/(?:[a-z][a-z\d+.-]*:)?\/\/[^\s<>"'`()]+/gi) ?? []
  assert.deepEqual([...new Set(urls)], [repositoryUrl], 'the README must link only to its repository')
}

function validatePackage(value) {
  assert.equal(value.name, 'noisemaker-cpu')
  assert.match(value.version, /^0\.1\./, 'the package must stay on its unpublished version line')
  assert.deepEqual(value.bin, { 'noisemaker-cpu': './bin/noisemaker-cpu.js' })
  assert.deepEqual(value.exports, { '.': './src/index.js', './node': './src/node/index.js' })
  assert.ok(Array.isArray(value.files) && value.files.length > 0, 'the package must declare its shipped files')
  for (const source of value.files) {
    const relative = repositoryRelativePath(source).toLowerCase()
    assert.ok(!forbiddenRoots.some(directory => relative === directory || relative.startsWith(`${directory}/`)), `package files include ${source}`)
  }
  const paths = [...value.files, ...Object.values(value.bin), ...Object.values(value.exports)]
  for (const source of paths) repositoryRelativePath(source)
  return paths
}

test('the export config keeps its offline identity and repository source paths', () => {
  repositoryEntry(configPath, true)
  for (const source of validateKitConfig(config)) repositoryEntry(source)
})

test('the kit README uses the supported placeholders and repository link', () => {
  repositoryEntry(readmePath, true)
  validateReadme(readme)
  assert.doesNotThrow(() => validateReadme(`${readme}\n{{NM_PROGRAM_NAME}}`))
})

test('the package keeps its unpublished line and public entry paths', () => {
  repositoryEntry('package.json', true)
  for (const source of validatePackage(pkg)) repositoryEntry(source)
  assert.doesNotThrow(() => validatePackage({ ...pkg, version: '0.1.9' }))
})

const configChanges = [
  ['configVersion', 2], ['id', 'webgl2'], ['series', '2.0'],
  ['shaderSource', 'cdn'], ['engineSource', 'cdn'], ['pageTemplate', true],
  ['forbidDirs', []], ['requireFiles', ['engine/src/index.js']],
  ['licenses', []], ['inject', { type: 'dsl-file', target: 'other.dsl' }],
  ['compat', { mode: 'list', fromJsonList: 'other.json' }], ['subtrees', []],
]
for (const [field, value] of configChanges) {
  test(`the config rejects changed ${field}`, () => {
    assert.throws(() => validateKitConfig({ ...structuredClone(config), [field]: value }), { name: 'AssertionError' })
  })
  test(`the config rejects missing ${field}`, () => {
    const changed = structuredClone(config)
    delete changed[field]
    assert.throws(() => validateKitConfig(changed), { name: 'AssertionError' })
  })
}

for (const marker of forbiddenMarkers) {
  test(`the config and README reject the isolated marker ${marker}`, () => {
    assert.throws(() => validateKitConfig({ ...config, sourceUrl: `https://example.invalid${marker}` }), { name: 'AssertionError' })
    assert.throws(() => validateReadme(`${readme}\n${marker}`), { name: 'AssertionError' })
  })
}

for (const token of placeholders) {
  test(`the README rejects missing ${token}`, () => {
    assert.throws(() => validateReadme(readme.replaceAll(token, '')), { name: 'AssertionError' })
  })
}
for (const added of ['{{NM_UNKNOWN}}', '{{}}', 'https://example.invalid/engine.js', '//example.invalid/engine.js']) {
  test(`the README rejects unsupported content ${added}`, () => {
    assert.throws(() => validateReadme(`${readme}\n${added}`), { name: 'AssertionError' })
  })
}
test('the README rejects a substituted repository link', () => {
  assert.throws(() => validateReadme(readme.replace(repositoryUrl, `${repositoryUrl}-other`)), { name: 'AssertionError' })
})

for (const [field, value] of [
  ['name', 'other'], ['version', '2.0.0'], ['version', ''],
  ['bin', { 'noisemaker-cpu': './src/index.js' }],
  ['exports', { '.': './src/node/index.js' }], ['files', []],
]) {
  test(`the package rejects changed ${field}: ${JSON.stringify(value)}`, () => {
    assert.throws(() => validatePackage({ ...structuredClone(pkg), [field]: value }), { name: 'AssertionError' })
  })
}
for (const directory of forbiddenRoots) {
  for (const entry of [directory, `${directory}/child.js`, `./${directory}/`, `src/../${directory}/`]) {
    test(`the package excludes ${entry}`, () => {
      assert.throws(() => validatePackage({ ...pkg, files: [...pkg.files, entry] }), { name: 'AssertionError' })
    })
  }
}

for (const entry of ['', '.', '..', '../outside', 'src/../../outside', '/outside', 'C:\\outside', 'src\\outside', 'https://example.invalid/source']) {
  test(`repository sources reject a non-contained path ${JSON.stringify(entry)}`, () => {
    assert.throws(() => repositoryRelativePath(entry), { name: 'AssertionError' })
    const changed = structuredClone(config)
    changed.subtrees[0].from = entry
    assert.throws(() => validateKitConfig(changed), { name: 'AssertionError' })
    assert.throws(() => validatePackage({ ...pkg, files: [...pkg.files, entry] }), { name: 'AssertionError' })
  })
}

test('repository paths permit a contained relative path', () => {
  assert.equal(repositoryRelativePath('./src/../LICENSE'), 'LICENSE')
})

test('repository paths cannot leave the root and then return', () => {
  assert.throws(() => repositoryRelativePath(`../${path.basename(root)}/src`), { name: 'AssertionError' })
})

test('a symlink component cannot be hidden by a later parent segment', () => {
  const inspected = []
  const kindAt = fullPath => {
    const relative = path.relative(root, fullPath)
    inspected.push(relative)
    return relative === 'src' ? 'symlink' : 'file'
  }
  assert.throws(() => repositoryEntry('src/../LICENSE', false, kindAt), { name: 'AssertionError' })
  assert.deepEqual(inspected, ['src'])
})

for (const kinds of [['symlink'], ['directory', 'symlink'], ['symlink', 'file'], ['other'], ['file', 'file']]) {
  test(`repository entries reject unsupported components ${kinds.join('/')}`, () => {
    assert.throws(() => validateEntryKinds(kinds), { name: 'AssertionError' })
  })
}
test('metadata inputs must be regular files, while sources can be directories', () => {
  assert.doesNotThrow(() => validateEntryKinds(['directory', 'file'], true))
  assert.doesNotThrow(() => validateEntryKinds(['directory', 'directory']))
  assert.throws(() => validateEntryKinds(['directory'], true), { name: 'AssertionError' })
  assert.throws(() => repositoryEntry('src', true), { name: 'AssertionError' })
})
test('declared repository paths must exist', () => {
  assert.throws(() => repositoryEntry('export-kit/kit.config.json/missing'), error => ['ENOENT', 'ENOTDIR'].includes(error.code))
})
