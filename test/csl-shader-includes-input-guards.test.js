// Guard tests for src/csl/shader-includes.js: every input here comes from a
// package descriptor (definition.json plus its file map), so a malformed package
// must surface as a diagnostic or a loud TypeError. Three silent-loss paths are
// covered:
//   1. a stage descriptor with a missing, non-string, or duplicated `stagePath`
//      writes into `expandedByStagePath` under a colliding key, so one stage
//      silently replaces another (or the map is keyed by `undefined`);
//   2. an include body supplied as a *string* skips the UTF-8 decode step, so an
//      ill-formed string (lone surrogate) is spliced into the expanded stage and
//      reaches the digest, whose TextEncoder substitutes U+FFFD;
//   3. a deep include chain recurses once per level and dies with a RangeError
//      that a caller cannot distinguish from an engine bug.
// Each guard has to hold at every site that consumes descriptor text, not only
// the first one: the digest re-frames stage and dependency text, package
// validation walks declared includes independently of stage expansion, and
// `stageEntries` itself can be a non-array.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'

import {
    computeStageIncludeDigest,
    resolvePackageIncludes,
    resolveStageIncludes,
} from '../src/csl/shader-includes.js'

const LONE_HIGH = '\uD800'

// Independent implementation of the documented nm-include-v1 framing.
function referenceDigest(stagePath, stageBytes, deps) {
    const u64 = (n) => {
        const out = Buffer.alloc(8)
        out.writeBigUInt64BE(BigInt(n))
        return out
    }
    const hash = createHash('sha256')
    hash.update(Buffer.from('nm-include-v1\0'))
    for (const part of [Buffer.from(stagePath), Buffer.from(stageBytes)]) {
        hash.update(u64(part.length))
        hash.update(part)
    }
    for (const [depPath, depBytes] of deps) {
        for (const part of [Buffer.from(depPath), Buffer.from(depBytes)]) {
            hash.update(u64(part.length))
            hash.update(part)
        }
    }
    return hash.digest('hex')
}

const oneInclude = { stagePath: 'glsl/a.glsl', source: '#include "shared/dep.glsl"\n', language: 'glsl' }

// --- 1. stage keys in resolvePackageIncludes --------------------------------

test('resolvePackageIncludes diagnoses stage entries without a usable stagePath', () => {
    for (const stagePath of [undefined, null, 7, '', {}]) {
        const res = resolvePackageIncludes({
            stageEntries: [{ stagePath, source: 'float a;\n', language: 'glsl' }],
            declaredIncludes: [],
            fileMap: new Map(),
        })
        // A single bad key must not be stored: it used to land under `undefined`
        // (or under a number/object key) and read back as a valid expansion.
        assert.deepEqual(res.expandedByStagePath.size, 0, String(stagePath))
        assert.deepEqual(res.reachableByStagePath.size, 0, String(stagePath))
        assert.deepEqual(res.diagnostics.map((d) => d.code), ['invalid-value'], String(stagePath))
        assert.equal(res.diagnostics[0].path, 'stageEntries.0')
    }
})

test('resolvePackageIncludes diagnoses two stage entries sharing one stagePath', () => {
    // The second entry used to overwrite the first with no diagnostic at all.
    const res = resolvePackageIncludes({
        stageEntries: [
            { stagePath: 'glsl/a.glsl', source: 'float first;\n', language: 'glsl' },
            { stagePath: 'glsl/a.glsl', source: 'float second;\n', language: 'glsl' },
        ],
        declaredIncludes: [],
        fileMap: new Map(),
    })
    assert.deepEqual(res.diagnostics.map((d) => d.code), ['duplicate-stage'])
    assert.equal(res.diagnostics[0].path, 'stageEntries.1')
    assert.match(res.diagnostics[0].message, /glsl\/a\.glsl/)
    // The first expansion stays authoritative and is still reported once.
    assert.deepEqual([...res.expandedByStagePath], [['glsl/a.glsl', 'float first;\n']])
})

test('resolvePackageIncludes diagnoses a non-array stageEntries instead of dropping every stage', () => {
    // Indexing an object/Set/number length-wise yields no entries, so every
    // stage vanished with zero diagnostics: a package that reads as valid but
    // expands to nothing.
    for (const stageEntries of [new Set([{ stagePath: 'glsl/a.glsl', source: 'float a;\n', language: 'glsl' }]), {}, 5, null, undefined]) {
        const res = resolvePackageIncludes({
            stageEntries,
            declaredIncludes: ['shared/dep.glsl'],
            fileMap: new Map([['shared/dep.glsl', 'float dep;\n']]),
        })
        assert.deepEqual(res.expandedByStagePath.size, 0)
        assert.deepEqual(res.diagnostics[0].code, 'invalid-value')
        assert.equal(res.diagnostics[0].path, 'stageEntries')
        // Nothing expanded, so the declared include is still reported unused.
        assert.ok(res.diagnostics.some((d) => d.code === 'unused-include'))
    }
})

test('resolvePackageIncludes keys each distinct stage by its own stagePath', () => {
    const res = resolvePackageIncludes({
        stageEntries: [
            { stagePath: 'glsl/a.glsl', source: 'float a;\n', language: 'glsl' },
            { stagePath: 'wgsl/b.wgsl', source: 'let b: f32;\n', language: 'wgsl' },
        ],
        declaredIncludes: [],
        fileMap: new Map(),
    })
    assert.deepEqual(res.diagnostics, [])
    assert.deepEqual([...res.expandedByStagePath], [['glsl/a.glsl', 'float a;\n'], ['wgsl/b.wgsl', 'let b: f32;\n']])
})

// --- 2. ill-formed include bodies ------------------------------------------

// A lone high surrogate: decodable neither as UTF-8 nor as UTF-16 text.
const ILL_FORMED = `float x = 1.0; // ${LONE_HIGH}\n`

test('computeStageIncludeDigest rejects ill-formed dependency text and non-text bodies', () => {
    // The stage body was checked but the dependency frames were not, so a dep
    // body holding a lone surrogate hashed identically to its U+FFFD twin.
    const digest = (reachableIncludes, fileMap) => computeStageIncludeDigest({
        stagePath: 'glsl/a.glsl',
        sourceBytes: 'void main() {}\n',
        reachableIncludes,
        fileMap,
    })
    assert.throws(() => digest(['shared/dep.glsl'], new Map([['shared/dep.glsl', ILL_FORMED]])), /well-formed/)
    assert.throws(() => digest([`shared/\uD800.glsl`], new Map()), /well-formed/)
    // A non-text body must not coerce through `String(value)` either.
    assert.throws(() => digest(['shared/dep.glsl'], new Map([['shared/dep.glsl', 7]])), TypeError)
    assert.doesNotThrow(() => digest(['shared/dep.glsl'], new Map([['shared/dep.glsl', new Uint8Array([0x61])]])))
    // Documented behaviour kept: an absent body frames as zero bytes.
    assert.equal(digest(['shared/dep.glsl'], new Map()), digest(['shared/dep.glsl'], new Map([['shared/dep.glsl', new Uint8Array(0)]])))
})

test('computeStageIncludeDigest rejects a missing stagePath', () => {
    // `encodeUtf8` stringified the key, so a missing stagePath hashed exactly
    // like the literal path "undefined".
    assert.throws(
        () => computeStageIncludeDigest({ sourceBytes: 'void main() {}\n' }),
        /stagePath must be a string/,
    )
    assert.throws(
        () => computeStageIncludeDigest({ stagePath: undefined, sourceBytes: 'void main() {}\n' }),
        /stagePath must be a string/,
    )
})

test('resolvePackageIncludes diagnoses an unreached ill-formed declared include', () => {
    // Step 1 only ran the decoder, which returns a string body untouched, so a
    // declared include no stage reached reported nothing at all.
    const res = resolvePackageIncludes({
        stageEntries: [{ stagePath: 'glsl/a.glsl', source: 'float a;\n', language: 'glsl' }],
        declaredIncludes: ['shared/dep.glsl'],
        fileMap: new Map([['shared/dep.glsl', ILL_FORMED]]),
    })
    assert.deepEqual(res.diagnostics.map((d) => d.code), ['invalid-encoding', 'unused-include'])
    assert.equal(res.diagnostics[0].path, 'shared/dep.glsl')
})

test('resolveStageIncludes diagnoses an ill-formed string include body', () => {
    // A string body skips the UTF-8 decoder, so nothing used to reject it; the
    // lone surrogate was spliced into `expanded` verbatim.
    const body = `float x = 1.0; // ${LONE_HIGH}\n`
    const res = resolveStageIncludes({
        ...oneInclude,
        declaredIncludes: ['shared/dep.glsl'],
        fileMap: new Map([['shared/dep.glsl', body]]),
    })
    assert.deepEqual(res.diagnostics.map((d) => d.code), ['invalid-encoding'])
    assert.equal(res.diagnostics[0].path, 'shared/dep.glsl')
    assert.equal(res.expanded, '')
    assert.deepEqual(res.reachable, [])
})

test('resolveStageIncludes still expands a well-formed string include body', () => {
    const res = resolveStageIncludes({
        ...oneInclude,
        declaredIncludes: ['shared/dep.glsl'],
        fileMap: new Map([['shared/dep.glsl', 'float dep;\n']]),
    })
    assert.deepEqual(res.diagnostics, [])
    assert.equal(res.expanded, 'float dep;\n')
    assert.deepEqual(res.reachable, ['shared/dep.glsl'])
})

test('digest rejects the lone-surrogate stage text an unchecked include would splice in', () => {
    // Documents why the guard above matters: the encoder folds U+FFFD, so this
    // text would otherwise hash like its replacement-character twin.
    const body = `float x = 1.0; // ${LONE_HIGH}\n`
    assert.throws(
        () => computeStageIncludeDigest({
            stagePath: 'glsl/a.glsl',
            sourceBytes: body,
            reachableIncludes: [],
            fileMap: new Map(),
        }),
        /well-formed/,
    )
})

// --- 3. include-chain depth ------------------------------------------------

// Builds a linear chain d0 -> d1 -> ... -> d(depth-1) of shared includes.
function chain(depth) {
    const fileMap = new Map()
    for (let i = 0; i < depth; i++) {
        const next = i + 1 < depth ? `#include "shared/d${i + 1}.glsl"\n` : ''
        fileMap.set(`shared/d${i}.glsl`, `float v${i};\n${next}`)
    }
    return { fileMap, declaredIncludes: [...fileMap.keys()] }
}

test('resolveStageIncludes expands an include chain up to the documented depth limit', () => {
    const { fileMap, declaredIncludes } = chain(1000)
    const res = resolveStageIncludes({
        stagePath: 'glsl/a.glsl',
        source: '#include "shared/d0.glsl"\n',
        language: 'glsl',
        declaredIncludes,
        fileMap,
    })
    assert.deepEqual(res.diagnostics, [])
    assert.equal(res.reachable.length, 1000)
    assert.equal(res.expanded, Array.from({ length: 1000 }, (_, i) => `float v${i};\n`).join(''))
})

test('resolveStageIncludes diagnoses an include chain past the depth limit instead of overflowing', () => {
    // A chain one link past the limit used to recurse until RangeError:
    // "Maximum call stack size exceeded", which reads like an engine bug.
    const depth = 1001
    const { fileMap, declaredIncludes } = chain(depth)
    const res = resolveStageIncludes({
        stagePath: 'glsl/a.glsl',
        source: '#include "shared/d0.glsl"\n',
        language: 'glsl',
        declaredIncludes,
        fileMap,
    })
    assert.deepEqual(res.diagnostics.map((d) => d.code), ['include-depth-limit'])
    assert.match(res.diagnostics[0].message, /1001|1000/)
    // The deepest include is not expanded, so nothing past the cut is emitted.
    assert.ok(!res.expanded.includes('float v1000;'))
    assert.equal(res.reachable.length, 1000)
})

// --- 4. digest framing (regression) --------------------------------------

test('digest matches an independent nm-include-v1 implementation', () => {
    const deps = [['shared/a.glsl', 'float a;\n'], ['shared/b.glsl', 'float b;\n']]
    const fileMap = new Map(deps.map(([path, text]) => [path, new TextEncoder().encode(text)]))
    assert.equal(
        computeStageIncludeDigest({
            stagePath: 'glsl/main.glsl',
            sourceBytes: 'void main() {}\n',
            reachableIncludes: ['shared/b.glsl', 'shared/a.glsl', 'shared/a.glsl'],
            fileMap,
        }),
        referenceDigest('glsl/main.glsl', 'void main() {}\n', deps),
    )
})
