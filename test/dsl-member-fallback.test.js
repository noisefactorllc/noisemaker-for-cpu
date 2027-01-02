import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

const cases = [
  ['filter/palette', 'index', 'synth, filter', 'noise().palette(index: %).write(o0)', 'seventiesShirt', 1],
  ['filter/channel', 'channel', 'synth, filter', 'noise().channel(channel: %).write(o0)', 'g', 1],
  ['synth/osc2d', 'oscType', 'synth, filter', 'osc2d(oscType: %).write(o0)', 'square', 4],
  ['filter3d/palette3d', 'index', 'synth3d, filter3d, render', 'noise3d(volumeSize: 8).palette3d(index: %).render3d().write(o0)', 'seventiesShirt', 1],
]

for (const [id, parameter, search, body, choice, choiceValue] of cases) {
  const source = (value, tail = '') => `search ${search}\nseed 3\n${body.replace('%', value)}\n${tail}\nrender(o0)`
  const result = (value) => compileDsl(source(value), registry)
  const param = (compiled) => compiled.chains.flatMap(chain => chain.steps).find(step => step.definition?.id === id).params[parameter]

  test(`${id} reports unknown members with the parameter's valid choices`, () => {
    assert.throws(() => result('zzz'), error => {
      assert.equal(error.code, 'S003')
      assert.ok(error.message.includes(`Unknown value 'zzz' for '${parameter}'. Valid values: `))
      assert.ok(error.message.split('Valid values: ')[1].split(', ').includes(choice))
      return true
    })
  })

  test(`${id} keeps valid member choices`, () => {
    const compiled = result(choice)
    assert.equal(param(compiled), choiceValue)
    assert.deepEqual(compiled.diagnostics, [])
  })

  test(`${id} keeps S003 for a later let in a member argument`, () => {
    assert.throws(() => compileDsl(source('zzz', 'let zzz = 1'), registry),
      { code: 'S003', message: /: Variable used before assignment: 'zzz'$/ })
  })

  test(`${id} still refuses an unknown member string literal`, () => {
    assert.throws(() => result('"zzz"'))
  })

  test(`${id} keeps direct API validation for unknown members`, () => {
    const [namespace, name] = id.split('/')
    const definition = registry.resolve(name, [namespace])
    assert.throws(() => definition.normalizeArguments([{ name: parameter, value: 'zzz' }]), /must be one of/)
  })
}

// The boundary between a bare unquoted name and a dotted member path. A bare
// unknown name is a hard S003; once the value is dotted the segments resolve
// one by one and any unresolved segment falls back to the parameter default.
for (const [id, parameter, search, body, choice, choiceValue] of cases) {
  const source = (value, pre = '', post = '') => `search ${search}\nseed 3\n${pre}${body.replace('%', value)}\n${post}\nrender(o0)`
  const param = (compiled) => compiled.chains.flatMap(chain => chain.steps).find(step => step.definition?.id === id).params[parameter]
  const [namespace, name] = id.split('/')
  const head = { 'filter/palette': 'palette', 'filter/channel': 'channel', 'synth/osc2d': 'oscType', 'filter3d/palette3d': 'palette' }[id]
  const default_ = registry.resolve(name, [namespace]).normalizeArguments([])[parameter]

  test(`${id} falls back for a dotted path with no known segment`, () => {
    for (const value of ['nope.a.b', `${head}.zzz.deep`, `${namespace}.zzz`]) {
      const compiled = compileDsl(source(value), registry)
      assert.equal(param(compiled), default_, value)
      assert.deepEqual(compiled.diagnostics, [], value)
    }
  })

  test(`${id} keeps a member path carried by an earlier let`, () => {
    const compiled = compileDsl(source('k', `let k = ${head}.${choice}\n`), registry)
    assert.equal(param(compiled), choiceValue)
    assert.deepEqual(compiled.diagnostics, [])
  })

  test(`${id} falls back when an earlier let holds an unresolvable member path`, () => {
    const compiled = compileDsl(source('k', `let k = ${head}.zzz\n`), registry)
    assert.equal(param(compiled), default_)
    assert.deepEqual(compiled.diagnostics, [])
  })

  test(`${id} still reports S003 for a bare name a later let declares`, () => {
    assert.throws(() => compileDsl(source('k', '', 'let k = 1'), registry),
      { code: 'S003', message: /: Variable used before assignment: 'k'$/ })
  })

  test(`${id} does not report S003 for a dotted path whose later let is pending`, () => {
    // The pending-name guard matches bare identifiers only, so a dotted value
    // takes the member fallback instead of a pending-name error.
    const compiled = compileDsl(source('k.g', '', 'let k = 1'), registry)
    assert.equal(param(compiled), default_)
    assert.deepEqual(compiled.diagnostics, [])
  })

  test(`${id} falls back for a dotted path over a let that holds no member path`, () => {
    // The dots still make every segment miss, so the value falls back, while
    // the same name without dots keeps the number the let bound.
    const dotted = compileDsl(source('k.g', 'let k = 2\n'), registry)
    assert.equal(param(dotted), default_)
    assert.deepEqual(dotted.diagnostics, [])
    assert.equal(param(compileDsl(source('k', 'let k = 2\n'), registry)), 2)
  })

  test(`${id} falls back when a let and the dotted path each hold half a member path`, () => {
    // Both halves are dotted and both resolve, but the path only counts when a
    // single segment list names the namespace and the member together.
    for (const value of [`${head}.mid`, `mid.${choice}`]) {
      const compiled = compileDsl(source(value, `let mid = ${head}.${choice}\n`), registry)
      assert.equal(param(compiled), default_, value)
      assert.deepEqual(compiled.diagnostics, [], value)
    }
  })
}
