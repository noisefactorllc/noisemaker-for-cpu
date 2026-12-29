import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

// CPU 2.x vector argument validation. The pinned reference compiler
// (0bd35aa1adf866a17d22f4cbff1a3d0597625f7c) rejects a non-finite component in a
// vec2/vec3/vec4/color/mat3 argument: it reports S002 with the offending
// component and substitutes the registered default. That check runs after the
// existing type checks and also covers array literals and let-cloned bindings. A
// scalar or boolean handed to such a parameter falls back to the registered
// default with the older message and no `got` clause.

const registry = createDefaultRegistry()

function compileProgram(body, search = 'synth, filter') {
  const source = `search ${search}\nseed 3\n${body}\nrender(o0)`
  return compileDsl(source, registry)
}

function stepParam(compiled, effectId, parameter) {
  return compiled.chains
    .flatMap((chain) => chain.steps)
    .find((step) => step.definition?.id === effectId).params[parameter]
}

function warning(name, callName, detail = '') {
  return {
    code: 'S002',
    severity: 'warning',
    message: `Argument out of range for '${name}' in ${callName}()${detail}`,
  }
}

const FINITE = ' (requires a finite number)'

function got(component) {
  return ` (got ${component}, requires a finite number)`
}

test('registry defaults match the pinned vec3 and vec2 parameter defaults', () => {
  const celShading = registry.get('filter', 'celShading')
  assert.deepEqual(celShading.params.lightDirection.default, [0.5, 0.5, 1])
  assert.equal(celShading.params.lightDirection.type, 'vec3')
  const media = registry.get('synth', 'media')
  assert.deepEqual(media.params.imageSize.default, [1024, 1024])
  assert.equal(media.params.imageSize.type, 'vec2')
})

for (const [label, expression, component] of [
  ['infinity', '1 / 0', 'Infinity'],
  ['negative infinity', '-1 / 0', '-Infinity'],
  ['not a number', '0 / 0', 'NaN'],
]) {
  test(`celShading lightDirection defaults a vec3 with ${label}`, () => {
    const compiled = compileProgram(
      `noise().celShading(lightDirection: vec3(${expression}, 0, 0)).write(o0)`,
      'synth, filter',
    )
    assert.deepEqual(stepParam(compiled, 'filter/celShading', 'lightDirection'), [0.5, 0.5, 1])
    assert.deepEqual(compiled.diagnostics, [warning('lightDirection', 'celShading', got(component))])
  })

  test(`lighting lightDirection defaults a vec3 with ${label} in a valid position`, () => {
    const compiled = compileProgram(
      `noise().lighting(lightDirection: vec3(0.25, ${expression}, 1)).write(o0)`,
      'synth, filter',
    )
    assert.deepEqual(stepParam(compiled, 'filter/lighting', 'lightDirection'), [0.5, 0.5, 1])
    assert.deepEqual(compiled.diagnostics, [warning('lightDirection', 'lighting', got(component))])
  })
}

test('a let-cloned vec3 binding defaults its non-finite component and reports it', () => {
  const compiled = compileProgram(
    'let direction = vec3(1 / 0, 0, 0)\nnoise().celShading(lightDirection: direction).write(o0)',
    'synth, filter',
  )
  assert.deepEqual(stepParam(compiled, 'filter/celShading', 'lightDirection'), [0.5, 0.5, 1])
  assert.deepEqual(compiled.diagnostics, [warning('lightDirection', 'celShading', got('null'))])
})

test('valid numeric and bound vec3 components are untouched', () => {
  const inline = compileProgram(
    'noise().celShading(lightDirection: vec3(0.1, 0.2, 0.3)).write(o0)',
    'synth, filter',
  )
  assert.deepEqual(stepParam(inline, 'filter/celShading', 'lightDirection'), [0.1, 0.2, 0.3])
  assert.deepEqual(inline.diagnostics, [])

  const bound = compileProgram(
    'let x = 0.5\nlet y = 1\nnoise().celShading(lightDirection: vec3(x, y, 0.75)).write(o0)',
    'synth, filter',
  )
  assert.deepEqual(stepParam(bound, 'filter/celShading', 'lightDirection'), [0.5, 1, 0.75])
  assert.deepEqual(bound.diagnostics, [])
})

test('a scalar imageSize falls back to the registered vec2 default instead of throwing', () => {
  for (const scalar of ['0.5', '1 / 0', '0 / 0', '123', 'true', 'false']) {
    const compiled = compileProgram(`media(imageSize: ${scalar}).write(o0)`, 'synth')
    assert.deepEqual(stepParam(compiled, 'synth/media', 'imageSize'), [1024, 1024])
    assert.deepEqual(compiled.diagnostics, [warning('imageSize', 'media', '')])
  }

  for (const scalar of ['123', 'true', 'false', '1 / 0']) {
    const compiled = compileProgram(`let size = ${scalar}\nmedia(imageSize: size).write(o0)`, 'synth')
    assert.deepEqual(stepParam(compiled, 'synth/media', 'imageSize'), [1024, 1024])
    assert.deepEqual(compiled.diagnostics, [warning('imageSize', 'media', '')])
  }
})

test('vec2(x, y) keeps its components and defaults a non-finite component', () => {
  const numeric = compileProgram('media(imageSize: vec2(64, 32)).write(o0)', 'synth')
  assert.deepEqual(stepParam(numeric, 'synth/media', 'imageSize'), [64, 32])
  assert.deepEqual(numeric.diagnostics, [])

  const nonFinite = compileProgram('media(imageSize: vec2(1 / 0, 2)).write(o0)', 'synth')
  assert.deepEqual(stepParam(nonFinite, 'synth/media', 'imageSize'), [1024, 1024])
  assert.deepEqual(nonFinite.diagnostics, [warning('imageSize', 'media', got('Infinity'))])
})

test('existing scalar diagnostics for a vec3 parameter are unchanged', () => {
  const compiled = compileProgram('noise().celShading(lightDirection: 123).write(o0)', 'synth, filter')
  assert.deepEqual(stepParam(compiled, 'filter/celShading', 'lightDirection'), [0.5, 0.5, 1])
  assert.deepEqual(compiled.diagnostics, [warning('lightDirection', 'celShading', '')])
})

test('a non-finite vec4 argument defaults to the registered zone0_bounds', () => {
  const compiled = compileProgram('remap(zone0_bounds: vec4(1 / 0, 0, 1, 1)).write(o0)', 'synth')
  assert.deepEqual(stepParam(compiled, 'synth/remap', 'zone0_bounds'), [0, 0, 1, 1])
  assert.deepEqual(compiled.diagnostics, [warning('zone0_bounds', 'remap', got('Infinity'))])
})

test('array literals and let-cloned arrays with a non-finite component report it', () => {
  const direct = compileProgram('remap(zone0_bounds: [1 / 0, 0, 1, 1]).write(o0)', 'synth')
  assert.deepEqual(stepParam(direct, 'synth/remap', 'zone0_bounds'), [0, 0, 1, 1])
  assert.deepEqual(direct.diagnostics, [warning('zone0_bounds', 'remap', got('Infinity'))])

  const cloned = compileProgram('let bounds = [0 / 0, 0, 1, 1]\nremap(zone0_bounds: bounds).write(o0)', 'synth')
  assert.deepEqual(stepParam(cloned, 'synth/remap', 'zone0_bounds'), [0, 0, 1, 1])
  assert.deepEqual(cloned.diagnostics, [warning('zone0_bounds', 'remap', got('null'))])

  const color = compileProgram('solid(color: [1 / 0, 0.5, 0]).write(o0)', 'synth')
  assert.deepEqual(stepParam(color, 'synth/solid', 'color'), [0.5, 0.5, 0.5])
  assert.deepEqual(color.diagnostics, [warning('color', 'solid', got('Infinity'))])

  const matrix = compileProgram(
    'cellularAutomata3d().renderCubemap3d(cubeBasis: [1, 0, 0, 0, 1 / 0, 0, 0, 0, 1]).write(o0)',
    'synth3d, render',
  )
  assert.deepEqual(stepParam(matrix, 'render/renderCubemap3d', 'cubeBasis'), [1, 0, 0, 0, 1, 0, 0, 0, 1])
  assert.deepEqual(matrix.diagnostics, [warning('cubeBasis', 'renderCubemap3d', got('Infinity'))])
})

for (const [label, expression, component] of [
  ['infinity', '1 / 0', 'Infinity'],
  ['negative infinity', '-1 / 0', '-Infinity'],
  ['not a number', '0 / 0', 'NaN'],
]) {
  test(`solid color defaults an inline array with ${label} at any position`, () => {
    for (const components of [[expression, '0.5', '0'], ['1', expression, '0'], ['1', '0.5', expression]]) {
      const compiled = compileProgram(`solid(color: [${components.join(', ')}]).write(o0)`, 'synth')
      assert.deepEqual(stepParam(compiled, 'synth/solid', 'color'), [0.5, 0.5, 0.5])
      assert.deepEqual(compiled.diagnostics, [warning('color', 'solid', got(component))])
    }

    const finite = compileProgram('solid(color: [0.25, 0.5, 0.75]).write(o0)', 'synth')
    assert.deepEqual(stepParam(finite, 'synth/solid', 'color'), [0.25, 0.5, 0.75])
    assert.deepEqual(finite.diagnostics, [])
  })

  test(`renderCubemap3d cubeBasis defaults an inline array with ${label} at any position`, () => {
    for (const index of [0, 4, 8]) {
      const components = ['1', '0', '0', '0', '1', '0', '0', '0', '1']
      components[index] = expression
      const compiled = compileProgram(
        `cellularAutomata3d().renderCubemap3d(cubeBasis: [${components.join(', ')}]).write(o0)`,
        'synth3d, render',
      )
      assert.deepEqual(stepParam(compiled, 'render/renderCubemap3d', 'cubeBasis'), [1, 0, 0, 0, 1, 0, 0, 0, 1])
      assert.deepEqual(compiled.diagnostics, [warning('cubeBasis', 'renderCubemap3d', got(component))])
    }

    const finite = compileProgram(
      'cellularAutomata3d().renderCubemap3d(cubeBasis: [2, 0, 0, 0, 0.5, 0, 0, 0, 3]).write(o0)',
      'synth3d, render',
    )
    assert.deepEqual(stepParam(finite, 'render/renderCubemap3d', 'cubeBasis'), [2, 0, 0, 0, 0.5, 0, 0, 0, 3])
    assert.deepEqual(finite.diagnostics, [])
  })
}

test('an inline color array reports each non-finite component in order and defaults once', () => {
  const compiled = compileProgram('solid(color: [1 / 0, 0 / 0, 0]).write(o0)', 'synth')
  assert.deepEqual(stepParam(compiled, 'synth/solid', 'color'), [0.5, 0.5, 0.5])
  assert.deepEqual(compiled.diagnostics, [
    warning('color', 'solid', got('Infinity')),
    warning('color', 'solid', got('NaN')),
  ])
})

test('fractal paletteOffset defaults a non-finite component from an array literal', () => {
  const compiled = compileProgram('fractal(paletteOffset: [1 / 0, 0, 0]).write(o0)', 'classicNoisedeck')
  assert.deepEqual(stepParam(compiled, 'classicNoisedeck/fractal', 'paletteOffset'), [0.5, 0.5, 0.5])
  assert.deepEqual(compiled.diagnostics, [warning('paletteOffset', 'fractal', got('Infinity'))])
})

test('negative zero components and finite arrays are preserved', () => {
  const negZero = compileProgram('remap(zone0_bounds: [-0, 0, 1, 1]).write(o0)', 'synth')
  assert.ok(Object.is(stepParam(negZero, 'synth/remap', 'zone0_bounds')[0], -0))
  assert.deepEqual(negZero.diagnostics, [])

  const finite = compileProgram('solid(color: [1, 0.5, 0]).write(o0)', 'synth')
  assert.deepEqual(stepParam(finite, 'synth/solid', 'color'), [1, 0.5, 0])
  assert.deepEqual(finite.diagnostics, [])
})
