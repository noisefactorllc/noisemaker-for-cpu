import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function stepParam(compiled, effectId, parameter) {
  return compiled.chains.flatMap((chain) => chain.steps).find((step) => step.definition?.id === effectId).params[parameter]
}

// GAP-081 regression matrix verified against noisemaker 2.x
// 9a33fc9c3166a80b11c34afa7aa770c02480948e (shaders/src/lang/validator.js).

for (const [label, body, effectId, callName, parameter, expected, warningCount, search = 'synth, filter'] of [
  ['vec2(1, true) on media.imageSize', 'media(imageSize: vec2(1, true)).write(o0)', 'synth/media', 'media', 'imageSize', [1, 0], 1, 'synth'],
  ['vec2(true, false) on media.imageSize (2 warnings)', 'media(imageSize: vec2(true, false)).write(o0)', 'synth/media', 'media', 'imageSize', [0, 0], 2, 'synth'],
  ['vec2(1, "x") on media.imageSize', 'media(imageSize: vec2(1, "x")).write(o0)', 'synth/media', 'media', 'imageSize', [1, 0], 1, 'synth'],
  ['vec2(1, zzz) on media.imageSize', 'media(imageSize: vec2(1, zzz)).write(o0)', 'synth/media', 'media', 'imageSize', [1, 0], 1, 'synth'],
  ['vec2(1, foo.bar) on media.imageSize', 'media(imageSize: vec2(1, foo.bar)).write(o0)', 'synth/media', 'media', 'imageSize', [1, 0], 1, 'synth'],
  ['vec2(1, #ff0000) on media.imageSize', 'media(imageSize: vec2(1, #ff0000)).write(o0)', 'synth/media', 'media', 'imageSize', [1, 0], 1, 'synth'],
  ['vec2(1, o0) on media.imageSize', 'media(imageSize: vec2(1, o0)).write(o0)', 'synth/media', 'media', 'imageSize', [1, 0], 1, 'synth'],
  ['let-bound bool inside vec2 on media.imageSize', 'let a = true\nmedia(imageSize: vec2(1, a)).write(o0)', 'synth/media', 'media', 'imageSize', [1, 0], 1, 'synth'],
  ['let-bound vec2(1, true) on media.imageSize', 'let v = vec2(1, true)\nmedia(imageSize: v).write(o0)', 'synth/media', 'media', 'imageSize', [1, 0], 1, 'synth'],
  [
    'part use override bool inside vec2 on media.imageSize',
    'part p {\n  let a = 2\n  media(imageSize: vec2(1, a))\n}\nuse(p, a: true).write(o0)',
    'synth/media',
    'media',
    'imageSize',
    [1, 0],
    1,
    'synth',
  ],
  ['pick selects bool inside vec2 on media.imageSize', 'media(imageSize: vec2(1, pick(2, true))).write(o0)', 'synth/media', 'media', 'imageSize', [1, 0], 1, 'synth'],
  ['vec3(1, true, "x") on solid.color (2 warnings)', 'solid(color: vec3(1, true, "x")).write(o0)', 'synth/solid', 'solid', 'color', [1, 0, 0], 2, 'synth'],
  ['vec3(1, pick(0, true), 0) on solid.color', 'solid(color: vec3(1, pick(0, true), 0)).write(o0)', 'synth/solid', 'solid', 'color', [1, 0, 0], 1, 'synth'],
  ['let-bound vec3(1, true, 0) on solid.color', 'let v = vec3(1, true, 0)\nsolid(color: v).write(o0)', 'synth/solid', 'solid', 'color', [1, 0, 0], 1, 'synth'],
  ['vec3(1, zzz, 0) on cellNoise.paletteOffset', 'cellNoise(paletteOffset: vec3(1, zzz, 0)).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [1, 0, 0], 1, 'classicNoisedeck\nshaders 1'],
  ['let-bound vec3(1, true, 0) on cellNoise.paletteOffset', 'let v = vec3(1, true, 0)\ncellNoise(paletteOffset: v).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [1, 0, 0], 1, 'classicNoisedeck\nshaders 1'],
  ['vec4(1, 0, true, 1) on solid.color', 'solid(color: vec4(1, 0, true, 1)).write(o0)', 'synth/solid', 'solid', 'color', [1, 0, 0, 1], 1, 'synth'],
  ['vec4(1, "a", zzz, 1) on remap.zone0_bounds (2 warnings)', 'remap(zone0_bounds: vec4(1, "a", zzz, 1)).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [1, 0, 0, 1], 2, 'synth'],
  ['let-bound vec4(1, 0, true, 1) on remap.zone0_bounds', 'let v = vec4(1, 0, true, 1)\nremap(zone0_bounds: v).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [1, 0, 0, 1], 1, 'synth'],
  // Wrong-width / wrong-arity vector constructors still take whole-parameter S002 default fallback (1 warning)
  ['wrong-width vec2(1, true) on solid.color falls back with 1 warning', 'solid(color: vec2(1, true)).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5], 1, 'synth'],
  ['wrong-arity vec3(1, 2) on solid.color falls back with 1 warning', 'solid(color: vec3(1, 2)).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5], 1, 'synth'],
  ['wrong-arity numeric vec3(1, 2, 3, 4) on solid.color falls back with 1 warning', 'solid(color: vec3(1, 2, 3, 4)).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5], 1, 'synth'],
  ['wrong-arity numeric vec4(1, 2, 3) on solid.color falls back with 1 warning', 'solid(color: vec4(1, 2, 3)).write(o0)', 'synth/solid', 'solid', 'color', [0.5, 0.5, 0.5], 1, 'synth'],
]) {
  test(`GAP-081 vector component coercion (${label}) emits S002`, () => {
    const compiled = compileProgram(body, search)
    assert.deepEqual(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(
      compiled.diagnostics,
      Array.from({ length: warningCount }, () => ({
        code: 'S002',
        severity: 'warning',
        message: `Argument out of range for '${parameter}' in ${callName}()`,
      })),
    )
  })
}

for (const [label, body, effectId, callName, parameter, expected, warningCount, search = 'synth, filter'] of [
  ['[1, true] on media.imageSize', 'media(imageSize: [1, true]).write(o0)', 'synth/media', 'media', 'imageSize', [1, 0], 1, 'synth'],
  ['[true, "x"] on media.imageSize (2 warnings)', 'media(imageSize: [true, "x"]).write(o0)', 'synth/media', 'media', 'imageSize', [0, 0], 2, 'synth'],
  ['[1, zzz] on media.imageSize', 'media(imageSize: [1, zzz]).write(o0)', 'synth/media', 'media', 'imageSize', [1, 0], 1, 'synth'],
  ['let-bound [1, true] on media.imageSize', 'let a = [1, true]\nmedia(imageSize: a).write(o0)', 'synth/media', 'media', 'imageSize', [1, 0], 1, 'synth'],
  [
    'part use override [1, true] on media.imageSize',
    'part p {\n  let sz = [64, 64]\n  media(imageSize: sz)\n}\nuse(p, sz: [1, true]).write(o0)',
    'synth/media',
    'media',
    'imageSize',
    [1, 0],
    1,
    'synth',
  ],
  ['[1, true, 0] on solid.color', 'solid(color: [1, true, 0]).write(o0)', 'synth/solid', 'solid', 'color', [1, 0, 0], 1, 'synth'],
  ['[1, pick(0, true), 0] on solid.color', 'solid(color: [1, pick(0, true), 0]).write(o0)', 'synth/solid', 'solid', 'color', [1, 0, 0], 1, 'synth'],
  ['let-bound [1, true, 0] on solid.color', 'let a = [1, true, 0]\nsolid(color: a).write(o0)', 'synth/solid', 'solid', 'color', [1, 0, 0], 1, 'synth'],
  ['[1, "x", 0] on cellNoise.paletteOffset', 'cellNoise(paletteOffset: [1, "x", 0]).write(o0)', 'classicNoisedeck/cellNoise', 'cellNoise', 'paletteOffset', [1, 0, 0], 1, 'classicNoisedeck\nshaders 1'],
  ['[1, 0, true, 1] on remap.zone0_bounds', 'remap(zone0_bounds: [1, 0, true, 1]).write(o0)', 'synth/remap', 'remap', 'zone0_bounds', [1, 0, 0, 1], 1, 'synth'],
  [
    'mat3 [1, 0, 0, 0, true, 0, 0, 0, 1] on renderCubemap3d.cubeBasis',
    'cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 0, 0, 0, true, 0, 0, 0, 1]).write(o0)',
    'render/renderCubemap3d',
    'renderCubemap3d',
    'cubeBasis',
    [1, 0, 0, 0, 0, 0, 0, 0, 1],
    1,
    'synth3d, render',
  ],
]) {
  test(`GAP-081 array literal element coercion (${label}) emits S002`, () => {
    const compiled = compileProgram(body, search)
    assert.deepEqual(stepParam(compiled, effectId, parameter), expected)
    assert.deepEqual(
      compiled.diagnostics,
      Array.from({ length: warningCount }, () => ({
        code: 'S002',
        severity: 'warning',
        message: `Array element must be a number for '${parameter}' in ${callName}()`,
      })),
    )
  })
}

test('GAP-081 repeated let uses do not mutate cached vector or array bindings', () => {
  const vecCompiled = compileProgram('let v = vec2(1, true)\nmedia(imageSize: v).write(o0)\nmedia(imageSize: v).write(o1)', 'synth')
  assert.deepEqual(vecCompiled.chains[0].steps[0].params.imageSize, [1, 0])
  assert.deepEqual(vecCompiled.chains[1].steps[0].params.imageSize, [1, 0])
  assert.deepEqual(vecCompiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'imageSize' in media()" },
    { code: 'S002', severity: 'warning', message: "Argument out of range for 'imageSize' in media()" },
  ])

  const arrCompiled = compileProgram('let a = [1, true, 0]\nsolid(color: a).write(o0)\nsolid(color: a).write(o1)', 'synth')
  assert.deepEqual(arrCompiled.chains[0].steps[0].params.color, [1, 0, 0])
  assert.deepEqual(arrCompiled.chains[1].steps[0].params.color, [1, 0, 0])
  assert.deepEqual(arrCompiled.diagnostics, [
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'color' in solid()" },
    { code: 'S002', severity: 'warning', message: "Array element must be a number for 'color' in solid()" },
  ])
})

test('GAP-081 controls: valid vectors/arrays, S003 pending lets, unselected pick branches, and strict JS API remain intact', () => {
  assert.deepEqual(stepParam(compileProgram('media(imageSize: vec2(1, pick(true, 2))).write(o0)', 'synth'), 'synth/media', 'imageSize'), [1, 2])
  assert.deepEqual(compileProgram('media(imageSize: vec2(1, pick(true, 2))).write(o0)', 'synth').diagnostics, [])
  assert.deepEqual(stepParam(compileProgram('solid(color: [1, 0.5, 0]).write(o0)', 'synth'), 'synth/solid', 'color'), [1, 0.5, 0])
  assert.deepEqual(compileProgram('solid(color: [1, 0.5, 0]).write(o0)', 'synth').diagnostics, [])

  assert.throws(
    () => compileProgram('media(imageSize: vec2(1, zzz)).write(o0)\nlet zzz = 2', 'synth'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )
  assert.throws(
    () => compileProgram('media(imageSize: [1, zzz]).write(o0)\nlet zzz = 2', 'synth'),
    (error) => error.code === 'S003' && error.message.endsWith(": Variable used before assignment: 'zzz'"),
  )

  const media = registry.resolve('media', ['synth'])
  assert.throws(() => media.normalizeArguments([{ name: 'imageSize', value: [1, true] }]), /must be a vec2/)
  const solid = registry.resolve('solid', ['synth'])
  assert.throws(() => solid.normalizeArguments([{ name: 'color', value: [1, true, 0] }]), /must be an RGB or RGBA color/)
  const cubemap = registry.resolve('renderCubemap3d', ['render'])
  assert.throws(() => cubemap.normalizeArguments([{ name: 'cubeBasis', value: [1, 0, 0, 0, true, 0, 0, 0, 1] }]), /must be a mat3/)
})

const tupleCases = [
  ['synth/media', 'imageSize', '', 'synth', [2]],
  ['classicNoisedeck/fractal', 'paletteOffset', '', 'classicNoisedeck', [2, 3]],
  ['synth/remap', 'zone0_bounds', '', 'synth', [2, 3, 4]],
  ['synth/solid', 'color', '', 'synth', [0.5, 0]],
  ['render/renderCubemap3d', 'cubeBasis', 'noise3d().', 'synth3d, render', [0, 0, 0, 1, 0, 0, 0, 1]],
]

// Measured pre.27 defaults for a non-finite component of each tuple parameter.
const defaultsById = {
  'synth/media': [1024, 1024],
  'classicNoisedeck/fractal': [0.5, 0.5, 0.5],
  'synth/remap': [0, 0, 1, 1],
  'synth/solid': [0.5, 0.5, 0.5],
  'render/renderCubemap3d': [1, 0, 0, 0, 1, 0, 0, 0, 1],
}

for (const [effectId, parameter, prefix, search, tail] of tupleCases) {
  const callName = effectId.split('/')[1]
  const effect = (argument) => `${prefix}${callName}(${parameter}: ${argument}).write(o0)`
  const array = (first) => `[${[first, ...tail].join(', ')}]`

  test(`GAP-091 ${effectId}.${parameter} defaults inline non-finite numeric elements`, () => {
    for (const [expression, expected] of [['1 / 0', 'Infinity'], ['-1 / 0', '-Infinity'], ['0 / 0', 'NaN']]) {
      const program = compileProgram(effect(array(expression)), search)
      assert.deepEqual(stepParam(program, effectId, parameter), defaultsById[effectId])
      assert.deepEqual(program.diagnostics, [{
        code: 'S002',
        severity: 'warning',
        message: `Argument out of range for '${parameter}' in ${callName}() (got ${expected}, requires a finite number)`,
      }])
    }
  })

  test(`GAP-091 ${effectId}.${parameter} keeps cloned elements and reports array identifiers`, () => {
    const cloned = compileProgram(`let components = ${array('1 / 0')}\n${effect('components')}`, search)
    assert.deepEqual(stepParam(cloned, effectId, parameter), defaultsById[effectId])
    assert.deepEqual(cloned.diagnostics, [{
      code: 'S002',
      severity: 'warning',
      message: `Argument out of range for '${parameter}' in ${callName}() (got null, requires a finite number)`,
    }])

    const identifier = compileProgram(`let component = 2\n${effect(array('component'))}`, search)
    assert.deepEqual(stepParam(identifier, effectId, parameter), [0, ...tail])
    assert.deepEqual(identifier.diagnostics, [{
      code: 'S002',
      severity: 'warning',
      message: `Array element must be a number for '${parameter}' in ${callName}()`,
    }])
  })
}

test('GAP-091 reports each offending component in order and defaults the tuple once', () => {
  const inline = compileProgram('media(imageSize: [1 / 0, 0 / 0]).write(o0)', 'synth')
  assert.deepEqual(stepParam(inline, 'synth/media', 'imageSize'), [1024, 1024])
  assert.deepEqual(inline.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'imageSize' in media() (got Infinity, requires a finite number)",
  }, {
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'imageSize' in media() (got NaN, requires a finite number)",
  }])

  const cloned = compileProgram('let size = [0 / 0, -1 / 0]\nmedia(imageSize: size).write(o0)', 'synth')
  assert.deepEqual(stepParam(cloned, 'synth/media', 'imageSize'), [1024, 1024])
  assert.deepEqual(cloned.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'imageSize' in media() (got null, requires a finite number)",
  }, {
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'imageSize' in media() (got null, requires a finite number)",
  }])
})

for (const [effectId, parameter, , search, tail] of tupleCases.slice(0, 3)) {
  const callName = effectId.split('/')[1]
  const constructor = `vec${tail.length + 1}(${['1 / 0', ...tail].join(', ')})`
  const effect = (argument) => `${callName}(${parameter}: ${argument}).write(o0)`

  test(`GAP-091 ${effectId}.${parameter} preserves inline and cloned constructor values`, () => {
    const inline = compileProgram(effect(constructor), search)
    const cloned = compileProgram(`let components = ${constructor}\n${effect('components')}`, search)
    assert.deepEqual(stepParam(inline, effectId, parameter), defaultsById[effectId])
    assert.deepEqual(stepParam(cloned, effectId, parameter), defaultsById[effectId])
    assert.deepEqual(inline.diagnostics, [{
      code: 'S002',
      severity: 'warning',
      message: `Argument out of range for '${parameter}' in ${callName}() (got Infinity, requires a finite number)`,
    }])
    assert.deepEqual(cloned.diagnostics, [{
      code: 'S002',
      severity: 'warning',
      message: `Argument out of range for '${parameter}' in ${callName}() (got null, requires a finite number)`,
    }])
  })

  test(`GAP-091 ${effectId}.${parameter} clones each let-bound scalar component`, () => {
    const width = tail.length + 1
    for (const [expression, expected] of [['1 / 0', defaultsById[effectId]], ['-1 / 0', defaultsById[effectId]], ['0 / 0', defaultsById[effectId]], ['-0', [-0, ...tail]]]) {
      const constructor = `vec${width}(${['value', ...tail].join(', ')})`
      const program = compileProgram(`let value = ${expression}\n${effect(constructor)}`, search)
      assert.deepEqual(stepParam(program, effectId, parameter), expected)
      assert.deepEqual(program.diagnostics, expression === '-0' ? [] : [{
        code: 'S002',
        severity: 'warning',
        message: `Argument out of range for '${parameter}' in ${callName}() (got null, requires a finite number)`,
      }])
    }
  })
}

// fractal.paletteOffset accepts finite constructor values unchanged, but a
// matching-width vec3 carrying a non-finite component is unbounded: it raises
// one S002 naming the offending value (Infinity inline, null once the
// constructor is routed through a `let`) and falls back to the neutral default.
// A wrong-width or wrong-arity constructor keeps the suffix-free whole-parameter
// S002 and the same default, so the two fallbacks stay distinguishable.
test('classicNoisedeck/fractal.paletteOffset reconciles finite and unbounded constructors', () => {
  const effectId = 'classicNoisedeck/fractal'
  const effect = (argument) => `fractal(paletteOffset: ${argument}).write(o0)`
  const nonFiniteWarning = (got) => ({
    code: 'S002',
    severity: 'warning',
    message: `Argument out of range for 'paletteOffset' in fractal() (got ${got}, requires a finite number)`,
  })

  const inline = compileProgram(effect('vec3(1 / 0, 2, 3)'), 'classicNoisedeck')
  assert.deepEqual(inline.diagnostics, [nonFiniteWarning(Infinity)])
  assert.deepEqual(stepParam(inline, effectId, 'paletteOffset'), [0.5, 0.5, 0.5])

  const cloned = compileProgram(`let components = vec3(1 / 0, 2, 3)\n${effect('components')}`, 'classicNoisedeck')
  assert.deepEqual(cloned.diagnostics, [nonFiniteWarning(null)])
  assert.deepEqual(stepParam(cloned, effectId, 'paletteOffset'), [0.5, 0.5, 0.5])

  for (const [label, body, expected] of [
    ['inline vec3', effect('vec3(1, 2, 3)'), [1, 2, 3]],
    ['cloned vec3', `let components = vec3(1, 2, 3)\n${effect('components')}`, [1, 2, 3]],
    ['let-bound scalar component', `let value = 1\n${effect('vec3(value, 2, 3)')}`, [1, 2, 3]],
    ['let-bound -0 component', `let value = -0\n${effect('vec3(value, 2, 3)')}`, [-0, 2, 3]],
  ]) {
    const program = compileProgram(body, 'classicNoisedeck')
    assert.deepEqual(stepParam(program, effectId, 'paletteOffset'), expected, label)
    assert.deepEqual(program.diagnostics, [], label)
  }

  for (const [label, body] of [
    ['inline vec2', effect('vec2(1, 2)')],
    ['cloned vec2', `let components = vec2(1, 2)\n${effect('components')}`],
    ['inline vec4', effect('vec4(1, 2, 3, 4)')],
    ['cloned vec4', `let components = vec4(1, 2, 3, 4)\n${effect('components')}`],
  ]) {
    const program = compileProgram(body, 'classicNoisedeck')
    assert.deepEqual(stepParam(program, effectId, 'paletteOffset'), [0.5, 0.5, 0.5], label)
    assert.deepEqual(program.diagnostics, [{
      code: 'S002',
      severity: 'warning',
      message: "Argument out of range for 'paletteOffset' in fractal()",
    }], label)
  }
})

test('GAP-091 scalar component cloning preserves neighboring inline numbers and part overrides', () => {
  const inline = compileProgram('let value = 1 / 0\nmedia(imageSize: vec2(+value, 1 / 0)).write(o0)', 'synth')
  const part = compileProgram(
    'part p {\n  let value = 1\n  media(imageSize: vec2(value, 2))\n}\nuse(p, value: 1 / 0).write(o0)',
    'synth',
  )
  assert.deepEqual(stepParam(inline, 'synth/media', 'imageSize'), [1024, 1024])
  assert.deepEqual(stepParam(part, 'synth/media', 'imageSize'), [1024, 1024])
  assert.deepEqual(inline.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'imageSize' in media() (got null, requires a finite number)",
  }, {
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'imageSize' in media() (got Infinity, requires a finite number)",
  }])
  assert.deepEqual(part.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Argument out of range for 'imageSize' in media() (got null, requires a finite number)",
  }])
})

test('GAP-091 array literals keep authored arity and normalize only cloned -0', () => {
  // An authored array is not length-gated against the parameter's tuple: an
  // empty, short or over-long literal passes through element by element.
  for (const [literal, expected] of [
    ['[]', []],
    ['[1]', [1]],
    ['[1, 2, 3, 4]', [1, 2, 3, 4]],
  ]) {
    const program = compileProgram(`media(imageSize: ${literal}).write(o0)`, 'synth')
    assert.deepEqual(stepParam(program, 'synth/media', 'imageSize'), expected, literal)
    assert.deepEqual(program.diagnostics, [], literal)
  }
  // An authored `-0` keeps its sign and is never "must be a number": it is an
  // authored number, unlike the cloned one below.
  const authored = compileProgram('media(imageSize: [-0, 1]).write(o0)', 'synth')
  assert.deepEqual(stepParam(authored, 'synth/media', 'imageSize'), [-0, 1])
  assert.deepEqual(authored.diagnostics, [])
  // A `-0` routed through a `let` is cloned JSON, so it becomes a plain 0 and
  // the element is no longer an authored number: one S002, element zeroed.
  const cloned = compileProgram('let z = -0\nmedia(imageSize: [1, z]).write(o0)', 'synth')
  assert.deepEqual(stepParam(cloned, 'synth/media', 'imageSize'), [1, 0])
  assert.deepEqual(cloned.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Array element must be a number for 'imageSize' in media()",
  }])
  // A nested array is not a number either: one S002 per offending element.
  const nested = compileProgram('media(imageSize: [1, [2]]).write(o0)', 'synth')
  assert.deepEqual(stepParam(nested, 'synth/media', 'imageSize'), [1, 0])
  assert.deepEqual(nested.diagnostics, [{
    code: 'S002',
    severity: 'warning',
    message: "Array element must be a number for 'imageSize' in media()",
  }])
})

test('GAP-091 non-finite RGB and RGBA constructors follow the pinned color fallback', () => {
  for (const constructor of ['vec3(1 / 0, 0.5, 0)', 'vec4(1 / 0, 0.5, 0, 1)']) {
    for (const body of [
      `solid(color: ${constructor}).write(o0)`,
      `let color = ${constructor}\nsolid(color: color).write(o0)`,
    ]) {
      const program = compileProgram(body, 'synth')
      assert.deepEqual(stepParam(program, 'synth/solid', 'color'), [0.5, 0.5, 0.5])
      assert.deepEqual(program.diagnostics, [{
        code: 'S002',
        severity: 'warning',
        message: "Argument out of range for 'color' in solid()",
      }])
    }
  }
})

test('GAP-091 array identifiers do not compile the bound effect as an inline chain', () => {
  for (const body of [
    'let source = noise()\nmedia(imageSize: [source, 2]).write(o0)',
    'let source = noise()\nlet size = [source, 2]\nmedia(imageSize: size).write(o0)',
  ]) {
    const program = compileProgram(body, 'synth')
    const media = program.chains[0].steps[0]
    assert.deepEqual(media.params.imageSize, [0, 2])
    assert.deepEqual(media.inlineChains ?? [], [])
    assert.deepEqual(program.diagnostics, [{
      code: 'S002',
      severity: 'warning',
      message: "Array element must be a number for 'imageSize' in media()",
    }])
  }
})

test('GAP-091 direct JavaScript validation still checks component types and matrix finiteness', () => {
  for (const [effectId, parameter, , , tail] of tupleCases) {
    const definition = registry.get(...effectId.split('/'))
    const validate = (first) => definition.normalizeArguments([{ name: parameter, value: [first, ...tail] }])[parameter]
    assert.throws(() => validate(null), TypeError)
    assert.throws(() => validate(true), TypeError)
    if (parameter === 'cubeBasis') assert.throws(() => validate(Infinity), TypeError)
    else assert.deepEqual(validate(Infinity), [Infinity, ...tail])
  }
})
