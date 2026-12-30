import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { CpuRenderer, createDefaultRegistry, kernelFactories, kernels } from '../src/index.js'
import {
  REDUCE_ASSIGN_MARKER,
  copyAliasedVectorDeclarations,
  findUnparenthesizedTernaryReduces,
  hasTopLevelTernary,
  matchingClose,
  parenthesizedTernaryAssign,
} from '../scripts/upstream/vector-assign.js'

// The two source-to-source rewrites under test are transpiler-free and come from
// ./vector-assign.js, so they always run. Only the cases that need actual
// glsl-transpiler output load compile-glsl.js, which imports that dev-only
// package; they are skipped, not failed, where it is not installed.
const compiler = await import('../scripts/upstream/compile-glsl.js').catch(() => null)
const transpile = compiler?.transpile
const needsTranspiler = transpile ? false : 'the dev-only glsl-transpiler package is not installed'

const kernelsSource = () => readFile(new URL('../src/effects/generated/canonical-kernels.js', import.meta.url), 'utf8')

function compileHelper(glslSource, functionName) {
  const js = transpile(glslSource)
  const fn = new Function(`${js}\nreturn ${functionName};`)()
  return { js, fn }
}

test('transpile parenthesizes ternary vector assignments so every branch writes target', { skip: needsTranspiler }, () => {
  const simple = compileHelper(`
    vec3 pick(bool c, vec3 a, vec3 b) {
      vec3 outV = vec3(9.0);
      outV = c ? a : b;
      return outV;
    }
  `, 'pick')
  assert.deepEqual(findUnparenthesizedTernaryReduces(simple.js), [])
  assert.deepEqual([...simple.fn(true, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]))], [1, 2, 3])
  assert.deepEqual([...simple.fn(false, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]))], [4, 5, 6])

  const chained = compileHelper(`
    vec3 pick3(bool c1, bool c2, vec3 a, vec3 b, vec3 d) {
      vec3 outV = vec3(9.0);
      outV = c1 ? a : c2 ? b : d;
      return outV;
    }
  `, 'pick3')
  assert.deepEqual(findUnparenthesizedTernaryReduces(chained.js), [])
  assert.deepEqual([...chained.fn(true, false, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]), new Float32Array([7, 8, 9]))], [1, 2, 3])
  assert.deepEqual([...chained.fn(false, true, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]), new Float32Array([7, 8, 9]))], [4, 5, 6])
  assert.deepEqual([...chained.fn(false, false, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]), new Float32Array([7, 8, 9]))], [7, 8, 9])

  const compound = compileHelper(`
    vec3 addPick(bool c, vec3 a, vec3 b) {
      vec3 outV = vec3(1.0, 2.0, 3.0);
      outV += c ? a : b;
      return outV;
    }
  `, 'addPick')
  assert.deepEqual(findUnparenthesizedTernaryReduces(compound.js), [])
  assert.deepEqual([...compound.fn(true, new Float32Array([10, 20, 30]), new Float32Array([1, 1, 1]))], [11, 22, 33])
  assert.deepEqual([...compound.fn(false, new Float32Array([10, 20, 30]), new Float32Array([1, 1, 1]))], [2, 3, 4])

  const indexed = compileHelper(`
    vec4 pickSlot(bool c, vec4 a, vec4 b) {
      vec4 slots[2];
      slots[1] = vec4(9.0);
      slots[1] = c ? a : b;
      return slots[1];
    }
  `, 'pickSlot')
  assert.deepEqual(findUnparenthesizedTernaryReduces(indexed.js), [])
  assert.deepEqual([...indexed.fn(true, new Float32Array([1, 2, 3, 4]), new Float32Array([5, 6, 7, 8]))], [1, 2, 3, 4])
  assert.deepEqual([...indexed.fn(false, new Float32Array([1, 2, 3, 4]), new Float32Array([5, 6, 7, 8]))], [5, 6, 7, 8])

  const grouped = compileHelper(`
    vec3 pickGrouped(bool c, vec3 a, vec3 b) {
      vec3 outV = vec3(9.0);
      outV = (c ? a : b);
      return outV;
    }
  `, 'pickGrouped')
  assert.deepEqual(findUnparenthesizedTernaryReduces(grouped.js), [])
  assert.doesNotMatch(grouped.js, /\(\(c \? a : b\)\)\.reduce/)
  assert.deepEqual([...grouped.fn(true, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]))], [1, 2, 3])
  assert.deepEqual([...grouped.fn(false, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]))], [4, 5, 6])

  const nestedInCtor = compileHelper(`
    vec4 packPick(bool c, vec3 a, vec3 b) {
      vec4 outV = vec4(9.0);
      outV = vec4(c ? a : b, 1.0);
      return outV;
    }
  `, 'packPick')
  assert.deepEqual(findUnparenthesizedTernaryReduces(nestedInCtor.js), [])
  assert.deepEqual([...nestedInCtor.fn(true, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]))], [1, 2, 3, 1])
  assert.deepEqual([...nestedInCtor.fn(false, new Float32Array([1, 2, 3]), new Float32Array([4, 5, 6]))], [4, 5, 6, 1])
})

// `outV = c ? a : b;` lowers to `c ? a : b.reduce((res,el,i)=>(res[i] = el, res), outV)`;
// member access binds to `b` alone, so only the false branch writes outV. The
// rewrite must parenthesize the whole right-hand side.
test('parenthesizedTernaryAssign wraps a whole-vector ternary assignment', () => {
  const lowered = 'c ? a : b.reduce((res,el,i)=>(res[i] = el, res), outV)'
  assert.equal(parenthesizedTernaryAssign(lowered).rewritten,
    '(c ? a : b).reduce((res,el,i)=>(res[i] = el, res), outV)')

  // Evaluate the emitted statement both ways: only the rewritten form writes
  // outV on the true branch, so the assignment must land for every condition.
  const run = (statement, c, a, b) => {
    const outV = new Float32Array([9, 9, 9])
    new Function('c', 'a', 'b', 'outV', statement)(c, a, b, outV)
    return [...outV]
  }
  const left = new Float32Array([1, 2, 3])
  const right = new Float32Array([4, 5, 6])
  assert.deepEqual(run(lowered, true, left, right), [9, 9, 9])
  assert.deepEqual(run(parenthesizedTernaryAssign(lowered).rewritten, true, left, right), [1, 2, 3])
  assert.deepEqual(run(parenthesizedTernaryAssign(lowered).rewritten, false, left, right), [4, 5, 6])

  // A chained ternary: the inner `c2 ? b : d` binds `.reduce` to `d` only.
  const chained = 'c1 ? a : c2 ? b : d.reduce((res,el,i)=>(res[i] = el, res), outV)'
  assert.equal(parenthesizedTernaryAssign(chained).rewritten,
    '(c1 ? a : c2 ? b : d).reduce((res,el,i)=>(res[i] = el, res), outV)')
  const runChained = (statement, c1, c2, a, b, d) => {
    const outV = new Float32Array([9, 9, 9])
    new Function('c1', 'c2', 'a', 'b', 'd', 'outV', statement)(c1, c2, a, b, d, outV)
    return [...outV]
  }
  const deep = new Float32Array([7, 8, 9])
  const fixedChained = parenthesizedTernaryAssign(chained).rewritten
  assert.deepEqual(runChained(fixedChained, false, true, left, right, deep), [4, 5, 6])
  assert.deepEqual(runChained(fixedChained, false, false, left, right, deep), [7, 8, 9])
  assert.deepEqual(runChained(fixedChained, true, false, left, right, deep), [1, 2, 3])
  assert.deepEqual(runChained(chained, true, false, left, right, deep), [9, 9, 9])

  // A ternary inside a constructor argument is already grouped by the parens.
  const inCtor = '(c ? a : b).reduce((res,el,i)=>(res[i] = el, res), outV)'
  assert.equal(parenthesizedTernaryAssign(inCtor), null)

  // Nothing to rewrite: a plain right-hand side, and a `.reduce` that is not the
  // trailing call of the assignment.
  assert.equal(parenthesizedTernaryAssign('a.add(b).reduce((res,el,i)=>(res[i] = el, res), outV)'), null)
  assert.equal(parenthesizedTernaryAssign('a.reduce((res,el,i)=>(res[i] = el, res), outV).add(b)'), null)

  // The detector must agree: rewritten text is no longer reported.
  const fixed = parenthesizedTernaryAssign(lowered).rewritten + ';'
  assert.deepEqual(findUnparenthesizedTernaryReduces(fixed), [])
  assert.equal(findUnparenthesizedTernaryReduces(lowered + ';').length, 1)
})

test('parenthesizedTernaryAssign keeps every branch writing when the target is read on the right', () => {
  // Compound form: `outV += c ? a : outV;` must read the original outV in both
  // branches instead of the partially written accumulator.
  const compound = 'c ? a : outV.reduce((res,el,i)=>(res[i] += el, res), outV)'
  const rewrite = parenthesizedTernaryAssign(compound, true)
  assert.equal(rewrite.rewritten,
    '(c ? a : outV).reduce((res,el,i)=>(res[i] += el, res), outV)')
  // The transpiler marks a ternary node; a text-only scan must reach the same
  // conclusion for this input, or the two paths disagree on real kernels.
  assert.equal(parenthesizedTernaryAssign(compound).rewritten, rewrite.rewritten)
})

test('parenthesizedTernaryAssign groups nested ternaries in any arm or condition', () => {
  const R = '.reduce((res,el,i)=>(res[i] = el, res), outV)'
  // A ternary chained in the false arm binds `.reduce` to the last identifier.
  assert.equal(parenthesizedTernaryAssign(`c1 ? b : c2 ? a : d${R}`).rewritten,
    `(c1 ? b : c2 ? a : d)${R}`)
  // A nested ternary grouped in the true arm must not paired-paren-match away.
  assert.equal(parenthesizedTernaryAssign(`c1 ? (c2 ? a : b) : d${R}`).rewritten,
    `(c1 ? (c2 ? a : b) : d)${R}`)
  // A ternary in the condition is a top-level `?` too.
  assert.equal(parenthesizedTernaryAssign(`(k ? c1 : c2) ? a : b${R}`).rewritten,
    `((k ? c1 : c2) ? a : b)${R}`)
  // Detector agreement: each ungrouped form is flagged, and the rewrite clears it.
  for (const expression of [`c1 ? b : c2 ? a : d${R}`, `c1 ? (c2 ? a : b) : d${R}`]) {
    assert.equal(findUnparenthesizedTernaryReduces(`${expression};`).length, 1, expression)
    assert.deepEqual(findUnparenthesizedTernaryReduces(`${parenthesizedTernaryAssign(expression).rewritten};`), [], expression)
  }
})

// `-=` and `*=` appear in the shipped kernels (49 and 3 sites), so the rewrite
// must handle every compound operator the lowering emits, not just `+=`.
test('parenthesizedTernaryAssign handles every compound operator and reports the suffix offset', () => {
  const suffix = (op) => `.reduce((res,el,i)=>(res[i] ${op} el, res), outV)`
  const run = (statement, c, a, b, initial) => {
    const outV = new Float32Array(initial)
    new Function('c', 'a', 'b', 'outV', statement)(c, a, b, outV)
    return [...outV]
  }
  const left = new Float32Array([1, 2, 3])
  const right = new Float32Array([4, 5, 6])
  const initial = [10, 20, 30]

  for (const op of ['=', '+=', '-=', '*=']) {
    const lowered = `c ? a : b${suffix(op)}`
    const { reduceIndex, rewritten } = parenthesizedTernaryAssign(lowered)
    // `reduceIndex` is an offset into the *input* text, and it splits that text
    // exactly at the `.reduce` suffix. The rewrite adds a `(` before it and a `)`
    // after the prefix, so in the returned text the suffix begins two characters later.
    assert.equal(reduceIndex, lowered.indexOf('.reduce('), op)
    assert.ok(lowered.startsWith('.reduce(', reduceIndex), op)
    assert.equal(rewritten.slice(reduceIndex + 2), lowered.slice(reduceIndex), op)
    assert.equal(rewritten.slice(0, reduceIndex + 2), `(${lowered.slice(0, reduceIndex)})`, op)
    assert.deepEqual(findUnparenthesizedTernaryReduces(`${rewritten};`), [], op)
  }

  // The true branch must write for each operator: `outV -= a` etc., not the
  // untouched accumulator the unparenthesized form leaves behind.
  const minus = parenthesizedTernaryAssign(`c ? a : b${suffix('-=')}`).rewritten
  assert.deepEqual(run(`c ? a : b${suffix('-=')}`, true, left, right, initial), initial)
  assert.deepEqual(run(minus, true, left, right, initial), [9, 18, 27])
  assert.deepEqual(run(minus, false, left, right, initial), [6, 15, 24])

  const times = parenthesizedTernaryAssign(`c ? a : b${suffix('*=')}`).rewritten
  // The unparenthesized form only skips the true branch; the false branch still
  // binds `.reduce` to `b` and writes.
  assert.deepEqual(run(`c ? a : b${suffix('*=')}`, true, left, right, initial), initial)
  assert.deepEqual(run(`c ? a : b${suffix('*=')}`, false, left, right, initial), [40, 100, 180])
  assert.deepEqual(run(times, true, left, right, initial), [10, 40, 90])
  assert.deepEqual(run(times, false, left, right, initial), [40, 100, 180])

  // A chained ternary behind a compound operator keeps the whole chain grouped.
  const chained = parenthesizedTernaryAssign(`c1 ? a : c2 ? b : d${suffix('-=')}`)
  assert.equal(chained.rewritten, `(c1 ? a : c2 ? b : d)${suffix('-=')}`)
  assert.equal(chained.reduceIndex, 'c1 ? a : c2 ? b : d'.length)
})

test('parenthesizedTernaryAssign declines text that needs no rewrite and never double-wraps', () => {
  const R = '.reduce((res,el,i)=>(res[i] = el, res), outV)'
  // The marker itself at offset 0 means the left-hand side is empty: there is
  // nothing to parenthesize, so the hook must not emit `()`.
  assert.equal(parenthesizedTernaryAssign(R), null)
  // A truncated/unbalanced `.reduce(` never closes at the end of the text, so it
  // is not the trailing call of an assignment.
  assert.equal(parenthesizedTernaryAssign('c ? a : b.reduce((res,el,i)=>(res[i] '), null)
  // A `?` that only occurs inside a string literal is not a ternary.
  assert.equal(parenthesizedTernaryAssign(`x = "c ? a : b"${R}`), null)
  // The condition of a subscript lvalue is not the assignment's right-hand side.
  assert.equal(parenthesizedTernaryAssign(`m[c ? 0 : 1] = a${R}`), null)

  // Applying the rewrite to its own output must be a no-op.
  const once = parenthesizedTernaryAssign(`c ? a : b${R}`).rewritten
  assert.equal(parenthesizedTernaryAssign(once), null)
  assert.equal(once, `(c ? a : b)${R}`)
})

test('hasTopLevelTernary and matchingClose agree on nesting and quoting', () => {
  assert.equal(REDUCE_ASSIGN_MARKER, '.reduce((res,el,i)=>(res[i] ')
  assert.equal(hasTopLevelTernary('c ? a : b'), true)
  assert.equal(hasTopLevelTernary('x ? f(1) : g(2)'), true)
  // A ternary nested in a call argument or subscript is not top level.
  assert.equal(hasTopLevelTernary('f(c ? a : b)'), false)
  assert.equal(hasTopLevelTernary('x[c ? 1 : 2]'), false)
  // Quoted `?` characters are skipped rather than counted.
  assert.equal(hasTopLevelTernary('"c ? a : b"'), false)
  assert.equal(hasTopLevelTernary('a + b'), false)

  assert.equal(matchingClose('f("a\\"b")', 1), 8)
  assert.equal(matchingClose('f(")")', 1), 5)
  // Unterminated input reports -1 rather than a bogus offset.
  assert.equal(matchingClose('c ? (a : b', 3), -1)
  assert.equal(matchingClose('vec3(a', 4), -1)
})

test('findUnparenthesizedTernaryReduces locates the `.reduce` marker for every hit', () => {
  const R = '.reduce((res,el,i)=>(res[i] = el, res), outV)'
  const source = `p = c ? a : b${R};\nq = d ? e : f${R.replace(' = el', ' += el')};`
  const found = findUnparenthesizedTernaryReduces(source)
  assert.equal(found.length, 2)
  for (const { index } of found) assert.ok(source.startsWith('.reduce(', index), `index ${index}`)
  // Each snippet is the flagged assignment, not the neighbouring statement.
  assert.match(found[0].snippet, /^p = c \? a : b\.reduce\(/)

  // A `?` that is only inside a string literal must not make a plain assignment
  // look like a ternary.
  assert.deepEqual(findUnparenthesizedTernaryReduces(`t = "?" + c${R};`), [])
})

test('copyAliasedVectorDeclarations leaves scalars, self-assignment and top-level declarations alone', () => {
  const body = (...lines) => copyAliasedVectorDeclarations(['function k($runtime, c, a, b) {', ...lines, '}'].join('\n'))
  // Scalars, self-assignment and non-ternary scalar expressions stay byte-identical.
  const untouched = body('  var s = 1.0;', '  var z = z;', '  var f = c ? 1.0 : 2.0;')
  assert.doesNotMatch(untouched, /instanceof Float32Array/)
  // Declarations at function-body depth 0 are outside the rewrite's scope.
  assert.equal(copyAliasedVectorDeclarations('var top = c ? a : b;'), 'var top = c ? a : b;')
})

test('copyAliasedVectorDeclarations copies both ternary arms and is idempotent', () => {
  const source = ['function k($runtime, c, a, b) {', '  var cur = c ? a : b;', '  cur[0] = 9.0;', '  return b;', '}'].join('\n')
  const once = copyAliasedVectorDeclarations(source)
  assert.match(once, /var cur = c \? \(a instanceof Float32Array \? \$runtime\.copy\(a\) : a\) : \(b instanceof Float32Array \? \$runtime\.copy\(b\) : b\);/)
  // Re-running the rewrite must not stack a second `instanceof` guard.
  assert.equal(copyAliasedVectorDeclarations(once), once)
  assert.equal((copyAliasedVectorDeclarations(once).match(/instanceof Float32Array/g) ?? []).length, 2)

  const fn = new Function(`${once}\nreturn k;`)()
  const runtime = { copy: (v) => new Float32Array(v) }
  const a = new Float32Array([1, 0, 0, 1])
  const b = new Float32Array([0, 1, 0, 1])
  // Writing the component of the copy must not corrupt either source vector.
  assert.deepEqual([...fn(runtime, true, a, b)], [0, 1, 0, 1])
  assert.deepEqual([...b], [0, 1, 0, 1])
  assert.deepEqual([...a], [1, 0, 0, 1])
  assert.deepEqual([...fn(runtime, false, a, b)], [0, 1, 0, 1])
})

test('findUnparenthesizedTernaryReduces flags a ternary branch and ignores a parenthesized one', () => {
  assert.equal(
    findUnparenthesizedTernaryReduces('(s[3] < 0.5) ? cur : s.reduce((res,el,i)=>(res[i] = el, res), slots[1]);').length,
    1,
  )
  assert.equal(
    findUnparenthesizedTernaryReduces('result = cond ? a : b.reduce((res,el,i)=>(res[i] = el, res), result);').length,
    1,
  )
  assert.deepEqual(
    findUnparenthesizedTernaryReduces('new Float32Array([...cond ? a : b, 1]).reduce((res,el,i)=>(res[i] = el, res), out);'),
    [],
  )
  // The rewrite's own output must not be flagged, or the detector would report a
  // defect on code the compiler already fixed.
  assert.deepEqual(
    findUnparenthesizedTernaryReduces('result = (cond ? a : b).reduce((res,el,i)=>(res[i] = el, res), result);'),
    [],
  )
  // A `?` after the assignment's own comma is in a later statement, not the RHS.
  assert.deepEqual(
    findUnparenthesizedTernaryReduces('a.reduce((res,el,i)=>(res[i] = el, res), t); b = c ? d : e;'),
    [],
  )
})

test('no compiled canonical kernel contains an unparenthesized ternary .reduce assignment', async () => {
  assert.deepEqual(findUnparenthesizedTernaryReduces(await kernelsSource()), [])
})

test('filter/temporalAberration falls back to live frame during frames 1 through 5 ramp-in', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const base = renderer.render(
    'search synth, filter\ntestPattern(pattern: uvMap).posterize(levels: 2, antialias: false).write(o0)\nrender(o0)',
    { width: 64, height: 64, seed: 1, time: 0 },
  ).toRgba8()
  assert.deepEqual([...base.slice(0, 4)], [0, 255, 0, 255])
  assert.deepEqual([...base.slice(63 * 4, 64 * 4)], [255, 255, 0, 255])

  for (const iterationCount of [1, 2, 3, 4, 5]) {
    const dsl = `search synth, filter\ntestPattern(pattern: uvMap).posterize(levels: 2, antialias: false).temporalAberration(iterationCount: ${iterationCount}).write(o0)\nrender(o0)`
    const actual = renderer.render(dsl, { width: 64, height: 64, seed: 1, time: 0 }).toRgba8()
    assert.deepEqual([...actual.slice(0, 4)], [0, 255, 0, 255], `iterationCount=${iterationCount} top-left`)
    assert.deepEqual([...actual.slice(63 * 4, 64 * 4)], [255, 255, 0, 255], `iterationCount=${iterationCount} top-right`)
    assert.deepEqual(actual, base, `iterationCount=${iterationCount} stationary ramp-in frame`)
  }
})

test('points/flow samples an active diffuseTex map instead of dropping the true branch', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
  const withDiffuse = [
    'search synth, render, points',
    'solid(color: #0000ff).write(o0)',
    'solid(color: #ff0000).write(o1)',
    'read(o0).pointsEmit(stateSize: 64).flow(diffuseTex: o1, iterationCount: 3).pointsRender(viewMode: ortho).write(o2)',
    'render(o2)',
  ].join('\n')
  const withoutDiffuse = [
    'search synth, render, points',
    'solid(color: #0000ff).write(o0)',
    'read(o0).pointsEmit(stateSize: 64).flow(iterationCount: 3).pointsRender(viewMode: ortho).write(o2)',
    'render(o2)',
  ].join('\n')

  const summarize = (rgba) => {
    let maxR = 0
    let maxB = 0
    let redPixels = 0
    let bluePixels = 0
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i] > maxR) maxR = rgba[i]
      if (rgba[i + 2] > maxB) maxB = rgba[i + 2]
      if (rgba[i] > 100 && rgba[i + 2] < 50) redPixels += 1
      if (rgba[i + 2] > 100 && rgba[i] < 50) bluePixels += 1
    }
    return { maxR, maxB, redPixels, bluePixels }
  }

  const active = summarize(renderer.render(withDiffuse, { width: 32, height: 32, seed: 1, time: 0 }).toRgba8())
  assert.equal(active.maxR, 255)
  assert.ok(active.redPixels > 500, `expected red pixels from active diffuseTex, got ${active.redPixels}`)
  assert.equal(active.bluePixels, 0)

  const inactive = summarize(renderer.render(withoutDiffuse, { width: 32, height: 32, seed: 1, time: 0 }).toRgba8())
  assert.equal(inactive.maxB, 255)
  assert.ok(inactive.bluePixels > 500, `expected blue pixels without diffuseTex, got ${inactive.bluePixels}`)
  assert.equal(inactive.redPixels, 0)
})

test('copyAliasedVectorDeclarations copies vector identifiers returned from ternary branches', { skip: needsTranspiler }, () => {
  const compileWithCopy = (glslSource, functionName) => {
    const js = copyAliasedVectorDeclarations(transpile(glslSource))
    const runtime = { copy: (v) => new Float32Array(v) }
    const fn = new Function('$runtime', `${js}\nreturn ${functionName};`)(runtime)
    return { js, fn }
  }

  const single = compileWithCopy(`
    vec4 mutateSelected(bool takeA, vec4 a, vec4 b) {
      vec4 cur = takeA ? a : b;
      cur = vec4(9.0, 8.0, 7.0, 6.0);
      return b;
    }
  `, 'mutateSelected')
  const a1 = new Float32Array([1, 0, 0, 1])
  const b1 = new Float32Array([0, 1, 0, 1])
  assert.deepEqual([...single.fn(false, a1, b1)], [0, 1, 0, 1])

  const nested = compileWithCopy(`
    vec4 mutateNested(bool c1, bool c2, vec4 a, vec4 b, vec4 d) {
      vec4 cur = c1 ? a : c2 ? b : d;
      cur = vec4(9.0, 8.0, 7.0, 6.0);
      return c2 ? b : d;
    }
  `, 'mutateNested')
  assert.deepEqual(
    [...nested.fn(false, true, new Float32Array([1, 0, 0, 1]), new Float32Array([0, 1, 0, 1]), new Float32Array([0, 0, 1, 1]))],
    [0, 1, 0, 1],
  )
  assert.deepEqual(
    [...nested.fn(false, false, new Float32Array([1, 0, 0, 1]), new Float32Array([0, 1, 0, 1]), new Float32Array([0, 0, 1, 1]))],
    [0, 0, 1, 1],
  )
})

test('mixer/mashup keeps unwired fallback bands equal to baseTex instead of mutating controlColor', () => {
  const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })

  // Pure green baseTex has luminance 0.587, which with layers=4 (default) and
  // smoothness=0 selects band 2 (boundaries at 0.25, 0.5, 0.75). With only
  // layer1Tex wired to red, band 0 and band 2 are unwired and must fall back
  // to baseTex (green) rather than inheriting band 1's mutated red color.
  const unwiredBand2 = [
    'search synth, mixer',
    'solid(color: #00ff00).write(o0)',
    'solid(color: #ff0000).write(o1)',
    'mashup(baseTex: read(o0), layer1Tex: read(o1), smoothness: 0).write(o2)',
    'render(o2)',
  ].join('\n')
  const unwiredRgba = renderer.render(unwiredBand2, { width: 2, height: 2, seed: 1, time: 0 }).toRgba8()
  assert.deepEqual([...unwiredRgba.slice(0, 4)], [0, 255, 0, 255])

  // Control: with layers=3 (boundaries at 1/3, 2/3), green luminance 0.587
  // selects wired band 1 (layer1Tex = red).
  const wiredBand1 = [
    'search synth, mixer',
    'solid(color: #00ff00).write(o0)',
    'solid(color: #ff0000).write(o1)',
    'mashup(baseTex: read(o0), layer1Tex: read(o1), layers: 3, smoothness: 0).write(o2)',
    'render(o2)',
  ].join('\n')
  const wiredRgba = renderer.render(wiredBand1, { width: 2, height: 2, seed: 1, time: 0 }).toRgba8()
  assert.deepEqual([...wiredRgba.slice(0, 4)], [255, 0, 0, 255])
})
