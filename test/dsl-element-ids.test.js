import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { CpuRenderer } from '../src/runtime/renderer.js'
import { loadReferenceCompiler } from '../scripts/upstream/reference-compiler.js'

const registry = createDefaultRegistry()
const header = 'search synth, synth3d, filter, mixer, render\n'
const compile = (body) => compileDsl(header + body, registry)

test('authored ids stay on effect, subchain body, inline and I/O steps without becoming uniforms', () => {
  const plan = compile(`let n = noise(_id: "base_2", seed: 1)
n().subchain(id: "block") { .invert(_id: 'flip') }.write(o1, _id: "w")
read(o1, _id: "r").blendMode(blendTex: n(_id: "over")).write(o0)
read(_id: "again", surface: o1).write(o2)
noise3d().write3d(vol0, geo0, _id: "w3")
read3d(vol0, geo0, _id: "r3").render3d().write(o3)
read3d(_id: "named3", tex3d: vol0, geo: geo0).render3d().write(o4)`)
  assert.deepEqual(plan.chains.map(({ steps }) => steps.map(step => step._id)), [
    ['base_2', 'flip', 'w'], ['r', undefined, undefined], ['again', undefined],
    [undefined, 'w3'], ['r3', undefined, undefined], ['named3', undefined, undefined],
  ])
  const inline = plan.chains[1].steps[1].inlineChains[0].chain.steps[0]
  assert.equal(inline._id, 'over')
  for (const step of [inline, ...plan.chains.flatMap(chain => chain.steps)]) {
    if (step.kind !== 'effect') continue
    assert.ok(!Object.hasOwn(step.params, '_id'))
    assert.ok(!step.explicitParams.includes('_id'))
  }
})

// On the 2.x line upstream refuses an id that is not an identifier string
// (S001) and a let carrying an id used twice without ids of its own (S011).
test('an invalid id and a let id used twice are refused, without resolving the id or warning', (t) => {
  const warnings = []
  t.mock.method(console, 'warn', message => warnings.push(message))
  for (const value of ['5', '""', '"9a"', '"a-b"', '"_a"', 'alias', 'unregistered()']) {
    assert.throws(() => compile(`let alias = "valid"\nlet n = noise(_id: "base")\nn(_id: ${value}).write(o0)`),
      /_id: takes a string literal of letters, digits and '_' that starts with a letter/, value)
  }
  assert.throws(() => compile('let n = noise(_id: "base_2")\nn().write(o1)\nn().write(o5)'), /_id: "base_2" is in a 'let' value used more than once/)
  assert.deepEqual(warnings, [])
})

test('ids on a saved pipeline leave its rendered bytes unchanged', () => {
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const render = body => renderer.render(header + body, { width: 4, height: 4, seed: 1 }).toRgba8()
  const plain = 'noise(seed: 3).write(o1)\nread(o1).invert().write(o0)'
  const saved = 'noise(_id: "n", seed: 3).write(o1, _id: "w")\nread(_id: "r", tex: o1).invert(_id: "i").write(o0, _id: "w")'
  assert.deepEqual(render(saved), render(plain))
})

test('only the trailing id metadata may follow positional I/O targets', () => {
  for (const body of ['noise(1, _id: "n").write(o0)', 'noise(_id: "n", 1).write(o0)']) {
    const step = compile(body).chains[0].steps[0]
    assert.equal(step.params.type, 1, body)
    assert.equal(step._id, 'n', body)
  }
  for (const body of [
    'noise().write(o0,)', 'noise().write(surface: o0, _id: "x")', 'noise().write(o0, _id: "x",)',
    'noise().write(o0, other: "x")', 'noise().write(o0, _id: "x", other: "x")',
    'noise3d().write3d(vol0, geo0, other: "x")', 'read(o0, other: "x").write(o0)',
    'read3d(vol0, geo0, other: "x").render3d().write(o0)',
  ]) assert.throws(() => compile(body), { name: 'DslError' }, body)
})

// The catalog has no scalar r/g/b triple. A registered effect can declare one.
registry.register(new EffectDefinition({
  namespace: 'filter', func: 'rgbprobe', kind: 'filter',
  params: Object.fromEntries(['r', 'g', 'b', 'a', 'x'].map(name => [name, { type: 'float', default: 1 }])),
  passes: [{ kernel: 'filter/rgbprobe/main' }],
}))

test('a hex colour bound through let supplies r/g/b and preserves later positional indexes', () => {
  const r = 128 / 255, g = 64 / 255, b = 32 / 255
  for (const [binding, call, want] of [
    ['', 'rgbprobe(#804020)', [r, g, b, 1, 1]],
    ['', 'rgbprobe(#804020, r: 0.25)', [0.25, g, b, 1, 1]],
    ['let color = #804020', 'rgbprobe(color, 0.5, 0.6, 0.7)', [r, g, b, 0.7, 1]],
    ['let t = rgbprobe(#804020)', 't()', [r, g, b, 1, 1]],
    ['let t = rgbprobe(#804020)', 't(_skip: false)', [r, g, b, 1, 1]],
    ['let t = rgbprobe(#804020)', 't(g: 0.25)', [r, 0.25, b, 1, 1]],
    ['let t = rgbprobe(#804020)', 't(r: 0.25)', [0.25, g, b, 1, 1]],
    ['let t = rgbprobe(#804020, 0.5, 0.6, 0.7)', 't(_id: "t")', [r, g, b, 0.7, 1]],
    ['let t = rgbprobe(_id: "t")', 't(#804020)', [r, g, b, 1, 1]],
    ['let t = rgbprobe(r: 0.25)', 't(#804020, 0.5)', [0.25, 0.5, 1, 1, 1]],
    ['let t = rgbprobe(#804020)\nlet u = t(g: 0.25)', 'u(_id: "u")', [r, 0.25, b, 1, 1]],
    ['let t = rgbprobe(r: 0.25)\nlet u = t(#804020, 0.6)', 'u(_id: "u")', [0.25, 0.6, 1, 1, 1]],
    ['', 'rgbprobe(#804020, r: 0.25)', [0.25, g, b, 1, 1]],
    ['', 'rgbprobe(#804020, 0.5, g: 0.25)', [r, 0.25, b, 0.5, 1]],
    ['', 'rgbprobe(r: 0.25, #804020, 0.5)', [0.25, g, b, 0.5, 1]],
  ]) {
    const step = compile(`${binding}\nnoise().${call}.write(o0)`).chains[0].steps[1]
    assert.deepEqual(Object.values(step.params), want, call)
  }
  const arrayStep = compile('noise().rgbprobe([1, 0, 0]).write(o0)').chains[0].steps[1]
  assert.deepEqual(Object.values(arrayStep.params), [[1, 0, 0], 1, 1, 1, 1])
})

test('an invalid chain argument reports its parameter at the first element, including through a partial', () => {
  for (const [prefix, expr, suffix] of [
    ['noise().blendMode(blendTex: ', 'read(o1).invert()', ').write(o0)'],
    ['noise().blendMode(', 'read(o1).invert()', ').write(o0)'],
    ['noise().blendMode(blendTex: ', 'noise().subchain("s") { .invert() }', ').write(o0)'],
    ['let mix = blendMode(blendTex: ', 'read(o1).invert()', ')\nnoise().mix().write(o0)'],
    ['noise().blendMode(blendTex: ', 'read3d(vol0, geo0).render3d()', ').write(o0)'],
  ]) {
    const body = 'noise().write(o1)\n' + prefix + expr + suffix
    assert.throws(() => compile(body), error => {
      assert.equal(error.name, 'DslError')
      assert.equal(error.code, 'S001')
      assert.match(error.message, /Chain for argument 'blendTex' in blendMode\(\) may contain only effect calls/)
      assert.equal(error.line, 3)
      assert.equal(error.column, prefix.length + 1)
      return true
    })
  }
})

test('read and read3d keep skip and id metadata and still read the named textures', () => {
  const render = body => new CpuRenderer({ registry, kernels, kernelFactories })
    .render(header + body, { width: 4, height: 4, time: 0.25, seed: 1 }).toRgba8()
  for (const [source, plain] of [
    ['solid(color: #f80).write(o1)\nread(surface: o1, _skip: true, _id: "r").write(o0)',
      'solid(color: #f80).write(o0)'],
    ['noise3d(seed: 2, volumeSize: x16).write3d(vol0, geo0)\nread3d(_id: "r", _skip: true, tex3d: vol0, geo: geo0).render3d().write(o0)',
      'noise3d(seed: 2, volumeSize: x16).render3d().write(o0)'],
  ]) {
    const read = compile(source).chains[1].steps[0]
    assert.equal(read._id, 'r')
    assert.equal(read._skip, true)
    const expected = render(plain)
    assert.ok(expected.some((byte, index) => index % 4 !== 3 && byte > 0))
    assert.deepEqual(render(source), expected)
  }
})

// On the current 2.x authority (31f2f5e5) a read passed as a value is not a
// chain element, so it takes no `_id:` (S001), even with valid metadata.
test('a bare read with id and skip metadata passed as a value is refused with S001', () => {
  assert.throws(() => compile('noise().blendMode(blendTex: read(_id: "r", tex: o1, _skip: true)).write(o0)'), {
    name: 'DslError',
    code: 'S001',
    message: /_id: names a chain element, and a 'read\(\)' or 'read3d\(\)' passed as a value is not one/,
  })
})

const RGB_REBINDINGS = [
  'let first = #f00\nlet color = first\nnoise().rgbprobe(color).write(o0)\nlet first = #0f0\nnoise().rgbprobe(color).write(o1)',
  'let color = #f00\nlet t = rgbprobe(color)\nlet color = #0f0\nnoise().t(_id: "x").write(o0)',
]

for (const [index, body] of RGB_REBINDINGS.entries()) {
  test(`a ${index === 0 ? 'value alias' : 'partial'} keeps the RGB colour at its declaration`, () => {
    for (const { steps } of compile(body).chains) {
      const { r, g, b } = steps[1].params
      assert.deepEqual([r, g, b], [1, 0, 0])
    }
  })
}

const nestedColor = expression => `let base = #f00
let t = blendMode(blendTex: ${expression})
let base = #0f0
noise().t(_id: "x").write(o0)`

test('a partial captures scalar RGB and color arguments inside its inline effect chain', () => {
  for (const expression of ['noise().rgbprobe(base)', 'solid(color: base)']) {
    const mix = compile(nestedColor(expression)).chains[0].steps[1]
    const { color, r, g, b } = mix.inlineChains[0].chain.steps.at(-1).params
    assert.deepEqual(color ?? [r, g, b], [1, 0, 0], expression)
  }
})

test('CPU and pinned upstream agree on declaration-time RGB values', { skip: !process.env.NM_REFERENCE_ROOT }, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  const { registerOp } = await import(pathToFileURL(join(process.env.NM_REFERENCE_ROOT, 'shaders/src/lang/ops.js')).href)
  const probe = registry.get('filter', 'rgbprobe')
  registerOp('filter.rgbprobe', { name: 'rgbprobe', args: probe.paramNames.map(name => ({ name, ...probe.params[name] })) })
  for (const body of RGB_REBINDINGS) {
    const result = reference.compile(header + body)
    assert.deepEqual(result.errors, [])
    const upstream = result.result.plans.map(plan => plan.chain.find(step => step.op === 'filter.rgbprobe').args)
    const cpu = compile(body).chains.map(chain => chain.steps[1].params)
    const channels = ({ r, g, b }) => [r, g, b]
    assert.deepEqual(cpu.map(channels), upstream.map(channels))
  }
  for (const [expression, op] of [['noise().rgbprobe(base)', 'filter.rgbprobe'], ['solid(color: base)', 'synth.solid']]) {
    const body = nestedColor(expression)
    const result = reference.compile(header + body)
    assert.deepEqual(result.errors, [])
    const upstream = result.result.plans[0].chain.find(step => step.op === op).args
    const cpu = compile(body).chains[0].steps[1].inlineChains[0].chain.steps.at(-1).params
    const rgb = ({ color, r, g, b }) => color ? color.slice(0, 3) : [r, g, b]
    assert.deepEqual(rgb(cpu), rgb(upstream), expression)
  }
})

test('a let-bound read chain reports the use parameter at the stored read', () => {
  assert.throws(() => compile('let layer = read(o1).invert()\nnoise().blendMode(blendTex: layer).write(o0)'), {
    name: 'DslError',
    code: 'S001',
    line: 2,
    column: 13,
    message: /Chain for argument 'blendTex' in blendMode\(\) may contain only effect calls/,
  })
})

// `_id:` on an I/O step is validated like an effect's: the same S001 at the
// call, and the accepted value stays on the read/write step.
test('an invalid id on write, write3d and read is refused with S001', () => {
  for (const body of [
    'noise().write(o0, _id: "9a")',
    'noise().write(o0, _id: "a-b")',
    'noise3d().write3d(vol0, geo0, _id: "a b").render3d().write(o0)',
    'read(o0, _id: "").invert().write(o0)',
    'read3d(vol0, geo0, _id: "_r").render3d().write(o0)',
  ]) {
    assert.throws(() => compile(body), {
      name: 'DslError',
      code: 'S001',
      message: /_id: takes a string literal of letters, digits and '_' that starts with a letter/,
    }, body)
  }
  assert.deepEqual(compile('noise().write(o0, _id: "out_1")').chains[0].steps[1]._id, 'out_1')
})

// A part's `_id:` names one element per instance, so each use compiles its own
// copy under that use's scope instead of colliding with the other instance.
test('a part body id keeps one element per use instance and one S010 each', () => {
  const plan = compile('part p {\n  noise(_id: "a").invert(_id: "a")\n}\nuse(p, _id: "u1").write(o0)\nuse(p, _id: "u2").write(o1)')
  assert.deepEqual(plan.chains.map(({ steps }) => steps.map(step => step._id)), [['a', 'a', undefined], ['a', 'a', undefined]])
  assert.deepEqual(plan.chains.map(({ steps }) => steps.map(step => step.idScope)), [['u1', 'u1', undefined], ['u2', 'u2', undefined]])
  assert.deepEqual(plan.diagnostics.map(({ code }) => code), ['S010', 'S010'])
})

test('upstream-saved element ids and let expressions recompile to the same pixels and ids', {
  skip: !process.env.NM_REFERENCE_ROOT,
}, async () => {
  const reference = await loadReferenceCompiler(process.env.NM_REFERENCE_ROOT)
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const render = source => renderer.render(source, { width: 4, height: 4, time: 0.25 }).toRgba8()
  for (const body of [
    'let t = blendMode(blendTex: solid(color: #ff0000), mix: 1 / 2)\nnoise().t().write(o0)',
    'let amount = 0.25\nlet t = blendMode(blendTex: solid(color: #ff0000).invert(), mix: amount)\nnoise().t().write(o0)',
    'noise(_id: "pond", octaves: 3).write(o1, _id: "w")\nread(o1, _id: "r").invert(_id: "flip").write(o0, _id: "out")',
    'noise(_id: "base").blendMode(blendTex: noise(_id: "over", octaves: 5)).write(o0)',
  ]) {
    const source = header + body + '\nrender(o0)'
    const saved = reference.unparse(source)
    assert.deepEqual(render(saved), render(source), saved)
    const ids = text => compileDsl(text, registry).chains.flatMap(({ steps }) => steps.flatMap(step => [
      step._id, ...(step.inlineChains ?? []).flatMap(({ chain }) => chain.steps.map(inner => inner._id)),
    ])).filter(id => id !== undefined)
    assert.deepEqual(ids(saved), ids(source), saved)
  }
})

// An `_id:` on an inline chain's element and on a subchain body element takes
// the enclosing use's scope, so each instance keys its state separately and no
// duplicate warning fires across instances (element-state-keys: `id_<idScope>/<id>`).
test('inline and subchain element ids take the enclosing use scope per instance', () => {
  const inline = compile('part p {\n  noise().blendMode(blendTex: noise(_id: "a")).write(o0)\n}\nuse(p, _id: "u1")\nuse(p, _id: "u2")')
  const inlineSteps = inline.chains.map(({ steps }) => steps[1].inlineChains[0].chain.steps[0])
  assert.deepEqual(inlineSteps.map(step => step.idScope), ['u1', 'u2'])
  assert.deepEqual(inlineSteps.map(step => step.stateKey), ['id_u1/a@synth.noise', 'id_u2/a@synth.noise'])
  assert.deepEqual(Object.keys(inline.elementKeys), ['u1/a', 'u2/a'])
  assert.deepEqual(inline.diagnostics, [])

  const subchain = compile('part p {\n  noise().subchain(id: "s") { .invert(_id: "i") }.write(o0)\n}\nuse(p, _id: "u1")\nuse(p, _id: "u2")')
  const bodySteps = subchain.chains.map(({ steps }) => steps.filter(step => step._id === 'i'))
  assert.deepEqual(bodySteps.map(([step]) => step.idScope), ['u1', 'u2'])
  assert.deepEqual(bodySteps.map(([step]) => step.stateKey), ['id_u1/i@filter.invert', 'id_u2/i@filter.invert'])
  assert.deepEqual(subchain.diagnostics, [])
})

// Two uses of one part with the same `_id:` do not share a scope: the second use
// takes the renamed key `use_2`, so its elements keep distinct identities.
test('repeated part uses with one explicit _id: still key each instance apart', () => {
  const plan = compile('part p {\n  noise(_id: "a")\n}\nuse(p, _id: "u1").write(o0)\nuse(p, _id: "u1").write(o1)')
  assert.deepEqual(plan.chains.map(({ steps }) => steps[0].idScope), ['u1', 'use_2'])
  assert.deepEqual(plan.chains.map(({ steps }) => steps[0].stateKey), ['id_u1/a@synth.noise', 'id_use_2/a@synth.noise'])
  assert.deepEqual(plan.diagnostics, [])
})

// Nested part uses join their scope names outermost first, so the innermost
// element of two outer instances keeps one identity per outer instance.
test('nested part scopes join outermost first and stay unique per outer use', () => {
  const plan = compile('part inner {\n  noise(_id: "a")\n}\npart outer {\n  use(inner, _id: "in1")\n}\nuse(outer, _id: "o1").write(o0)\nuse(outer, _id: "o2").write(o1)')
  assert.deepEqual(plan.chains.map(({ steps }) => steps[0].idScope), ['o1/in1', 'o2/in1'])
  assert.deepEqual(plan.chains.map(({ steps }) => steps[0].stateKey), ['id_o1/in1/a@synth.noise', 'id_o2/in1/a@synth.noise'])
  assert.deepEqual(Object.keys(plan.elementKeys), ['o1/in1/a', 'o2/in1/a'])
  assert.deepEqual(plan.diagnostics, [])
})

// A duplicate `_id:` (the S010 loser) does not become a state key: only the
// first compiled element of a (scope, id) group owns `id_<identity>@<op>`.
test('a duplicate id keeps its authored _id but claims no state key', () => {
  const plan = compile('noise(_id: "a").invert(_id: "a").write(o0)\nnoise(_id: "a").write(o1)')
  const [first, second] = plan.chains[0].steps
  assert.equal(first.stateKey, 'id_a@synth.noise')
  assert.equal(second.idDuplicate, true)
  assert.equal(second.stateKey, undefined)
  assert.equal(plan.chains[1].steps[0].idDuplicate, true)
  assert.equal(plan.chains[1].steps[0].stateKey, undefined)
  assert.deepEqual(Object.keys(plan.elementKeys), ['a'])
})

// GAP-085 boundary: an `_id:` on an I/O step (read/write/write3d) is not an
// element identity in the state-key sense — I/O steps carry no `idScope` and
// claim no `elementKeys` entry, unlike effect steps in the same chain.
test('I/O step ids claim no idScope and no elementKeys entry beside effect ids', () => {
  const plan = compile('noise(_id: "n").write(o1, _id: "w")\nread(o1, _id: "r").invert(_id: "i").write(o0, _id: "o")')
  assert.deepEqual(Object.keys(plan.elementKeys), ['n', 'i'])
  assert.deepEqual(plan.chains.map(({ steps }) => steps.map(step => step._id)),
    [['n', 'w'], ['r', 'i', 'o']])
  for (const step of plan.chains.flatMap(({ steps }) => steps)) {
    if (['read', 'write', 'read3d', 'write3d'].includes(step.kind)) {
      assert.equal(step.idScope, undefined, step.kind)
      assert.equal(step.stateKey, undefined, step.kind)
    }
  }
  assert.equal(plan.chains[0].steps[0].stateKey, 'id_n@synth.noise')
  assert.equal(plan.chains[1].steps[1].stateKey, 'id_i@filter.invert')
})

// GAP-085 boundary: an I/O step id inside a part body is excluded from the
// "every use needs an _id:" rule (S001), while an effect id in the same body
// still requires one — the same part body checked at both poles.
test('I/O step ids inside a part body skip the use-_id requirement that effect ids keep', () => {
  const ioOnly = compile('part p {\n  noise().write(o1, _id: "w")\n}\nuse(p)')
  assert.deepEqual(ioOnly.diagnostics, [])
  assert.deepEqual(ioOnly.chains[0].steps[1]._id, 'w')

  assert.throws(
    () => compile('part p {\n  noise(_id: "a").write(o1, _id: "w")\n}\nuse(p)'),
    (error) => error.code === 'S001' && error.message.endsWith(": an _id: inside a part needs an _id: on every use of that part: 'noise'"),
  )
})

// GAP-085 boundary: a repeated `_id:` on a use() keeps the last value, and the
// surviving name scopes the instance; a later use of that same id is renamed.
test('a repeated _id: on use() keeps the last value and scopes the instance', () => {
  const plan = compile('part p {\n  noise(_id: "a")\n}\nuse(p, _id: "x", _id: "y").write(o0)\nuse(p, _id: "y").write(o1)')
  assert.deepEqual(plan.chains.map(({ steps }) => steps[0].idScope), ['y', 'use_2'])
  assert.deepEqual(plan.chains.map(({ steps }) => steps[0].stateKey), ['id_y/a@synth.noise', 'id_use_2/a@synth.noise'])
  assert.deepEqual(plan.diagnostics, [])
})

// Every `_id:` on an effect step, in any scope, resolves to exactly one
// identity: `elementKeys[<scope>/]<id>` holds the same key the step reports in
// `stepStateKeys`, and a positional (unlabelled) step never borrows one.
test('each keyed step agrees with its elementKeys entry and its stepStateKeys slot', () => {
  for (const body of [
    'noise(_id: "a").invert().blur(_id: "b").write(o0)',
    'part p {\n  noise(_id: "a").invert(_id: "b")\n}\nuse(p, _id: "u1").write(o0)\nuse(p, _id: "u2").write(o1)',
    'noise(_id: "a").subchain(id: "s") { .invert(_id: "i") }.write(o0)',
    'maybe(0) {\n  noise(_id: "a").write(o0)\n}\nnoise().write(o1)',
  ]) {
    const plan = compile(body)
    for (const step of plan.chains.flatMap(({ steps }) => steps)) {
      if (step.kind !== 'effect' || step._id === undefined) continue
      if (step.idDuplicate) {
        assert.equal(step.stateKey, undefined, body)
        continue
      }
      const identity = step.idScope ? `${step.idScope}/${step._id}` : step._id
      const entry = plan.elementKeys?.[identity]
      assert.ok(entry, `${body}: ${identity}`)
      assert.equal(entry.key, step.stateKey, identity)
      assert.equal(entry.op, `${step.definition.namespace}.${step.definition.func}`, identity)
      assert.equal(plan.stepStateKeys[step.stepIndex].key, entry.key, identity)
      assert.equal(plan.stepStateKeys[step.stepIndex].op, entry.op, identity)
    }
    const keyed = plan.chains.flatMap(({ steps }) => steps)
      .filter(step => step.kind === 'effect' && step._id !== undefined && !step.idDuplicate)
    assert.equal(keyed.length, Object.keys(plan.elementKeys ?? {}).length, body)
  }
})
