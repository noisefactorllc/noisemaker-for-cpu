#!/usr/bin/env node

/**
 * Build (or verify with `--check`) the immutable, edition-specific 1.x bundles
 * under `src/effects/legacy-1x/` directly from pinned upstream 1.x git commits.
 *
 * Each bundled 1.x release (`1.5.48`, `1.0.359`, `1.0.353`) records its exact
 * upstream git commit, its `shaders/effects` source-manifest SHA-256, and its
 * own content-addressed definitions, transpiled CPU kernels, and palette tables.
 * Nothing under `src/effects/legacy-1x/` imports from rolling `src/effects/generated/`.
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, posix, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { projectDefinitionRecord } from './inventory.js'
import { transpileGlslStage } from './compile-glsl.js'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const outputDir = resolve(projectRoot, 'src', 'effects', 'legacy-1x')

export const LEGACY_1X_SOURCES = Object.freeze([
  Object.freeze({ version: '1.5.48', revision: '8fe30fe6729f520fbb06951d0df7c2b86c2583c2' }),
  Object.freeze({ version: '1.0.359', revision: 'bd38cd7f91caab0914711022da72b24526640a16' }),
  Object.freeze({ version: '1.0.353', revision: '7c1ec2270057f89981b336aebad505fad351bc63' }),
])

export const LEGACY_1X_LINE_MAP = Object.freeze({
  '1': '1.5.48',
  '1.5': '1.5.48',
  '1.5.48': '1.5.48',
  '1.0': '1.0.359',
  '1.0.359': '1.0.359',
  '1.0.353': '1.0.353',
})

const NAMESPACES = ['classicNoisedeck', 'filter', 'filter3d', 'mixer', 'points', 'render', 'synth', 'synth3d']
const RENDER_ALLOWLIST = new Set([
  'loopBegin', 'loopEnd', 'meshLoader', 'meshRender',
  'pointsEmit', 'pointsRender', 'pointsBillboardRender',
  'render3d', 'renderCubemap3d', 'renderCubemapSurface',
  'renderLandscape3d', 'renderLit3d',
])
const ADAPTERS = new Set([
  'classicNoisedeck/fractal:fractal',
  'filter/historicPalette:historicPalette',
  'filter/palette:palette',
  'filter3d/flow3d:deposit',
  'synth/julia:julia',
  'points/dla:depositGrid',
  'points/lenia:deposit',
  'points/physarum:deposit',
  'render/pointsRender:deposit',
  'render/pointsBillboardRender:deposit',
])

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

function runtimeDefines(record) {
  const defines = Object.fromEntries(
    Object.values(record.params)
      .filter((param) => param.define)
      .map((param) => [param.define, param.type === 'float' ? 'float' : 'int']),
  )
  for (const pass of record.passes ?? []) {
    for (const [name, value] of Object.entries(pass.defines ?? {})) {
      if (!(name in defines)) defines[name] = Number.isInteger(value) ? 'int' : 'float'
    }
  }
  return defines
}

function parseVectorList(body, type, width) {
  const values = []
  const expression = new RegExp(`${type}\\s*\\(([^)]+)\\)`, 'g')
  for (const match of body.matchAll(expression)) {
    const vector = match[1].split(',').map((value) => Number(value.trim()))
    if (vector.length !== width || vector.some((value) => !Number.isFinite(value))) {
      throw new Error(`Unable to parse canonical ${type} value ${match[0]}`)
    }
    values.push(...vector)
  }
  return values
}

function parsePaletteEntries(source) {
  source = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const entries = []
  const entry = /\bPaletteEntry\s*\(\s*(vec4\([^)]*\)\s*,\s*vec4\([^)]*\)\s*,\s*vec4\([^)]*\)\s*,\s*vec4\([^)]*\))\s*\)/g
  for (const match of source.matchAll(entry)) entries.push(parseVectorList(match[1], 'vec4', 4))
  if (entries.length !== 55) throw new Error(`Expected 55 canonical cosine palettes, found ${entries.length}`)
  return entries
}

function parseHistoricPaletteEntries(source) {
  source = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const entries = []
  const entry = /\bHistoricPalette\s*\(\s*(vec3\([^)]*\)\s*,\s*vec3\([^)]*\)\s*,\s*vec3\([^)]*\)\s*,\s*vec3\([^)]*\)\s*,\s*vec3\([^)]*\))\s*\)/g
  for (const match of source.matchAll(entry)) entries.push(parseVectorList(match[1], 'vec3', 3))
  if (entries.length !== 21) throw new Error(`Expected 21 canonical historic palettes, found ${entries.length}`)
  return entries
}

function collectFiles(rootDir) {
  const files = []
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) files.push(full)
    }
  }
  walk(rootDir)
  return files
}

function computeEffectsTreeDigest(treeRoot) {
  const effectsDir = join(treeRoot, 'shaders', 'effects')
  const files = collectFiles(effectsDir)
  const hash = createHash('sha256')
  for (const file of files) {
    const rel = relative(treeRoot, file).split(/[/\\]/).join('/')
    const bytes = readFileSync(file)
    hash.update(rel).update('\0').update(String(bytes.length)).update('\0').update(sha256(bytes)).update('\n')
  }
  return hash.digest('hex')
}

function loadSharedFileMap(treeRoot) {
  const sharedRoot = join(treeRoot, 'shaders', 'shared')
  const fileMap = new Map()
  if (!existsSync(sharedRoot)) return fileMap
  for (const full of collectFiles(sharedRoot)) {
    const rel = relative(sharedRoot, full).split(/[/\\]/).join(posix.sep)
    fileMap.set(`shared/${rel}`, readFileSync(full, 'utf8'))
  }
  return fileMap
}

function extractRevision(referenceRepo, revision, destDir) {
  mkdirSync(destDir, { recursive: true })
  const tarPath = join(destDir, '.archive.tar')
  const paths = ['shaders/effects', 'shaders/src', 'share/palettes.json']
  execFileSync('git', ['-C', referenceRepo, 'archive', '--format=tar', '-o', tarPath, revision, '--', ...paths], {
    stdio: 'pipe',
  })
  execFileSync('tar', ['-xf', tarPath, '-C', destDir], { stdio: 'pipe' })
  rmSync(tarPath, { force: true })
  writeFileSync(join(destDir, 'package.json'), '{"type":"module"}\n', 'utf8')
}

async function buildLegacy1x(referenceRepo, checkOnly = false) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'nm-cpu-legacy-1x-'))
  try {
    const recordStore = new Map()
    const kernelStore = new Map()
    const paletteStore = new Map()
    const historicPaletteStore = new Map()
    const editions = {}

    for (const { version, revision } of LEGACY_1X_SOURCES) {
      const resolvedCommit = execFileSync('git', ['-C', referenceRepo, 'rev-parse', `${revision}^{commit}`], {
        encoding: 'utf8',
      }).trim()
      if (resolvedCommit !== revision) {
        throw new Error(`Revision mismatch for ${version}: expected ${revision}, got ${resolvedCommit}`)
      }
      const treeDir = join(tempRoot, `rev-${version}`)
      extractRevision(referenceRepo, revision, treeDir)

      const sourceManifestDigest = computeEffectsTreeDigest(treeDir)
      const sharedFileMap = loadSharedFileMap(treeDir)
      const { stdEnums } = await import(pathToFileURL(join(treeDir, 'shaders', 'src', 'lang', 'std_enums.js')).href)
      const effectsRoot = join(treeDir, 'shaders', 'effects')

      const editionEffects = {}
      const editionKernels = {}
      let editionPaletteHash = null
      let editionHistoricPaletteHash = null

      for (const namespace of NAMESPACES) {
        const nsDir = join(effectsRoot, namespace)
        if (!existsSync(nsDir)) continue
        for (const directoryName of readdirSync(nsDir).sort()) {
          if (namespace === 'render' && !RENDER_ALLOWLIST.has(directoryName)) continue
          const id = `${namespace}/${directoryName}`
          const defPath = join(effectsRoot, id, 'definition.js')
          if (!existsSync(defPath)) continue
          let definition = (await import(pathToFileURL(defPath).href)).default
          if (typeof definition === 'function') definition = new definition()
          const record = projectDefinitionRecord(id, namespace, directoryName, definition, stdEnums)
          const recordJson = JSON.stringify(record)
          const recordHash = sha256(recordJson)
          if (!recordStore.has(recordHash)) recordStore.set(recordHash, record)
          editionEffects[id] = recordHash

          const glslDir = join(effectsRoot, id, 'glsl')
          if (!existsSync(glslDir)) throw new Error(`${version} ${id}: missing glsl directory`)
          const files = readdirSync(glslDir).filter((file) => ['.glsl', '.frag'].includes(extname(file))).sort()
          const stageDefines = runtimeDefines(record)
          const declaredIncludes = Array.isArray(record.includes) ? record.includes : []

          for (const file of files) {
            const program = file.slice(0, -extname(file).length)
            const key = `${id}:${program}`
            const rawSource = readFileSync(join(glslDir, file), 'utf8')
            if (id === 'filter/palette') {
              const table = parsePaletteEntries(rawSource)
              const h = sha256(JSON.stringify(table))
              if (!paletteStore.has(h)) paletteStore.set(h, table)
              editionPaletteHash = h
            }
            if (id === 'filter/historicPalette') {
              const table = parseHistoricPaletteEntries(rawSource)
              const h = sha256(JSON.stringify(table))
              if (!historicPaletteStore.has(h)) historicPaletteStore.set(h, table)
              editionHistoricPaletteHash = h
            }
            if (ADAPTERS.has(key)) continue

            const kernelHash = sha256(JSON.stringify({ id, program, stageDefines, rawSource }))
            if (!kernelStore.has(kernelHash)) {
              const index = kernelStore.size
              const result = transpileGlslStage({
                effectId: id,
                stagePath: `${id}/glsl/${file}`,
                source: rawSource,
                declaredIncludes,
                fileMap: sharedFileMap,
                runtimeDefines: stageDefines,
                factoryIndex: index,
              })
              kernelStore.set(kernelHash, {
                index,
                source: result.factorySource.replaceAll(`canonicalFactory${index}`, `legacyFactory${index}`),
              })
            }
            editionKernels[key] = kernelHash
          }
        }
      }

      if (!editionPaletteHash || !editionHistoricPaletteHash) {
        throw new Error(`Missing palette tables in legacy release ${version}`)
      }

      editions[version] = {
        version,
        revision,
        sourceManifestDigest,
        effectCount: Object.keys(editionEffects).length,
        kernelCount: Object.keys(editionKernels).length,
        paletteDataHash: editionPaletteHash,
        historicPaletteDataHash: editionHistoricPaletteHash,
        effects: editionEffects,
        kernels: editionKernels,
      }
    }

    const catalogEntries = [...recordStore.entries()].sort(([a], [b]) => a.localeCompare(b))
    const paletteEntries = [...paletteStore.entries()].sort(([a], [b]) => a.localeCompare(b))
    const historicEntries = [...historicPaletteStore.entries()].sort(([a], [b]) => a.localeCompare(b))
    const kernelEntries = [...kernelStore.entries()].sort(([, a], [, b]) => a.index - b.index)

    const catalogSource =
      '// Generated by scripts/upstream/build-legacy-1x.js. Do not edit.\n' +
      `export const legacyEffectRecordsByHash = Object.freeze(${JSON.stringify(Object.fromEntries(catalogEntries), null, 2)})\n` +
      `export const legacyPaletteTablesByHash = Object.freeze(${JSON.stringify(Object.fromEntries(paletteEntries))})\n` +
      `export const legacyHistoricPaletteTablesByHash = Object.freeze(${JSON.stringify(Object.fromEntries(historicEntries))})\n`

    const kernelsSource =
      '// Generated by scripts/upstream/build-legacy-1x.js. Do not edit.\n' +
      kernelEntries.map(([, entry]) => entry.source).join('\n') + '\n' +
      'export const legacyKernelFactoriesByHash = Object.freeze({\n' +
      kernelEntries.map(([hash, entry]) => `  ${JSON.stringify(hash)}: legacyFactory${entry.index},`).join('\n') +
      '\n})\n'

    const editionsSource =
      '// Generated by scripts/upstream/build-legacy-1x.js. Do not edit.\n' +
      `export const LEGACY_1X_LINE_RESOLUTIONS = Object.freeze(${JSON.stringify(LEGACY_1X_LINE_MAP, null, 2)})\n` +
      `export const LEGACY_1X_EDITIONS = Object.freeze(${JSON.stringify(editions, null, 2)})\n`

    const outputs = [
      [join(outputDir, 'catalog.js'), catalogSource],
      [join(outputDir, 'kernels.js'), kernelsSource],
      [join(outputDir, 'editions.js'), editionsSource],
    ]

    if (checkOnly) {
      for (const [path, expected] of outputs) {
        if (!existsSync(path)) throw new Error(`Missing legacy 1.x artifact: ${path}`)
        const actual = readFileSync(path, 'utf8')
        if (actual !== expected) throw new Error(`Legacy 1.x artifact drift detected in ${path}`)
      }
      console.log(`Verified ${Object.keys(editions).length} immutable legacy 1.x editions (${recordStore.size} unique definitions, ${kernelStore.size} unique kernels)`)
    } else {
      mkdirSync(outputDir, { recursive: true })
      for (const [path, content] of outputs) writeFileSync(path, content, 'utf8')
      console.log(`Generated ${Object.keys(editions).length} immutable legacy 1.x editions (${recordStore.size} unique definitions, ${kernelStore.size} unique kernels)`)
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

const referenceRepo = resolve(process.env.NM_REFERENCE_ROOT ?? resolve(projectRoot, '..', 'noisemaker-2.x'))
const checkOnly = process.argv.includes('--check')
await buildLegacy1x(referenceRepo, checkOnly)
