// CPU 2.x port: what a let-binding can reach inside audio()/midi(), and the
// S013 refusal for a random call written in `_seed:`.
//
// Measured on this tree with compileDsl only (no rendering):
//   - `band:` / `mode:` / `channel:` contents are opaque slots: they are never
//     resolved. `audio(band: low)` compiles to byte-identical parameters with
//     `let low = 0.5` above it or without it, and the same holds for
//     `midi(mode: note)` and `midi(channel: channel)`. Positional band/mode
//     values behave the same way.
//   - The slot contents are still *walked* with the surrounding bindings in
//     scope - hence S012 for a let-named random call, an inline random still
//     drawing under `k:band` - so the inertness is a decision about resolving
//     the value, not a skipped subtree.
//   - The one slot value the port evaluates is the vj audio `min`, where a let
//     of that name is honoured (0.22 bound, 0 unbound, 0.4 literal).
//   - A random call written in `_seed:` is S013, with or without a let that
//     shares the random's name, before any binding is consulted.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

const program = (body, search = 'search synth, vj') => `${search}\nseed 3\n${body}\nrender(o0)`

// One compile, capturing draw keys, warnings and the first step's parameters.
function run(body, search = 'search synth, vj') {
  const draws = []
  const warnings = []
  const original = console.warn
  console.warn = (...args) => warnings.push(args.map(String).join(' '))
  try {
    const plan = compileDsl(program(body, search), registry, { onDraw: (draw) => draws.push(draw.key) })
    return { plan, draws, warnings, params: plan.chains[0].steps[0].params }
  } finally {
    console.warn = original
  }
}

function failure(body, search = 'search synth, vj') {
  try {
    run(body, search)
  } catch (error) {
    return error
  }
  return null
}

const UNSUPPORTED = /^Warning: (audio|midi)\(\) is unsupported in CPU ports; real-time input is unavailable/

// Exactly one warning, and it is the unsupported-input notice, not a stray one.
function assertSingleWarning(warnings, label) {
  assert.equal(warnings.length, 1, `${label}: ${warnings.join(' | ')}`)
  assert.match(warnings[0], UNSUPPORTED, label)
}

test('a let named like a band keyword does not change audio()', () => {
  const shadowed = run('let low = 0.5\nafterimageCourt(bass: audio(band: low)).write(o0)')
  const unshadowed = run('afterimageCourt(bass: audio(band: low)).write(o0)')
  // The whole parameter set, so any leak of the let's 0.5 into the call shows.
  assert.deepEqual(shadowed.plan.diagnostics, [])
  assert.deepEqual(shadowed.params, unshadowed.params)
  assert.equal(shadowed.params.bass, 0)
  assert.equal(unshadowed.params.bass, 0)
  assertSingleWarning(shadowed.warnings, 'shadowed band')
  assertSingleWarning(unshadowed.warnings, 'keyword band')
  // Positional band is the same slot.
  assert.deepEqual(
    run('let low = 0.5\nafterimageCourt(bass: audio(low, 0.1, 1)).write(o0)').params,
    run('afterimageCourt(bass: audio(low, 0.1, 1)).write(o0)').params,
  )

  // The same let is not inert as a plain value, and `min:` (the slot that is
  // resolved) does read it. Both differ from the band results above, so this
  // fails if the band slot ever starts resolving names like they do.
  assert.equal(run('let low = 0.5\nafterimageCourt(bass: low).write(o0)').params.bass, 0.5)
  assert.equal(
    run('let low = 0.5\nafterimageCourt(bass: audio(band: audioBand.low, min: low)).write(o0)').params.bass,
    0.5,
  )
})

test('a let named like a mode or channel keyword does not change midi()', () => {
  const shadowed = run('let note = 0.5\nnoise(scaleX: midi(channel: 1, mode: note)).write(o0)', 'search synth')
  const unshadowed = run('noise(scaleX: midi(channel: 1, mode: note)).write(o0)', 'search synth')
  assert.deepEqual(shadowed.plan.diagnostics, [])
  assert.deepEqual(shadowed.params, unshadowed.params)
  assert.equal(shadowed.params.scaleX, 75)
  assertSingleWarning(shadowed.warnings, 'shadowed mode')
  assertSingleWarning(unshadowed.warnings, 'keyword mode')

  const channelLet = run('let channel = 3\nnoise(scaleX: midi(channel: channel, mode: 2)).write(o0)', 'search synth')
  assert.deepEqual(channelLet.params, run('noise(scaleX: midi(channel: channel, mode: 2)).write(o0)', 'search synth').params)

  // Control: the same let as a plain value is used - 0.5 on the int scaleX is
  // clamped to 1 with S002 - so `note` really is a binding in scope.
  const control = run('let note = 0.5\nnoise(scaleX: note).write(o0)', 'search synth')
  assert.equal(control.params.scaleX, 1)
  assert.deepEqual(control.plan.diagnostics.map((entry) => entry.code), ['S002'])

  // midi()'s `min:` is not evaluated on CPU, so a let there is inert too,
  // unlike the vj audio `min:` below.
  assert.deepEqual(run('let min = 0.5\nnoise(scaleX: midi(channel: 1, min: min)).write(o0)', 'search synth').params, unshadowed.params)
})

test('the vj audio() min slot does resolve a let of the same name', () => {
  const body = (min) => `afterimageCourt(bass: audio(band: audioBand.mid, min: ${min})).write(o0)`
  // Bound 0.22, unbound 0, literal 0.4: three different parameters, so this
  // fails if the field stops being evaluated or stops seeing bindings.
  assert.equal(run(`let min = 0.22\n${body('min')}`).params.bass, 0.22)
  assert.equal(run(body('min')).params.bass, 0)
  assert.equal(run(body('0.4')).params.bass, 0.4)
  // The same in positional form, and only the field named `min` is read.
  assert.equal(run('let min = 0.22\nafterimageCourt(bass: audio(audioBand.mid, min, 1)).write(o0)').params.bass, 0.22)
  assert.equal(run('let max = 0.8\nafterimageCourt(bass: audio(band: audioBand.low, min: max)).write(o0)').params.bass, 0.8)
  assert.equal(run('afterimageCourt(bass: audio(band: audioBand.low, min: max)).write(o0)').params.bass, 0)
})

test('band and mode slots are walked for random calls, with bindings in scope', () => {
  // An inline random in a slot draws under the argument path, so the slot
  // content is visited rather than dropped.
  const band = run('noise(scaleX: audio(band: randInt(0, 2))).write(o0)', 'search synth')
  assert.ok(band.draws.includes('synth.noise@noise_1/scaleX/k:band'), band.draws.join(', '))
  const mode = run('noise(scaleX: midi(channel: 1, mode: randInt(0, 3))).write(o0)', 'search synth')
  assert.ok(mode.draws.includes('synth.noise@noise_1/scaleX/k:mode'), mode.draws.join(', '))

  // A let named `randInt` is visible in the slot: the call is refused as a
  // call on a variable, exactly as outside the slot. If the slot stopped
  // consulting bindings, these would compile and draw `.../k:band` instead.
  for (const [label, body, search, column] of [
    ['band', 'let randInt = 5\nafterimageCourt(bass: audio(band: randInt(0, 2))).write(o0)', undefined, 35],
    ['mode', 'let randInt = 5\nnoise(scaleX: midi(channel: 1, mode: randInt(0, 2))).write(o0)', 'search synth', 38],
    ['plain parameter', 'let randInt = 5\nnoise(scaleX: randInt(0, 2)).write(o0)', 'search synth', 15],
  ]) {
    const error = failure(body, search)
    assert.ok(error, `${label}: expected a refusal`)
    assert.equal(error.code, 'S012', `${label}: ${error.message}`)
    assert.equal(error.message, `<dsl>:4:${column}: 'randInt' is a variable here and cannot be called`, label)
  }
})

test('band and mode names are not resolved as enums, unlike a bare parameter', () => {
  // A bare expression of the same shape is refused...
  for (const [body, code] of [
    ['noise(scaleX: exquisiteGarbage).write(o0)', 'S003'],
    ['noise(scaleX: low).write(o0)', 'S003'],
    ['noise(scaleX: audioBand.bogusName).write(o0)', 'S001'],
    ['let audioBand = 9\nnoise(scaleX: audioBand.low).write(o0)', 'S001'],
  ]) {
    const error = failure(body, 'search synth')
    assert.ok(error, `${body}: expected a refusal`)
    assert.equal(error.code, code, `${body}: ${error.message}`)
  }

  // ...and the same text in a band slot compiles with no diagnostic and one
  // unsupported-input warning. The evaluated `min` still lands at 0.4, so the
  // call was reached and only the band value was discarded.
  for (const body of [
    'afterimageCourt(bass: audio(band: exquisiteGarbage, min: 0.4)).write(o0)',
    'afterimageCourt(bass: audio(band: audioBand.bogusName, min: 0.4)).write(o0)',
    'let audioBand = 9\nafterimageCourt(bass: audio(band: audioBand.low, min: 0.4)).write(o0)',
    'let low = 0.5\nafterimageCourt(bass: audio(band: low, min: 0.4)).write(o0)',
    'let midiMode = 9\nnoise(scaleX: midi(channel: 1, mode: midiMode.noteChange)).write(o0)',
  ]) {
    const { plan, params, warnings } = run(body, body.startsWith('let midiMode') ? 'search synth' : undefined)
    assert.deepEqual(plan.diagnostics, [], body)
    assertSingleWarning(warnings, body)
    if (!body.startsWith('let midiMode')) assert.equal(params.bass, 0.4, body)
  }
})

test('bound names audio and midi still call the functions they name', () => {
  const bare = run('let audio = 0.44\nafterimageCourt(bass: audio).write(o0)')
  assert.equal(bare.params.bass, 0.44)
  assert.deepEqual(bare.warnings, [])

  const called = run('let audio = 0.44\nafterimageCourt(bass: audio(band: audioBand.low, min: 0.3)).write(o0)')
  assert.deepEqual(called.plan.diagnostics, [])
  assert.equal(called.params.bass, 0.3)
  assertSingleWarning(called.warnings, 'audio() call')

  const midiCalled = run('let midi = 0.44\nnoise(scaleX: midi(channel: 1, mode: 2)).write(o0)', 'search synth')
  assert.deepEqual(midiCalled.plan.diagnostics, [])
  assert.equal(midiCalled.params.scaleX, 75)
  assertSingleWarning(midiCalled.warnings, 'midi() call')
})

test('S013: a random call written in _seed: is refused on use() and on elements', () => {
  const part = 'part p {\n  noise()\n}\n'
  // `search`/`seed` are lines 1-2, so a part body is 3-5 and use() is line 6.
  const assertS013 = (body, loc) => {
    const error = failure(body, 'search synth')
    assert.ok(error, `${body}: expected S013`)
    assert.equal(error.code, 'S013', `${body}: ${error.message}`)
    assert.equal(error.message, `<dsl>:${loc}: A random call cannot set _seed: it must be a literal`, body)
  }
  assertS013(`${part}use(p, _seed: randInt(1, 5)).write(o0)`, '6:1')
  assertS013('noise(_seed: randInt(1, 5)).write(o0)', '3:1')
  assertS013('noise(_seed: 1 + randInt(1, 5)).write(o0)', '3:1')
  assertS013(`${part}use(p, _seed: pick(1, 2)).write(o0)`, '6:1')
  // A random nested inside an audio()/midi() field of the seed still counts.
  assertS013('noise(_seed: audio(band: randInt(0, 1))).write(o0)', '3:1')
  assertS013('noise(_seed: audio(band: 1, min: rand(0.1, 0.2))).write(o0)', '3:1')
  assertS013('noise(_seed: midi(channel: 1, mode: randInt(0, 1))).write(o0)', '3:1')
  assertS013(`${part}use(p, _seed: midi(channel: 1, mode: randInt(0, 1))).write(o0)`, '6:1')

  // A literal seed still compiles, so the refusals above are about the value.
  assert.deepEqual(run(`${part}use(p, _seed: 5).write(o0)`).plan.diagnostics, [])
})

test('S013 fires before the binding: a shadowed random name in _seed: is still S013', () => {
  // `randInt`/`pick` are let-bound, so the same call outside `_seed:` is S012
  // (call on a variable); inside `_seed:` the written call is refused first.
  for (const body of [
    'let randInt = 5\nnoise(_seed: randInt(1, 5)).write(o0)',
    'part p {\n  noise()\n}\nlet pick = 2\nuse(p, _seed: pick(1, 2)).write(o0)',
  ]) {
    const error = failure(body, 'search synth')
    assert.ok(error, `${body}: expected S013`)
    assert.equal(error.code, 'S013', `${body}: ${error.message}`)
    assert.ok(error.message.endsWith(': A random call cannot set _seed: it must be a literal'), error.message)
  }
  // Without `_seed:`, the same let-bound call is the S012 refusal, which shows
  // the guard above is the seed check rather than the call-on-a-variable check.
  const outside = failure('let randInt = 5\nnoise(scaleX: randInt(1, 5)).write(o0)', 'search synth')
  assert.equal(outside.code, 'S012', outside.message)
})

test('a random call inside any _seed: expression shape is refused', () => {
  // Every node type the value walk knows about, one call each, so a shape the
  // walk stopped descending into would compile instead of refusing.
  for (const body of [
    'noise(_seed: [randInt(1, 2)]).write(o0)',
    'noise(_seed: [audio(band: [rand(0.1)])]).write(o0)',
    'noise(_seed: -randInt(1, 2)).write(o0)',
    'noise(_seed: pick(1, 2)).write(o0)',
    'noise(_seed: randColor()).write(o0)',
    'noise(_seed: noise(scaleX: randInt(0, 1))).write(o0)',
  ]) {
    const error = failure(body, 'search synth')
    assert.ok(error, `${body}: expected S013`)
    assert.equal(error.code, 'S013', `${body}: ${error.message}`)
  }

  // A written call in a shadowed slot is still refused before the binding.
  const part = 'part p {\n  noise()\n}\n'
  const last = failure(`${part}use(p, _seed: 5, _seed: 1 + randInt(1, 2)).write(o0)`, 'search synth')
  assert.equal(last.code, 'S013', last.message)
  // Only the seed argument keeps a value, so the literal one compiles.
  assert.deepEqual(run(`${part}use(p, _seed: 5, _seed: 6).write(o0)`, 'search synth').plan.diagnostics, [])
})

test('a random call in _skip is refused on elements but not on reads', () => {
  const refused = failure('noise(_skip: randInt(0, 1)).write(o0)', 'search synth')
  assert.equal(refused.code, 'S013', refused.message)
  assert.ok(refused.message.endsWith(': A random call cannot set _skip'), refused.message)
  assert.equal(failure('noise(_skip: true, _skip: randInt(0, 1)).write(o0)', 'search synth').code, 'S013')
  assert.equal(failure('part p {\n  noise(_skip: randInt(0, 1))\n}\nuse(p).write(o0)', 'search synth').code, 'S013')
  // The last `_skip:` wins, so a random one written first is not read.
  assert.deepEqual(run('noise(_skip: randInt(0, 1), _skip: true).write(o0)', 'search synth').plan.diagnostics, [])
  // Reads check the flag before expanding and keep it, so a random there is
  // silently dropped rather than refused.
  const read = run('noise().write(o0)\nread(o0, _skip: randInt(0, 1))', 'search synth')
  assert.deepEqual(read.plan.diagnostics, [])
  assert.equal(read.plan.chains[1].steps[0]._skip, undefined, 'a random _skip on a read is dropped')
  assert.equal(run('noise().write(o0)\nread(o0, _skip: true)', 'search synth').plan.chains[1].steps[0]._skip, true)
})

test('a folded _seed keeps the u32 bounds and rejects non-finite arithmetic', () => {
  for (const [body, seed] of [
    ['noise(_seed: 4294967295.0).write(o0)', 4294967295],
    ['noise(_seed: 4294967295 / 1).write(o0)', 4294967295],
    ['noise(_seed: 0.0 * 4294967296).write(o0)', 0],
    ['noise(_seed: (2 + 3) * 2.0).write(o0)', 10],
    ['noise(_seed: -(-5)).write(o0)', 5],
  ]) {
    const step = run(body, 'search synth').plan.chains[0].steps[0]
    assert.equal(step._seed, seed, body)
  }
  // Non-finite and fractional results are S012, not a silently coerced seed.
  for (const value of ['0 / 0', '1 / 0', '-1 / 0']) {
    const error = failure(`noise(_seed: ${value}).write(o0)`, 'search synth')
    assert.equal(error.code, 'S012', `${value}: ${error.message}`)
  }
})

test('automation calls keep their positional and keyword-only boundaries', () => {
  // The last positional the call fills compiles; one more is refused, and the
  // message names the keyword-only fields instead of dropping the argument.
  assert.deepEqual(run('noise(scaleX: audio(1, 2, 3)).write(o0)', 'search synth').plan.diagnostics, [])
  assert.deepEqual(run('noise(scaleX: midi(1, 2, 3, 4, 5)).write(o0)', 'search synth').plan.diagnostics, [])
  for (const [body, message] of [
    ['noise(scaleX: audio(1, 2, 3, 4)).write(o0)', `<dsl>:3:15: audio() channel, name and id are keyword-only`],
    ['noise(scaleX: audio(min: 0.2, 1, 2, 3)).write(o0)', `<dsl>:3:15: audio() has an excess positional argument`],
    ['noise(scaleX: midi(1, 2, 3, 4, 5, 6)).write(o0)', `<dsl>:3:15: midi() name, id, cc, nrpn, zone and members are keyword-only`],
    ['noise(scaleX: midi(channel: 1, 2, 3, 4, 5, 6)).write(o0)', `<dsl>:3:15: midi() has an excess positional argument`],
    ['noise(scaleX: audio(name: "dev")).write(o0)', `<dsl>:3:15: audio() requires 'band' argument`],
    ['noise(scaleX: audio(name: 5, channel: 1, band: 1)).write(o0)', `<dsl>:3:15: audio() 'name' requires a quoted string`],
    ['noise(scaleX: midi(channel: 1, zone: 2)).write(o0)', `<dsl>:3:15: midi() 'channel' and 'zone' are mutually exclusive`],
  ]) {
    const error = failure(body, 'search synth')
    assert.ok(error, `${body}: expected a refusal`)
    assert.equal(error.message, message, body)
  }
})

test('S013 is specific to a written call: a let-bound seed is S012', () => {
  for (const [label, body, loc] of [
    ['let holding a random call', 'let s = randInt(1, 5)\nnoise(_seed: s).write(o0)', '4:1'],
    ['let holding a literal', 'let s = 5\nnoise(_seed: s).write(o0)', '4:1'],
    ['use() with a let-bound seed', 'part p {\n  noise()\n}\nlet s = 4\nuse(p, _seed: s).write(o0)', '7:1'],
    ['_seed out of u32 range', 'noise(_seed: 4294967296).write(o0)', '3:1'],
  ]) {
    const error = failure(body, 'search synth')
    assert.ok(error, `${label}: expected S012`)
    assert.equal(error.code, 'S012', `${label}: ${error.message}`)
    assert.equal(error.message, `<dsl>:${loc}: _seed must be a whole number from 0 to 4294967295`, label)
  }
})
