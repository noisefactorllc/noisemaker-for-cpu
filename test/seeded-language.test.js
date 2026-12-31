// The seed directive and the random constructs, as upstream's language reads
// them: where they may appear, what they refuse, and that a program without
// them compiles as before.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { parseDsl } from '../src/dsl/parser.js'
import { compileDsl } from '../src/dsl/compiler.js'
import { drawU32, pickIndex, randFrom, randIntFrom } from '../src/dsl/draws.js'
import { createDefaultRegistry, kernelFactories, kernels } from '../src/effects/catalog.js'
import { EffectDefinition } from '../src/effects/definition.js'
import { EffectRegistry } from '../src/effects/registry.js'
import { CpuRenderer } from '../src/runtime/renderer.js'

const registry = await createDefaultRegistry()
const compile = (source, options) => compileDsl(source, registry, options)
const noiseParams = (compiled, chain = 0) => compiled.chains[chain].steps[0].params

test('the seed directive sets the program seed after search', () => {
  assert.equal(parseDsl('search synth\nseed 4294967295\nnoise().write(o0)').seed.value, 4294967295)
  assert.equal(parseDsl('search synth\nseed 0;\nnoise().write(o0)').seed.value, 0)
  assert.equal(parseDsl('search synth\nnoise().write(o0)').seed, null)
})

test('the seed directive refuses a second directive, a bad value and a late position', () => {
  for (const [source, message] of [
    ['search synth\nseed 1\nseed 2\nnoise().write(o0)', /Only one seed directive/],
    ['search synth\nseed 4294967296\nnoise().write(o0)', /whole number from 0 to 4294967295/],
    ['search synth\nseed 1.5\nnoise().write(o0)', /whole number from 0 to 4294967295/],
    ['search synth\nseed -1\nnoise().write(o0)', /whole number from 0 to 4294967295/],
    ['search synth\nseed\nnoise().write(o0)', /whole number from 0 to 4294967295/],
    ['search synth\nnoise().write(o0)\nseed 3', /must appear before other statements/],
    ['seed 3\nnoise().write(o0)', /must follow the search directive/],
  ]) {
    assert.throws(() => parseDsl(source), message, source)
  }
})

// A seed of 0 is a seed: `drawContext` keeps it and only an absent directive
// drops inheritance, so a range-end directive or `_seed:` must reach the draws
// as itself rather than be read as "no seed".
test('a seed directive of 0 or 4294967295 reaches the draws as itself', () => {
  for (const seed of [0, 4294967295]) {
    const draws = []
    compile(`search synth\nseed ${seed}\nnoise().write(o0)`, { onDraw: (draw) => draws.push(draw.seed) })
    assert.deepEqual(draws, [seed])
  }
})

// A `_seed:` scope is a value too, so 0 opens a scope and seeds the body from
// 0 while the call it is written on still draws from the program seed 11.
test('a part use with _seed: 0 seeds its body from 0, not from the program seed', () => {
  const use = (arg) => {
    const draws = []
    compile(`search synth\nseed 11\npart p {\n  noise()\n}\nnoise().use(p${arg}).write(o0)`,
      { onDraw: (draw) => draws.push(draw.seed) })
    return draws
  }
  assert.deepEqual(use(''), [11, 11])
  assert.deepEqual(use(', _seed: 0'), [11, 0])
})

test('seed stays an ordinary name everywhere else', () => {
  const compiled = compile('search synth\nlet seed = 7\nnoise(seed: seed).write(o0)')
  assert.equal(noiseParams(compiled).seed, 7)
})

test('the same source and seed draw the same values, and another seed draws others', () => {
  const source = (seed) => `search synth\nseed ${seed}\nnoise(scaleX: rand(1, 100), octaves: randInt(1, 8)).write(o0)`
  assert.deepEqual(noiseParams(compile(source(7))), noiseParams(compile(source(7))))
  assert.notDeepEqual(noiseParams(compile(source(7))), noiseParams(compile(source(8))))
})

test('a program without a seed directive keeps every effect seed as written or its default', () => {
  const compiled = compile('search synth\nnoise().write(o0)\nnoise(seed: 9).write(o1)')
  assert.equal(noiseParams(compiled, 0).seed, registry.resolve('noise', ['synth']).params.seed.default)
  assert.equal(noiseParams(compiled, 1).seed, 9)
})

// The render-level seed supplies omitted effect seeds, but an inherited seed
// (from a seed directive or a `_seed:` scope) or an explicit argument is a DSL
// value: GAP-109.
test('an inherited or explicit effect seed survives the render-level seed override', () => {
  const render = (source, seed = 1) => {
    const renderer = new CpuRenderer({ registry: createDefaultRegistry(), kernels, kernelFactories })
    return Buffer.from(renderer.render(source, { width: 32, height: 32, time: 0, seed }).toRgba8())
  }
  const directive = 'search synth\nseed 5\nnoise(speed: 1).write(o0)\nrender(o0)'
  const scoped = 'search synth\nnoise(_seed: 5, speed: 1).write(o0)\nrender(o0)'
  const explicit84 = 'search synth\nnoise(speed: 1, seed: 84).write(o0)\nrender(o0)'
  const explicit61 = 'search synth\nnoise(speed: 1, seed: 61).write(o0)\nrender(o0)'
  assert.equal(noiseParams(compile(directive)).seed, 84)
  assert.equal(noiseParams(compile(scoped)).seed, 61)
  assert.deepEqual(render(directive), render(explicit84))
  assert.deepEqual(render(scoped), render(explicit61))
  assert.notDeepEqual(render(directive), render(scoped))

  // Without a directive or `_seed:`, an omitted effect seed still takes the render seed.
  const plain = 'search synth\nnoise(speed: 1).write(o0)\nrender(o0)'
  assert.deepEqual(render(plain, 11), render('search synth\nnoise(speed: 1, seed: 11).write(o0)\nrender(o0)', 11))

  // A seed written as an effect argument still wins over both.
  const explicit = 'search synth\nseed 5\nnoise(speed: 1, seed: 7).write(o0)\nrender(o0)'
  assert.deepEqual(render(explicit, 11), render('search synth\nnoise(speed: 1, seed: 7).write(o0)\nrender(o0)', 11))
})

test('a program without random constructs draws nothing and compiles as before', () => {
  const draws = []
  const source = 'search synth, filter\nlet s = 4\nlet n = noise(scaleX: 3)\nn(scaleY: s).tint(alpha: 0.5).write(o0)\nrender(o0)'
  const compiled = compile(source, { onDraw: (draw) => draws.push(draw) })
  assert.deepEqual(draws, [])
  assert.deepEqual(compiled.chains.map((chain) => chain.steps.map((step) => step.kind === 'effect' ? { id: step.definition.id, params: step.params } : step.kind)),
    [[{ id: 'synth/noise', params: { ...defaults('noise', 'synth'), scaleX: 3, scaleY: 4 } },
      { id: 'filter/tint', params: { ...defaults('tint', 'filter'), alpha: 0.5 } }, 'write']])
})

function defaults(name, namespace) {
  const definition = registry.resolve(name, [namespace])
  return Object.fromEntries(definition.paramNames.map((param) => [param, definition.params[param].default]))
}

test('random calls refuse bad arguments', () => {
  for (const [value, message] of [
    ['rand(1)', /requires both bounds or neither/],
    ['randInt(1)', /requires exactly 2 arguments/],
    ['randInt(1.5, 3)', /whole-number bounds/],
    ['rand(1, 2, 3)', /takes at most 2 arguments/],
    ['rand(lo: 1)', /has no argument 'lo'/],
    ['rand(1, min: 2)', /'min' is passed twice/],
    ['pick()', /needs at least one value/],
    ['pick(1, k: 2)', /pick\(\) has no argument 'k'/],
    ['chance(2) * 1', /probability must be between 0 and 1/],
    ['rand(1, 9, seed: 4294967296)', /seed:\) must be a whole number/],
    ['choices(noise, type)', /Wrap it in pick\(\)/],
    ['pick(choices(noise, nothing))', /has no parameter named 'nothing'/],
    ['pick(choices(noise, scaleX))', /has no choices/],
    ['pick(choices(missing, type))', /unknown effect 'missing'/],
  ]) {
    assert.throws(() => compile(`search synth\nseed 1\nnoise(scaleX: ${value}).write(o0)`), message, value)
  }
})

test('an effect held by a let cannot hold a random call yet, as upstream refuses it', () => {
  assert.throws(() => compile('search synth\nseed 1\nlet n = noise(scaleX: rand(1, 9))\nn().write(o0)'),
    /Random calls in an effect held by a let are not supported yet: 'n'/)
})

test('a random function that a let names is a variable there, not a call', () => {
  assert.throws(() => compile('search synth\nseed 3\nlet rand = 4\nnoise(scaleX: rand(1, 9)).write(o0)'), /'rand' is a variable here and cannot be called/)
  assert.throws(() => compile('search synth\nseed 3\nlet choices = 4\nnoise(type: pick(choices(noise, type))).write(o0)'), /'choices' is a variable here and cannot be called/)
})

test('a random call in an effect passed as a value inside a let that holds an effect is refused too', () => {
  assert.throws(() => compile('search synth, mixer\nseed 3\nlet b = blendMode(tex: noise(scaleX: rand(1, 9)))\nsolid().b().write(o0)'),
    /Random calls in an effect held by a let are not supported yet: 'b'/)
})

test('calling a chosen effect keeps the draw key of its texture argument', () => {
  const draws = []
  compile('search synth, mixer\nseed 3\nlet v = pick(blendMode(tex: noise()), blendMode(tex: solid()))\nsolid().v().write(o0)',
    { onDraw: (draw) => draws.push(draw) })
  assert.deepEqual(draws, [
    { seed: 3, key: 'let:v', u: 832950976 },
    { seed: 3, key: 'mixer.blendMode@blendMode/tex/e:synth.noise/seed/inherit', u: 748853130 },
  ])
})

test('midi() and audio() refuse the arguments upstream refuses, random ones included', () => {
  for (const [value, message] of [
    ['midi(1, 0, 0, 1, 1, rand(1, 2))', /keyword-only/],
    ['audio(0, 0, 1, rand(1, 2))', /keyword-only/],
    ['midi(rand(0, 1), 2, 3, 4, 5, channel: 1)', /excess positional argument/],
    ['midi(1, foo: rand(0, 1))', /unknown parameter 'foo'/],
    ['midi(1, name: rand(1, 3))', /'name' requires a quoted string/],
    ['midi(1, name: "")', /'name' must not be empty/],
    ['midi(1, id: "y", min: rand(0, 1))', /'id' requires readable 'name'/],
    ['midi(mode: rand(0, 1))', /requires 'channel' or 'zone' argument/],
    ['midi(1, zone: 2, min: rand(0, 1))', /'channel' and 'zone' are mutually exclusive/],
    ['midi(1, members: 3)', /'members' requires 'zone'/],
    ['audio(min: rand(0, 1))', /requires 'band' argument/],
    ['audio(0, name: "x", min: rand(0, 1))', /requires both 'name' and 'channel'/],
  ]) {
    // Checked where it is written, whether the let is read or not.
    assert.throws(() => compile(`search synth\nseed 5\nlet m = ${value}\nnoise().write(o0)`), message, value)
    assert.throws(() => compile(`search synth\nseed 5\nnoise(scaleX: ${value}).write(o0)`), message, value)
  }
})

test('an _id: must be an identifier string, and a let carrying one may be used once', () => {
  for (const [source, message] of [
    ['noise(_id: "bad name").write(o0)', /_id: takes a string literal/],
    ['noise(_id: "a", _id: 5).write(o0)', /_id: takes a string literal/],
    ['let a = noise(_id: "x")\na().write(o0)\na().write(o1)', /_id: "x" is in a 'let' value used more than once/],
  ]) {
    assert.throws(() => compile(`search synth\nseed 5\n${source}`), message, source)
  }
})

test('an id shared through lets, nested values or a chosen chain is refused when used twice, and _seed: takes literals only', () => {
  for (const [source, message] of [
    ['let a = blendMode(tex: noise(_id: "x"))\nsolid().a(_id: "p").write(o0)\nsolid().a(_id: "q").write(o1)', /_id: "x" is in a 'let' value used more than once/],
    ['let a = noise(_id: "x")\nlet b = a()\nb().write(o0)\na().write(o1)', /_id: "x" is in a 'let' value used more than once/],
    ['let v = pick(noise(_id: "x"), noise(_id: "y"))\nsolid().blendMode(tex: v).write(o0)\nsolid().blendMode(tex: v).write(o1)', /is in a 'let' value used more than once/],
    ['let n = 3\nnoise(_seed: n).write(o0)', /_seed must be a whole number/],
  ]) {
    assert.throws(() => compile(`search synth, mixer\nseed 3\n${source}`), message, source)
  }
})

test('an id is taken each time an element compiles with it, through lets, values and chosen chains', () => {
  for (const source of [
    'let b = noise(_id: "x")\nlet a = blendMode(tex: b())\nsolid().a().write(o0)\nsolid().a().write(o1)',
    'let b = noise(_id: "x")\nlet c = blendMode(tex: b())\nlet a = c()\nsolid().a().write(o0)\nsolid().c().write(o1)',
    'let p = noise(_id: "x")\nlet v = pick(p(), p())\nsolid().blendMode(tex: v).write(o0)\np().write(o1)',
    'let p = noise(_id: "x")\nlet v = pick(p(), p())\nsolid().blendMode(tex: v).write(o0)\nsolid().blendMode(tex: v).write(o1)',
    'let v = pick(noise(_id: "x"), noise(_id: "x"))\nlet a = blendMode(tex: v)\nsolid().a().write(o0)\nsolid().blendMode(tex: v).write(o1)',
    'let v = pick(noise(_id: "x"), noise(_id: "y"))\nlet w = v\nw().write(o0)\nsolid().blendMode(tex: v).write(o1)',
  ]) {
    assert.throws(() => compile(`search synth, mixer\nseed 3\n${source}`), /is in a 'let' value used more than once/, source)
  }
})

test('parts refuse what upstream refuses', () => {
  for (const [source, message] of [
    ['part p {\n  .tint(_id: "t")\n}\nnoise().use(p).write(o0)', /an _id: inside a part needs an _id: on every use of that part/],
    ['noise().use(p).write(o0)', /No part named 'p'/],
    ['noise().use(p).write(o0)\npart p {\n  .tint()\n}\nnoise().write(o1)', /used before it is declared/],
    ['part p {\n  .tint()\n}\nnoise().use(p, a: 1).write(o0)', /part 'p' has no let 'a'/],
    ['part p {\n  .use(p)\n}\nnoise().use(p).write(o0)', /part nesting is circular/],
    ['part p {\n  .tint()\n}\nuse(p)', /part 'p' continues a chain; use it in a chain/],
    ['part p {\n  .tint()\n}\npart p {\n  .tint()\n}\nnoise().write(o0)', /part 'p' is declared twice/],
    ['maybe(2) {\n  noise().write(o0)\n}', /the probability must be a number between 0 and 1/],
  ]) {
    assert.throws(() => compile(`search synth, filter\nseed 3\n${source}`), message, source)
  }
})

test('part and use refusals that follow upstream after review', () => {
  for (const [source, message] of [
    ['part q {\n  noise(scaleX: rand(1, 9)).write(o0)\n}\npart p {\n  use(q)\n}\nuse(p)', /part 'p' continues a chain; use it in a chain/],
    ['let t = tint(_id: "t")\npart p {\n  .t()\n}\nnoise().use(p).write(o0)', /an _id: inside a part needs an _id: on every use of that part/],
    ['part p {\n  .tint().write(o0)\n}\nnoise().use(p)', /Chain must have explicit write\(\)/],
    ['noise().maybe(1) { .write(o0) }', /Chain must have explicit write\(\)/],
  ]) {
    assert.throws(() => compile(`search synth, filter\nseed 3\n${source}`), message, source)
  }
})

test('chain fragments and chain lets are refused as upstream refuses them', () => {
  for (const [source, message] of [
    ['part p {\n  .noise(scaleX: rand(1, 9)).write(o0)\n}\nuse(p)', /part 'p' continues a chain; use it in a chain/],
    ['let t = noise(scaleX: rand(1, 9)).tint()\nnoise().write(o0)', /Random calls in an effect held by a let are not supported yet: 't'/],
    ['let t = noise(scaleX: t).tint()\nnoise().write(o0)', /Automation cycle detected: t -> t/],
    ['let t = read(o1).tint(alpha: rand(0, 1))\nnoise().write(o0)', /Random calls in an effect held by a let are not supported yet: 't'/],
  ]) {
    assert.throws(() => compile(`search synth, filter, mixer\nseed 3\n${source}`), message, source)
  }
})

test('a compound effect let supplies a texture with its own draw key', () => {
  const draws = []
  compile('search synth, filter, mixer\nseed 3\nlet t = noise().tint()\nnoise().blendMode(tex: t).write(o0)',
    { onDraw: (draw) => draws.push(draw) })
  assert.deepEqual(draws, [
    { seed: 3, key: 'synth.noise@noise_2/seed/inherit', u: 1816131536 },
    { seed: 3, key: 'let:t/synth.noise@noise_1/seed/inherit', u: 3288666147 },
  ])
})

const directTextureChainCases = [
  ['a part use', 'part p { .tint() }\nlet t = noise().use(p)\nsolid().blendMode(tex: t).write(o0)'],
  ['a copied part use', 'part p { .tint() }\nlet t = noise().use(p)\nlet u = t\nsolid().blendMode(tex: u).write(o0)'],
  ['a subchain', 'let t = noise().subchain() { .tint() }\nsolid().blendMode(tex: t).write(o0)'],
  ['a use override with a part use', 'part p { .tint() }\npart q {\n  let e = 1\n  solid().blendMode(tex: e).write(o0)\n}\nuse(q, e: noise().use(p))'],
]
for (const [name, body] of directTextureChainCases) {
  test(`a direct texture chain rejects ${name}`, () => {
    assert.throws(() => compile(`search synth, filter, mixer\nseed 3\n${body}\nrender(o0)`),
      { code: 'S001', message: /Chain for argument 'blendTex' in blendMode\(\) may contain only effect calls/ })
  })
}

test('a chain let that names itself in vecN() is a cycle', () => {
  for (const source of [
    'let t = noise().tint(color: vec3(t, 1, 1))\nnoise().write(o0)',
    'let a = 0.5\nlet a = read(o1).tint(color: vec3(a, 1, 1))\nnoise().write(o0)',
  ]) {
    assert.throws(() => compile(`search synth, filter, mixer\nseed 3\n${source}`), /Automation cycle detected/, source)
  }
})

test('a program with control flow compiles and draws, and is not rendered, as upstream runs none yet', async () => {
  const { CpuRenderer } = await import('../src/runtime/renderer.js')
  const { kernels, kernelFactories } = await import('../src/effects/catalog.js')
  const renderer = new CpuRenderer({ registry, kernels, kernelFactories })
  const draws = []
  const source = 'search synth\nseed 5\nif (chance(0.5)) {\n  noise(scaleX: rand(1, 9)).write(o0)\n}\nnoise().write(o1)\nrender(o1)'
  assert.deepEqual(compile(source, { onDraw: (draw) => draws.push(draw.key) }).controlFlow, ['if'])
  assert.ok(draws.includes('if_1/cond0') && draws.includes('if_1/b0/synth.noise@noise_1/scaleX'))
  for (const [program, keyword] of [[source, 'if'], ['search synth\nnoise().write(o0)\nbreak', 'break'], ['search synth\nnoise().write(o0)\nreturn', 'return']]) {
    assert.throws(() => renderer.render(program, { width: 4, height: 4 }), new RegExp(`The runtime does not yet execute control flow \\('${keyword}'\\)`))
  }
  const rendered = renderer.render('search synth\nseed 5\nmaybe(1) {\n  noise().write(o0)\n}\nrender(o0)', { width: 4, height: 4 })
  assert.ok(rendered)
})

test('control flow refuses what upstream refuses', () => {
  for (const [source, message] of [
    ['noise().write(o0)\nif (foo) {\n  noise().write(o1)\n}\nrender(o0)', /Variable used before assignment: 'foo'/],
    ['noise().write(o0)\nif (x) {\n  noise().write(o1)\n}\nlet x = 1\nrender(o0)', /Variable used before assignment: 'x'/],
    ['part p {\n  break\n}\nuse(p)\nnoise().write(o0)\nrender(o0)', /part 'p' continues a chain; use it in a chain/],
    ['part p {\n  return\n}\nuse(p)\nnoise().write(o0)\nrender(o0)', /part 'p' continues a chain; use it in a chain/],
    ['let break = 2\nnoise().write(o0)', /Expected binding name after let/],
  ]) {
    assert.throws(() => compile(`search synth\nseed 5\n${source}`), message, source)
  }
})

test('a condition or return value refuses boolean arithmetic and a let read before it is written, at any depth', () => {
  for (const [source, message] of [
    ['noise().write(o0)\nreturn true + 1\nrender(o0)', /Expected number/],
    ['noise().write(o0)\nif (noise(scaleX: x)) {\n  noise().write(o1)\n}\nlet x = 1\nrender(o0)', /Variable used before assignment: 'x'/],
    ['noise().write(o0)\nreturn noise(scaleX: x)\nlet x = 1\nrender(o0)', /Variable used before assignment: 'x'/],
  ]) {
    assert.throws(() => compile(`search synth\nseed 5\n${source}`), message, source)
  }
})

test('arithmetic in a condition or return value takes numbers or deferred operands, as upstream parses it', () => {
  for (const [source, message] of [
    ['noise().write(o0)\nif (foo + 1) {\n  noise().write(o1)\n}\nrender(o0)', /Expected number/],
    ['noise().write(o0)\nreturn [foo + 1]\nrender(o0)', /Expected number/],
    ['noise().write(o0)\nreturn -true\nrender(o0)', /Expected number/],
    ['noise().write(o0)\nreturn s5x\nrender(o0)', /Expect '\('/],
    ['noise().write(o0)\nreturn foo.search\nrender(o0)', /Expected enum member/],
  ]) {
    assert.throws(() => compile(`search synth\nseed 5\n${source}`), message, source)
  }
})

test('constant operations fold, unary plus does nothing, and split references are refused, as upstream parses them', () => {
  for (const [source, message] of [
    ['noise().write(o0)\nreturn [1 + 2 + true]\nrender(o0)', /Expected number/],
    ['noise().write(o0)\nreturn [-1 + true]\nrender(o0)', /Expected number/],
    ['noise().write(o0)\nreturn o0x\nrender(o0)', /Expect '\('/],
    ['noise().write(o0)\nreturn foo.s5x\nrender(o0)', /Expect '\('/],
    ['noise().write(o0)\nreturn s5.foo\nrender(o0)', /Expected identifier/],
    ['noise().write(o0)\nif (foo.o1) {\n  noise().write(o1)\n}\nrender(o0)', /Unknown enum path: 'foo.o1'/],
  ]) {
    assert.throws(() => compile(`search synth\nseed 5\n${source}`), message, source)
  }
  assert.ok(compile('search synth\nseed 5\nnoise().write(o0)\nreturn +true\nif (+true) {\n  noise().write(o1)\n}\nrender(o0)'))
})

test('a unary plus is checked as the value it wraps, as upstream drops it', () => {
  for (const [source, message] of [
    ['noise().write(o0)\nreturn 1 + +true\nrender(o0)', /Expected number/],
    ['noise().write(o0)\nreturn -+true\nrender(o0)', /Expected number/],
    ['noise().write(o0)\nif (+foo) {\n  noise().write(o1)\n}\nrender(o0)', /Variable used before assignment: 'foo'/],
    ['noise().write(o0)\nif (true) {\n  noise().write(o1)\n} elif (+bar) {\n  noise().write(o2)\n}\nrender(o0)', /Variable used before assignment: 'bar'/],
  ]) {
    assert.throws(() => compile(`search synth\nseed 5\n${source}`), message, source)
  }
})

test('a random let refuses declaration-time self-references and indirect cycles even when unused', () => {
  for (const [source, cycle] of [
    ['let a = pick(noise(scaleX: a), solid())\nnoise().write(o0)\nrender(o0)', 'a -> a'],
    ['let a = pick(noise(scaleX: a).tint(), solid())\nnoise().write(o0)\nrender(o0)', 'a -> a'],
    ['let a = pick(solid(), noise(scaleX: a))\nnoise().write(o0)\nrender(o0)', 'a -> a'],
    ['let a = 3\nlet a = pick(noise(scaleX: a), solid())\nnoise().write(o0)\nrender(o0)', 'a -> a'],
    ['let a = randInt(1, 3)\nlet a = pick(noise(octaves: a), solid())\nnoise().write(o0)\nrender(o0)', 'a -> a'],
    ['let a = pick(noise().tint(color: vec3(a, 1, 1)), solid())\nnoise().write(o0)\nrender(o0)', 'a -> a'],
    ['let a = pick(noise(scaleX: osc(min: a)), solid())\nnoise().write(o0)\nrender(o0)', 'a -> a'],
    ['let a = pick(noise(scaleX: midi(1, min: a)), solid())\nnoise().write(o0)\nrender(o0)', 'a -> a'],
    ['let a = pick(noise(scaleX: audio(a, band: 0)), solid())\nnoise().write(o0)\nrender(o0)', 'a -> a'],
    ['let a = pick(noise(scaleX: rand(1, a)), solid())\nnoise().write(o0)\nrender(o0)', 'a -> a'],
    ['let a = pick(noise(scaleX: pick(a, 2)), solid())\nnoise().write(o0)\nrender(o0)', 'a -> a'],
    ['let x = noise\nlet a = pick(x(scaleX: a), solid())\nnoise().write(o0)\nrender(o0)', 'a -> a'],
    ['let b = noise(scaleX: a)\nlet a = pick(b, solid())\nnoise().write(o0)\nrender(o0)', 'a -> b -> a'],
    ['let b = noise(scaleX: a)\nlet a = pick(solid().blendMode(tex: b), solid())\nnoise().write(o0)\nrender(o0)', 'a -> b -> a'],
  ]) {
    assert.throws(
      () => compile(`search synth, filter, mixer\nseed 3\n${source}`),
      (error) => error.code === 'S001' && error.message.includes(`Automation cycle detected: ${cycle}`),
      source,
    )
  }

  for (const [source, expectedDraws] of [
    ['let a = pick(noise(scaleX: 3), solid())\nnoise().write(o0)\nrender(o0)', 2],
    ['let a = pick(noise(scaleX: 3).tint(), solid())\nnoise().write(o0)\nrender(o0)', 2],
    ['let a = pick(noise(scaleX: a, scaleX: 3), solid())\nnoise().write(o0)\nrender(o0)', 2],
    ['let a = pick(noise().tint(color: [a, 1, 1]), solid())\nnoise().write(o0)\nrender(o0)', 2],
    ['let b = blendMode(tex: noise(scaleX: a))\nlet a = pick(solid().b(), solid())\nnoise().write(o0)\nrender(o0)', 2],
    ['let b = randInt(1, 3)\nlet a = pick(noise(octaves: b), solid())\nnoise().write(o0)\nrender(o0)', 3],
  ]) {
    const draws = []
    assert.ok(compile(`search synth, filter, mixer\nseed 3\n${source}`, { onDraw: (draw) => draws.push(draw) }), source)
    assert.equal(draws.length, expectedDraws, source)
  }
})

test('unary plus on a non-numeric random call compiles as its operand', () => {
  const withPlus = []
  const withoutPlus = []
  compile('search synth, filter\nseed 3\nnoise().write(o0)\nif (+chance(0.5)) {\n  noise().write(o1)\n}\nrender(o0)', { onDraw: (draw) => withPlus.push(draw) })
  compile('search synth, filter\nseed 3\nnoise().write(o0)\nif (chance(0.5)) {\n  noise().write(o1)\n}\nrender(o0)', { onDraw: (draw) => withoutPlus.push(draw) })
  assert.equal(withPlus.length, 3)
  assert.deepEqual(withPlus, withoutPlus)

  const letWithPlus = []
  const letWithoutPlus = []
  compile('search synth, filter\nseed 3\nlet c = +chance(0.5)\nnoise().write(o0)\nif (c) {\n  noise().write(o1)\n}\nrender(o0)', { onDraw: (draw) => letWithPlus.push(draw) })
  compile('search synth, filter\nseed 3\nlet c = chance(0.5)\nnoise().write(o0)\nif (c) {\n  noise().write(o1)\n}\nrender(o0)', { onDraw: (draw) => letWithoutPlus.push(draw) })
  assert.deepEqual(letWithPlus, letWithoutPlus)
})

for (const [name, body] of [
  ['chance in a condition', 'noise().write(o0)\nif (-chance(0.5)) {\n  noise().write(o1)\n}'],
  ['chance in a let', 'let c = -chance(0.5)\nnoise().write(o0)'],
  ['an effect pick in a let', 'let c = -pick(noise(), solid())\nnoise().write(o0)'],
]) {
  test(`unary minus on ${name} reports S012`, () => {
    assert.throws(
      () => compile(`search synth, filter, mixer\nseed 3\n${body}\nrender(o0)`),
      { code: 'S012', message: /: '-' requires a numeric argument$/ },
    )
  })
}

test('arithmetic refuses let names and non-numeric non-deferred operands in every value position, while literal and deferred random arithmetic compile', () => {
  for (const source of [
    'let n = 2\nnoise(scaleX: n + 1).write(o0)\nrender(o0)',
    'let n = 2\nlet m = n + 1\nnoise(scaleX: m).write(o0)\nrender(o0)',
    'let n = 2\nnoise(scaleX: -n).write(o0)\nrender(o0)',
    'let n = rand(1, 9)\nnoise(scaleX: n + 1).write(o0)\nrender(o0)',
    'let n = 2\nnoise().write(o0)\nreturn vec2(n + 1, 2)\nrender(o0)',
    'noise(scaleX: true + 1).write(o0)\nrender(o0)',
  ]) {
    assert.throws(() => compile(`search synth, filter\nseed 3\n${source}`), /Expected number/, source)
  }

  for (const source of [
    'noise(scaleX: 2 + 1).write(o0)\nrender(o0)',
    'let m = 2 * 3 - 1\nnoise(scaleX: m).write(o0)\nrender(o0)',
    'noise(scaleX: rand(1, 9) + 1).write(o0)\nrender(o0)',
    'let n = 2\nnoise(scaleX: rand(1, 9) + n).write(o0)\nrender(o0)',
    'let x = -rand(1, 5)\nnoise().write(o0)\nrender(o0)',
    'noise(scaleX: -rand(-9, -1)).write(o0)\nrender(o0)',
  ]) {
    assert.ok(compile(`search synth, filter\nseed 3\n${source}`), source)
  }
})

test('if and elif conditions resolve enum paths directly and through bindings against registered and standard enums', () => {
  for (const [source, path] of [
    ['noise().write(o0)\nif (foo.bar) {\n  noise(scaleX: rand(1, 9)).write(o1)\n}\nrender(o0)', 'foo.bar'],
    ['let x = foo.o1\nnoise().write(o0)\nif (x) {\n  noise().write(o1)\n}\nrender(o0)', 'foo.o1'],
    ['let x = foo.bar\nnoise().write(o0)\nif (x) {\n  noise().write(o1)\n}\nrender(o0)', 'foo.bar'],
    ['let y = foo.bar\nlet x = y\nnoise().write(o0)\nif (x) {\n  noise().write(o1)\n}\nrender(o0)', 'foo.bar'],
    ['noise().write(o0)\nif (true) {\n  noise().write(o1)\n} elif (foo.bar) {\n  noise().write(o2)\n}\nrender(o0)', 'foo.bar'],
    ['noise().write(o0)\nif (+foo.bar) {\n  noise().write(o1)\n}\nrender(o0)', 'foo.bar'],
    ['noise().write(o0)\nif (synth.noise.colorMode.nope) {\n  noise().write(o1)\n}\nrender(o0)', 'synth.noise.colorMode.nope'],
    ['noise().write(o0)\nif (filter.palette.index.afterimage) {\n  noise().write(o1)\n}\nrender(o0)', 'filter.palette.index.afterimage'],
    ['noise().write(o0)\nif (oscKind.nope) {\n  noise().write(o1)\n}\nrender(o0)', 'oscKind.nope'],
    ['noise().write(o0)\nif (oscKind.toString) {\n  noise().write(o1)\n}\nrender(o0)', 'oscKind.toString'],
    ['noise().write(o0)\nif (toString.foo) {\n  noise().write(o1)\n}\nrender(o0)', 'toString.foo'],
    ['let m = 1\nnoise().write(o0)\nif (m.rgb) {\n  noise().write(o1)\n}\nrender(o0)', 'm.rgb'],
    ['let x = synth.noise\nnoise().write(o0)\nif (x.colorMode.nope) {\n  noise().write(o1)\n}\nrender(o0)', 'x.colorMode.nope'],
    ['let x = pick(foo.bar, foo.baz)\nnoise().write(o0)\nif (x) {\n  noise().write(o1)\n}\nrender(o0)', 'foo.bar'],
    ['noise().write(o0)\nif (pick(foo.bar, foo.baz)) {\n  noise().write(o1)\n}\nrender(o0)', 'foo.baz'],
  ]) {
    assert.throws(
      () => compile(`search synth, filter\nseed 3\n${source}`),
      (error) => error.code === 'S001' && error.message.includes(`Unknown enum path: '${path}'`),
      source,
    )
  }

  for (const source of [
    'noise().write(o0)\nif (synth.noise.colorMode.rgb) {\n  noise().write(o1)\n}\nrender(o0)',
    'let c = synth.noise.colorMode.rgb\nnoise().write(o0)\nif (c) {\n  noise().write(o1)\n}\nrender(o0)',
    'let m = synth.noise.colorMode\nnoise().write(o0)\nif (m.rgb) {\n  noise().write(o1)\n}\nrender(o0)',
    'let n = synth.noise\nnoise().write(o0)\nif (n.colorMode.rgb) {\n  noise().write(o1)\n}\nrender(o0)',
    'noise().write(o0)\nif (oscKind.sine) {\n  noise().write(o1)\n}\nrender(o0)',
    'noise().write(o0)\nif (channel.r) {\n  noise().write(o1)\n}\nrender(o0)',
    'noise().write(o0)\nif (palette.afterimage) {\n  noise().write(o1)\n}\nrender(o0)',
    'let x = pick(synth.noise.colorMode.rgb, synth.noise.colorMode.mono)\nnoise().write(o0)\nif (x) {\n  noise().write(o1)\n}\nrender(o0)',
    'noise().write(o0)\nif (1) {\n  noise().write(o1)\n}\nrender(o0)',
    'let n = 1\nnoise().write(o0)\nif (n) {\n  noise().write(o1)\n}\nrender(o0)',
    'noise().write(o0)\nif (time) {\n  noise().write(o1)\n}\nrender(o0)',
    'noise().write(o0)\nreturn foo.bar\nrender(o0)',
  ]) {
    assert.ok(compile(`search synth, filter\nseed 3\n${source}`), source)
  }
})

test('a texture argument refuses a non-effect chain selected by a random let while preserving valid selections', () => {
  for (const [source, param, effect] of [
    [
      'search synth, filter, mixer\nseed 3\nlet t = read(o1).tint()\nlet v = pick(t, noise())\nnoise().write(o1)\nsolid().blendMode(tex: v).write(o0)\nrender(o0)',
      'blendTex',
      'blendMode',
    ],
    [
      'search synth, filter, mixer\nseed 3\nlet t = read(o1).tint()\nnoise().write(o1)\nsolid().blendMode(tex: t).write(o0)\nrender(o0)',
      'blendTex',
      'blendMode',
    ],
    [
      'search synth, filter, mixer\nseed 3\nlet v = pick(read(o1).tint(), noise())\nnoise().write(o1)\nsolid().blendMode(tex: v).write(o0)\nrender(o0)',
      'blendTex',
      'blendMode',
    ],
    [
      'search synth, filter, mixer\nseed 3\nlet t = read(o1).tint()\nlet v = pick(t, noise())\nnoise().write(o1)\nsolid().blendMode(v).write(o0)\nrender(o0)',
      'blendTex',
      'blendMode',
    ],
    [
      'search synth, filter, mixer\nseed 3\npart p {\n  let t = read(o1).tint()\n  let v = pick(t, noise())\n  solid().blendMode(tex: v).write(o0)\n}\nnoise().write(o1)\nuse(p)\nrender(o0)',
      'blendTex',
      'blendMode',
    ],
    [
      'search synth, filter, mixer\nseed 3\npart p { tint() }\nlet t = noise().use(p)\nlet v = pick(t, noise())\nsolid().blendMode(tex: v).write(o0)\nrender(o0)',
      'blendTex',
      'blendMode',
    ],
    [
      'search synth, filter, mixer\nseed 3\nlet t = noise().subchain() { .tint() }\nlet v = pick(t, noise())\nsolid().blendMode(tex: v).write(o0)\nrender(o0)',
      'blendTex',
      'blendMode',
    ],
    [
      'search synth, filter, points\nseed 3\nlet t = read(o1).tint()\nlet v = pick(t, noise())\nnoise().write(o1)\nsolid().dla(fieldTex: v).write(o0)\nrender(o0)',
      'heightTex',
      'dla',
    ],
  ]) {
    assert.throws(
      () => compile(source),
      (error) => error.code === 'S001' && error.message.includes(`Chain for argument '${param}' in ${effect}() may contain only effect calls`),
      source,
    )
  }

  for (const [source, expectedDraws] of [
    [
      'search synth, filter, mixer\nseed 3\nlet t = read(o1).tint()\nlet v = pick(noise(), t)\nnoise().write(o1)\nsolid().blendMode(tex: v).write(o0)\nrender(o0)',
      3,
    ],
    [
      'search synth, filter, mixer\nseed 3\nlet t = read(o1)\nlet v = pick(t, noise())\nnoise().write(o1)\nsolid().blendMode(tex: v).write(o0)\nrender(o0)',
      2,
    ],
  ]) {
    const draws = []
    assert.ok(compile(source, { onDraw: (draw) => draws.push(draw) }), source)
    assert.equal(draws.length, expectedDraws, source)
  }
})

test('ordinary calls accept mixed positional and named arguments and bind positionals to unclaimed slots', () => {
  const mixerDraws = []
  const mixer = compile('search synth, filter, mixer\nseed 3\nsolid().blendMode(noise(), mix: 0.5).write(o0)\nrender(o0)', { onDraw: (draw) => mixerDraws.push(draw) })
  const blendStep = mixer.chains[0].steps[1]
  assert.equal(blendStep.params.blendTex.kind, 'surface')
  assert.equal(blendStep.params.mix, 0.5)
  assert.equal(blendStep.inlineChains.length, 1)
  assert.equal(blendStep.inlineChains[0].chain.steps[0].definition.id, 'synth/noise')
  assert.deepEqual(mixerDraws, [{ seed: 3, key: 'mixer.blendMode@blendMode_1/tex/e:synth.noise/seed/inherit', u: 1702751371 }])

  const mixerReversedDraws = []
  const mixerReversed = compile('search synth, filter, mixer\nseed 3\nsolid().blendMode(mix: 0.5, noise()).write(o0)\nrender(o0)', { onDraw: (draw) => mixerReversedDraws.push(draw) })
  assert.equal(mixerReversed.chains[0].steps[1].params.mix, 0.5)
  assert.deepEqual(mixerReversedDraws, mixerDraws)

  for (const source of [
    'search synth, filter, mixer\nseed 3\nnoise(10, scaleY: 20).write(o0)\nrender(o0)',
    'search synth, filter, mixer\nseed 3\nnoise(scaleY: 20, 10).write(o0)\nrender(o0)',
  ]) {
    const draws = []
    const program = compile(source, { onDraw: (draw) => draws.push(draw) })
    const step = program.chains[0].steps[0]
    assert.equal(step.params.type, 10, source)
    assert.equal(step.params.scaleY, 20, source)
    assert.equal(step.params.scaleX, 75, source)
    assert.equal(step.params.seed, 12, source)
    assert.deepEqual(draws, [{ seed: 3, key: 'synth.noise@noise_1/seed/inherit', u: 221463811 }], source)
  }

  // Positionals shift past slots already claimed by keywords (left to right).
  const shifted = compile('search synth, filter, mixer\nseed 3\nnoise(type: 10, 4).write(o0)\nrender(o0)').chains[0].steps[0]
  assert.equal(shifted.params.type, 10)
  assert.equal(shifted.params.octaves, 4)
  assert.equal(shifted.params.scaleX, 75)

  const interleaved = compile('search synth, filter, mixer\nseed 3\nnoise(10, octaves: 4, 25).write(o0)\nrender(o0)').chains[0].steps[0]
  assert.equal(interleaved.params.type, 10)
  assert.equal(interleaved.params.octaves, 4)
  assert.equal(interleaved.params.scaleX, 25)

  // Random arguments in mixed calls draw under their bound parameter names.
  const randDraws = []
  const withRand = compile('search synth, filter, mixer\nseed 3\nnoise(type: 10, randInt(2, 6), scaleY: rand(10, 30)).write(o0)\nrender(o0)', { onDraw: (draw) => randDraws.push(draw) }).chains[0].steps[0]
  assert.equal(withRand.params.type, 10)
  assert.equal(withRand.params.scaleX, 75)
  assert.deepEqual(randDraws.map((d) => d.key), [
    'synth.noise@noise_1/octaves',
    'synth.noise@noise_1/scaleY',
    'synth.noise@noise_1/seed/inherit',
  ])

  // Mixed osc() fills unclaimed slots left to right.
  const oscMixed = compile('search synth, filter, mixer\nseed 3\nnoise(scaleX: osc(oscKind.tri, speed: 3, 0.2)).write(o0)\nrender(o0)').chains[0].steps[0].params.scaleX
  assert.equal(oscMixed.type, 'Oscillator')
  assert.equal(oscMixed.oscType, 1)
  assert.equal(oscMixed.min, 0.2)
  assert.equal(oscMixed.speed, 3)

  // Mixed call with explicit seed does not draw an inherited seed.
  const seededDraws = []
  const seededStep = compile('search synth, filter, mixer\nseed 3\nnoise(seed: 7, 12).write(o0)\nrender(o0)', { onDraw: (draw) => seededDraws.push(draw) }).chains[0].steps[0]
  assert.equal(seededStep.params.type, 12)
  assert.equal(seededStep.params.seed, 7)
  assert.deepEqual(seededDraws, [])

  // Partials with mixed arguments keep mixed slot shifting, while non-mixed merges keep index binding.
  const partialMixed = compile('search synth, filter, mixer\nseed 3\nlet p = noise(type: 10)\np(4, seed: 7).write(o0)\nrender(o0)').chains[0].steps[0]
  assert.equal(partialMixed.params.type, 10)
  assert.equal(partialMixed.params.octaves, 4)
  assert.equal(partialMixed.params.seed, 7)

  const partialDefMixed = compile('search synth, filter, mixer\nseed 3\nlet p = noise(type: 10, 4)\np(seed: 7).write(o0)\nrender(o0)').chains[0].steps[0]
  assert.equal(partialDefMixed.params.type, 10)
  assert.equal(partialDefMixed.params.octaves, 4)
  assert.equal(partialDefMixed.params.seed, 7)

  // Unknown named parameters in mixed calls are still refused.
  assert.throws(() => compile('search synth\nnoise(10, bogus: 1).write(o0)\nrender(o0)'), /Unknown parameter "bogus"/)
})

test('mixed calls with excess positional arguments fail with S009', () => {
  for (const [source, effect, count] of [
    ['solid(#ff0000, alpha: 0.5, 0.7).write(o0)', 'solid', 2],
    ['noise(1, 2, 75, 75, true, false, 300, 75, 25, 1, 99, 0, 1, seed: 3).write(o0)', 'noise', 13],
    ['let p = solid(alpha: 0.5)\np(#ff0000, 0.7, alpha: 0.5).write(o0)', 'solid', 2],
  ]) {
    assert.throws(
      () => compile(`search synth\nseed 3\n${source}\nrender(o0)`),
      (error) => error.code === 'S009' && error.message.includes(`Too many positional arguments for ${effect}(): '${effect}' takes ${count}`),
      source,
    )
  }
})

test('use(pick(..., seed: N)) honors call-level seed and rejects unknown keywords or shadowed pick', () => {
  const parts = 'part a {\n  posterize()\n}\npart b {\n  edge()\n}\n'
  for (const [seed, expectedEffect, expectedU] of [
    [42, 'filter/posterize', 1450778842],
    [3, 'filter/edge', 2790916323],
  ]) {
    const draws = []
    const pinned = compile(
      `search synth, filter\nseed 3\n${parts}noise().use(pick(a, b, seed: ${seed})).write(o0)\nrender(o0)`,
      { onDraw: (draw) => draws.push(draw) },
    )
    const pinDraw = draws.find((draw) => draw.key === 'pin')
    assert.ok(pinDraw, `expected pin draw record for use(pick(..., seed: ${seed}))`)
    assert.equal(pinDraw.seed, seed)
    assert.equal(pinDraw.u, expectedU)
    const filterStep = pinned.chains[0].steps.find((step) => step.kind === 'effect' && step.definition.id.startsWith('filter/'))
    assert.equal(filterStep.definition.id, expectedEffect)
  }

  // Unseeded control still draws under use@use_1/part
  const unseededDraws = []
  compile(
    `search synth, filter\nseed 3\n${parts}noise().use(pick(a, b)).write(o0)\nrender(o0)`,
    { onDraw: (draw) => unseededDraws.push(draw) },
  )
  assert.ok(unseededDraws.some((draw) => draw.key === 'use@use_1/part'))

  // Shadowed let pick rejects use(pick(...)) with S012
  assert.throws(
    () => compile(`search synth, filter\nseed 3\n${parts}let pick = 5\nnoise().use(pick(a, b)).write(o0)\nrender(o0)`),
    (error) => error.code === 'S012' && error.message.includes("'pick' is a variable here and cannot be called"),
  )

  // Unknown keyword on use(pick(...)) throws S012
  assert.throws(
    () => compile(`search synth, filter\nseed 3\n${parts}noise().use(pick(a, b, foo: 1)).write(o0)\nrender(o0)`),
    (error) => error.code === 'S012' && error.message.includes("pick() has no argument 'foo'"),
  )

  // Invalid call-level seed: on use(pick(...)) throws S012 / S013
  assert.throws(
    () => compile(`search synth, filter\nseed 3\n${parts}noise().use(pick(a, b, seed: -1)).write(o0)\nrender(o0)`),
    (error) => error.code === 'S012' && error.message.includes('pick(seed:) must be a whole number from 0 to 4294967295'),
  )
  assert.throws(
    () => compile(`search synth, filter\nseed 3\n${parts}noise().use(pick(a, b, seed: randInt(1, 5))).write(o0)\nrender(o0)`),
    (error) => error.code === 'S013' && error.message.includes('pick(seed:) must be a whole number from 0 to 4294967295'),
  )
})

test('random calls resolve let-bound seed: and take the last repeated seed: or keyword', () => {
  // Repeated seed: uses the last occurrence (matching pinned 9a33fc9c)
  const dupRand = compile('search synth\nseed 3\nnoise(scaleX: rand(1, 10, seed: 1, seed: 2)).write(o0)\nrender(o0)')
  assert.equal(dupRand.chains[0].steps[0].params.scaleX, 9.04602998495102)

  const dupPick = compile('search synth\nseed 3\nnoise(scaleX: pick(1, 2, 3, 4, 5, seed: 1, seed: 2)).write(o0)\nrender(o0)')
  assert.equal(dupPick.chains[0].steps[0].params.scaleX, 1)

  const dupSeedBadThenGood = compile('search synth\nseed 3\nnoise(scaleX: rand(1, 10, seed: -1, seed: 2)).write(o0)\nrender(o0)')
  assert.equal(dupSeedBadThenGood.chains[0].steps[0].params.scaleX, 9.04602998495102)

  // Repeated named keyword uses the last value, while positional + keyword still throws S012
  const dupMin = compile('search synth\nseed 3\nnoise(scaleX: rand(min: 1, max: 10, min: 5)).write(o0)\nrender(o0)')
  assert.equal(dupMin.chains[0].steps[0].params.scaleX, 6.089809536933899)

  assert.throws(
    () => compile('search synth\nseed 3\nnoise(scaleX: rand(1, min: 2)).write(o0)\nrender(o0)'),
    (error) => error.code === 'S012' && error.message.includes("'min' is passed twice to rand()"),
  )

  // let-bound integer seed: across all five random calls
  assert.equal(
    compile('search synth\nseed 3\nlet s = 5\nnoise(scaleX: rand(1, 10, seed: s)).write(o0)\nrender(o0)').chains[0].steps[0].params.scaleX,
    9.742365777492523,
  )
  assert.equal(
    compile('search synth\nseed 3\nlet s = 5\nnoise(octaves: randInt(1, 8, seed: s)).write(o0)\nrender(o0)').chains[0].steps[0].params.octaves,
    7,
  )
  assert.equal(
    compile('search synth\nseed 3\nlet s = 5\nnoise(scaleX: pick(1, 2, 3, 4, 5, seed: s)).write(o0)\nrender(o0)').chains[0].steps[0].params.scaleX,
    5,
  )
  assert.equal(
    compile('search synth\nseed 3\nlet s = 5\nnoise(ridges: chance(0.5, seed: s)).write(o0)\nrender(o0)').chains[0].steps[0].params.ridges,
    false,
  )
  assert.deepEqual(
    compile('search synth\nseed 3\nlet s = 5\nsolid(color: randColor(seed: s)).write(o0)\nrender(o0)').chains[0].steps[0].params.color,
    [0x7a / 255, 0x77 / 255, 0xaa / 255, 1],
  )

  // let-bound random draw (resolved at declaration) works in seed:
  assert.equal(
    compile('search synth\nseed 3\nlet s = randInt(1, 5)\nnoise(scaleX: rand(1, 10, seed: s)).write(o0)\nrender(o0)').chains[0].steps[0].params.scaleX,
    9.742365777492523,
  )

  // Direct random call in seed: still throws S013; non-integer let-bound seed: throws S012
  assert.throws(
    () => compile('search synth\nseed 3\nnoise(scaleX: rand(1, 10, seed: randInt(1, 5))).write(o0)\nrender(o0)'),
    (error) => error.code === 'S013' && error.message.includes('rand(seed:) must be a whole number from 0 to 4294967295'),
  )
  assert.throws(
    () => compile('search synth\nseed 3\nlet s = 1.5\nnoise(scaleX: rand(1, 10, seed: s)).write(o0)\nrender(o0)'),
    (error) => error.code === 'S012' && error.message.includes('rand(seed:) must be a whole number from 0 to 4294967295'),
  )
  assert.throws(
    () => compile('search synth\nseed 3\nnoise(scaleX: rand(1, 10, seed: bogus)).write(o0)\nrender(o0)'),
    (error) => error.code === 'S012' && error.message.includes('rand(seed:) must be a whole number from 0 to 4294967295'),
  )
})

test('osc() resolves oscType.* enum paths selected by pick()', () => {
  const picked = compile(
    'search synth\nseed 3\nnoise(scaleX: osc(type: pick(oscType.sine, oscType.linear), min: rand(0, 0.5))).write(o0)\nrender(o0)',
  ).chains[0].steps[0].params.scaleX
  assert.equal(picked.type, 'Oscillator')
  assert.equal(picked.oscType, 0)

  const pickedLinear = compile(
    'search synth\nseed 3\nnoise(scaleX: osc(type: pick(oscType.linear, oscType.sawtooth, seed: 42))).write(o0)\nrender(o0)',
  ).chains[0].steps[0].params.scaleX
  assert.equal(pickedLinear.type, 'Oscillator')
  assert.equal(pickedLinear.oscType, 1)
})

test('the construct and statement names are contextual: a let may take any of them', () => {
  for (const name of ['part', 'use', 'maybe', 'rand', 'randInt', 'pick', 'chance', 'choices', 'randColor']) {
    const compiled = compile(`search synth\nlet ${name} = 2\nnoise(scaleX: ${name}).write(o0)`)
    assert.equal(noiseParams(compiled).scaleX, 2, name)
  }
})

test('pick() flattens a choices() list and keeps a vector or an array as one candidate', () => {
  const sacredGeometry = registry.resolve('sacredGeometry', ['synth'])
  const geometryKey = 'synth.sacredGeometry@sacredGeometry_1/geometry'
  const names = Object.keys(sacredGeometry.params.geometry.choices)
  const listed = compile('search synth\nseed 3\nsacredGeometry(geometry: pick(choices(sacredGeometry, geometry), 2)).write(o0)')
  const candidates = [...names.map((name) => sacredGeometry.params.geometry.choices[name]), 2]
  assert.equal(
    listed.chains[0].steps[0].params.geometry,
    candidates[pickIndex(drawU32(3, geometryKey), names.length + 1)],
  )

  const colorKey = 'filter.tint@tint_1/color'
  for (const [source, values] of [
    ['pick(vec3(1, 0, 0), vec3(0, 1, 0))', [[1, 0, 0], [0, 1, 0]]],
    ['pick([1, 0, 0], [0, 0, 1])', [[1, 0, 0], [0, 0, 1]]],
  ]) {
    for (const seed of [1, 2, 3, 4]) {
      const compiled = compile(`search synth, filter\nseed ${seed}\nnoise().tint(color: ${source}).write(o0)`)
      assert.deepEqual(
        compiled.chains[0].steps[1].params.color.slice(0, 3),
        values[pickIndex(drawU32(seed, colorKey), 2)],
        `${source} seed ${seed}`,
      )
    }
  }
})

test('from() and import get no new meaning: from() picks a namespace in a part as outside it, and reaches no part', () => {
  const head = 'search synth, filter\nseed 3\n'
  const edge = 'part edgePass {\n  .tint(alpha: rand())\n}\n'
  const outside = compile('search filter, synth\nseed 3\nfrom(synth, noise(scaleX: rand(1, 9))).write(o0)')
  assert.equal(outside.chains[0].steps[0].params.scaleX, randFrom(drawU32(3, 'synth.noise@noise_1/scaleX'), 1, 9))
  const inPart = compile('search filter, synth\nseed 3\npart p {\n  from(synth, noise(scaleX: rand(1, 9))).write(o0)\n}\nuse(p)')
  assert.equal(inPart.chains[0].steps[0].params.scaleX, randFrom(drawU32(3, 'use@use_1/synth.noise@noise_1/scaleX'), 1, 9))
  assert.throws(() => compile(`${head}${edge}noise().use(from(synth, edgePass)).write(o0)`))
  assert.throws(() => compile(`${head}${edge}import edgePass\nnoise().write(o0)`))
  const named = compile(`${head}let import = 2\nnoise(scaleX: import).write(o0)`)
  assert.equal(noiseParams(named).scaleX, 2)
})

test('whole-program golden vectors in seeded-draws.json match every draw and drawn value', () => {
  const vectors = JSON.parse(readFileSync(new URL('./fixtures/seeded-draws.json', import.meta.url), 'utf8'))
  assert.ok(Array.isArray(vectors.programs) && vectors.programs.length >= 12)
  const keys = vectors.programs.flatMap((program) => program.draws.map((draw) => draw.key))
  for (const pattern of [/use@use_\d+\//, /\/part$/, /^part:gen\//, /use@g\//, /use@x\//, /maybe_\d+\/decide$/, /if_\d+\/cond\d+/, /if_\d+\/b\d+\//, /@noise_2'\//, /@pond\//, /\/seed\/inherit$/, /^pin$/]) {
    assert.ok(keys.some((key) => pattern.test(key)), `expected a key matching ${pattern}`)
  }

  const effectSteps = (compiled) => {
    const out = []
    const visit = (steps) => {
      for (const step of steps) {
        for (const inline of step.inlineChains ?? []) visit(inline.chain.steps)
        if (step.kind === 'effect') out.push(step)
      }
    }
    for (const chain of compiled.chains) visit(chain.steps)
    return out
  }

  for (const program of vectors.programs) {
    const draws = []
    const compiled = compile(program.dsl, { onDraw: (draw) => draws.push(draw) })
    assert.deepEqual(draws, program.draws, `${program.name}: draws`)
    for (const { seed, key, u } of program.draws) assert.equal(drawU32(seed, key), u, `${program.name}: ${key}`)
    if (compiled.controlFlow.length) continue
    const steps = effectSteps(compiled)
    assert.deepEqual(
      steps.map((step) => `${step.definition.namespace}.${step.definition.func}`),
      program.elements.map((element) => element.op),
      `${program.name}: ops`,
    )
    program.elements.forEach((element, index) => {
      for (const [param, expected] of Object.entries(element.values)) {
        assert.deepEqual(steps[index].params[param], expected, `${program.name}: ${element.op} #${index} ${param}`)
      }
    })
  }
})

test('seed, _seed, _id, range-change and rename edits change only their expected draws', () => {
  const runWith = (reg, body) => {
    const draws = new Map()
    const seen = new Map()
    const compiled = compileDsl(`search synth, filter, mixer\n${body}`, reg, {
      onDraw: ({ key, u }) => {
        const count = (seen.get(key) ?? 0) + 1
        seen.set(key, count)
        draws.set(count > 1 ? `${key}#${count}` : key, u)
      },
    })
    const steps = compiled.chains.flatMap((chain) => chain.steps.filter((step) => step.kind === 'effect'))
    return { draws, steps, arg: (index, name) => steps[index].params[name] }
  }
  const changed = (before, after) => {
    const keys = new Set([...before.draws.keys(), ...after.draws.keys()])
    return [...keys].filter((key) => before.draws.get(key) !== after.draws.get(key)).sort()
  }
  const cloneWithOverride = (override) => {
    const next = new EffectRegistry()
    for (const def of registry.list()) {
      if (def.id !== override.id) next.register(def)
    }
    next.register(override)
    return next
  }

  // Widening an effect's seed range preserves the draw u and maps it to a new seed.
  const noise = registry.resolve('noise', ['synth'])
  const { min, max } = noise.params.seed
  const beforeRange = runWith(registry, 'seed 3\nnoise().write(o0)')
  const u = beforeRange.draws.get('synth.noise@noise_1/seed/inherit')
  assert.equal(beforeRange.arg(0, 'seed'), randIntFrom(u, Math.ceil(min), Math.floor(max)))

  const widenedNoise = new EffectDefinition({
    namespace: noise.namespace,
    func: noise.func,
    kind: noise.kind,
    domain: noise.domain,
    name: noise.name,
    params: { ...noise.params, seed: { ...noise.params.seed, max: max + 1 } },
    passes: noise.passes,
    textures: noise.textures,
  })
  const afterRange = runWith(cloneWithOverride(widenedNoise), 'seed 3\nnoise().write(o0)')
  assert.deepEqual(changed(beforeRange, afterRange), [])
  assert.equal(afterRange.draws.get('synth.noise@noise_1/seed/inherit'), u)
  assert.equal(afterRange.arg(0, 'seed'), randIntFrom(u, Math.ceil(min), Math.floor(max) + 1))
  assert.notEqual(afterRange.arg(0, 'seed'), beforeRange.arg(0, 'seed'))

  // Renaming a parameter or an effect moves only its key and leaves unrelated draws unchanged.
  const tint = registry.resolve('tint', ['filter'])
  const beforeRename = runWith(registry, 'seed 3\nnoise().tint(alpha: rand()).write(o0)')
  assert.ok(beforeRename.draws.has('filter.tint@tint_1/alpha'))

  const renamedParams = {}
  for (const [key, spec] of Object.entries(tint.params)) {
    renamedParams[key === 'alpha' ? 'opacity' : key] = spec
  }
  const renamedParamTint = new EffectDefinition({
    namespace: tint.namespace,
    func: tint.func,
    kind: tint.kind,
    domain: tint.domain,
    name: tint.name,
    params: renamedParams,
    passes: tint.passes,
    textures: tint.textures,
  })
  const afterParam = runWith(cloneWithOverride(renamedParamTint), 'seed 3\nnoise().tint(opacity: rand()).write(o0)')
  assert.deepEqual(changed(beforeRename, afterParam), [
    'filter.tint@tint_1/alpha',
    'filter.tint@tint_1/opacity',
  ])
  assert.notEqual(afterParam.arg(1, 'opacity'), beforeRename.arg(1, 'alpha'))
  assert.equal(afterParam.arg(0, 'seed'), beforeRename.arg(0, 'seed'))

  const renamedEffect = new EffectDefinition({
    namespace: tint.namespace,
    func: 'wash',
    kind: tint.kind,
    domain: tint.domain,
    name: 'Wash',
    params: tint.params,
    passes: tint.passes,
    textures: tint.textures,
  })
  const washRegistry = new EffectRegistry(registry.list())
  washRegistry.register(renamedEffect)
  const afterEffect = runWith(washRegistry, 'seed 3\nnoise().wash(alpha: rand()).write(o0)')
  assert.deepEqual(changed(beforeRename, afterEffect), [
    'filter.tint@tint_1/alpha',
    'filter.wash@wash_1/alpha',
  ])
  assert.notEqual(afterEffect.arg(1, 'alpha'), beforeRename.arg(1, 'alpha'))
  assert.equal(afterEffect.arg(0, 'seed'), beforeRename.arg(0, 'seed'))

  // Adding an _id: equal to the occurrence name changes no draw; another _id: moves its scope.
  const idBase = runWith(registry, 'seed 3\nnoise(scaleX: rand(1, 9)).write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
  const idSame = runWith(registry, 'seed 3\nnoise(scaleX: rand(1, 9), _id: "noise_1").write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
  assert.deepEqual(changed(idBase, idSame), [])

  const idPond = runWith(registry, 'seed 3\nnoise(scaleX: rand(1, 9), _id: "pond").write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
  const idLake = runWith(registry, 'seed 3\nnoise(scaleX: rand(1, 9), _id: "lake").write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
  assert.deepEqual(changed(idPond, idLake), [
    'synth.noise@lake/scaleX',
    'synth.noise@lake/seed/inherit',
    'synth.noise@pond/scaleX',
    'synth.noise@pond/seed/inherit',
  ])
  const idTakes = runWith(registry, 'seed 3\nnoise(scaleX: rand(1, 9), _id: "noise_2").write(o0)\nnoise(scaleX: rand(1, 9)).write(o1)')
  assert.ok(idTakes.draws.has("synth.noise@noise_2'/scaleX"))
})

test('choices() excludes UI group header labels ending in :', () => {
  const noise = registry.get('synth', 'noise')
  const loopKey = 'synth.noise@noise_1/loopOffset'
  const selectable = Object.entries(noise.params.loopOffset.choices).filter(([name]) => !name.endsWith(':'))
  assert.ok(Object.keys(noise.params.loopOffset.choices).length > selectable.length, 'synth/noise.loopOffset has group headers')

  for (const seed of [0, 1, 6, 12, 26, 31]) {
    const compiled = compile(`search synth\nseed ${seed}\nnoise(loopOffset: pick(choices(noise, loopOffset))).write(o0)`)
    const expected = selectable[pickIndex(drawU32(seed, loopKey), selectable.length)][1]
    assert.equal(noiseParams(compiled).loopOffset, expected, `noise loopOffset value at seed ${seed}`)
  }

  const headerParamsTested = []
  for (const def of registry.list()) {
    const headerParams = Object.entries(def.params || {})
      .filter(([, spec]) => spec?.choices && Object.keys(spec.choices).some((key) => key.endsWith(':')))
    if (headerParams.length === 0) continue
    const is3d = def.namespace === 'synth3d'
    const isStarter = def.starter ?? (def.passes || []).every(
      (pass) => !Object.values(pass.inputs || {}).some((value) => value === 'inputTex' || value === 'inputTex3d'),
    )
    for (const [paramName, spec] of headerParams) {
      headerParamsTested.push(`${def.id}.${paramName}`)
      const items = Object.entries(spec.choices).filter(([key]) => !key.endsWith(':'))
      const qualified = `${def.namespace}.${def.func}`
      const origin = qualified === 'filter.kaleido' ? 'classicNoisedeck.kaleido' : qualified
      const target = `${origin}@${def.func}_1/${paramName}`
      for (const seed of [1, 4, 6, 13, 26]) {
        const chain = is3d
          ? `${def.func}(${paramName}: pick(choices(${qualified}, ${paramName}))).write3d(vol0, geo0)\nfrom(synth, solid()).write(o0)`
          : isStarter
            ? `${def.func}(${paramName}: pick(choices(${qualified}, ${paramName}))).write(o0)`
            : `from(synth, noise()).${def.func}(${paramName}: pick(choices(${qualified}, ${paramName}))).write(o0)`
        const compiled = compile(`search ${def.namespace}\nseed ${seed}\n${chain}`)
        const step = compiled.chains[0].steps[isStarter || is3d ? 0 : 1]
        const expected = items[pickIndex(drawU32(seed, target), items.length)][1]
        assert.equal(step.params[paramName], expected, `${def.namespace}/${def.func}.${paramName} seed ${seed}`)
      }
    }
  }
  assert.deepEqual(headerParamsTested.sort(), [
    'classicNoisedeck/effects.flip',
    'classicNoisedeck/shapeMixer.loopOffset',
    'filter/kaleido.loopOffset',
    'synth/noise.loopOffset',
    'synth/shape.loopAOffset',
    'synth/shape.loopBOffset',
    'synth3d/shape3d.loopAOffset',
    'synth3d/shape3d.loopBOffset',
  ])

  const headerOnlyEffect = new EffectDefinition({
    namespace: 'synth',
    func: 'headerOnly',
    kind: noise.kind,
    params: { mode: { type: 'int', default: 0, choices: { 'Group:': null } } },
    passes: noise.passes,
    textures: noise.textures,
  })
  const customRegistry = new EffectRegistry(registry.list())
  customRegistry.register(headerOnlyEffect)
  assert.throws(
    () => compileDsl('search synth\nseed 1\nheaderOnly(mode: pick(choices(headerOnly, mode))).write(o0)', customRegistry),
    /has no choices/,
  )
})

// A particle emitter's draw keys are scoped by its _id: (upstream names the
// occurrence after the id, so it numbers separately), while an inherited seed
// reaches the emitter's seed param the same way either way.
test('pointsEmit keeps inherited draws under its id, and an explicit seed wins', () => {
  const drawsFor = (body) => {
    const draws = []
    const compiled = compile(`search synth, render\nseed 7\n${body}\nrender(o0)`, { onDraw: (draw) => draws.push(draw) })
    return { draws, steps: compiled.chains[0].steps }
  }
  const unnamed = drawsFor('noise().pointsEmit().write(o0)')
  assert.deepEqual(unnamed.draws, [
    { seed: 7, key: 'synth.noise@noise_1/seed/inherit', u: 3207707207 },
    { seed: 7, key: 'render.pointsEmit@pointsEmit_1/seed/inherit', u: 4023436699 },
  ])
  assert.equal(unnamed.steps[0].params.seed, 8)
  assert.equal(unnamed.steps[1].params.seed, 93)
  const named = drawsFor('noise().pointsEmit(_id: "emit").write(o0)')
  assert.deepEqual(named.draws, [
    { seed: 7, key: 'synth.noise@noise_1/seed/inherit', u: 3207707207 },
    { seed: 7, key: 'render.pointsEmit@emit/seed/inherit', u: 1234289325 },
  ])
  assert.equal(named.steps[0].params.seed, 8)
  assert.equal(named.steps[1].params.seed, 39)
  const explicit = drawsFor('noise(seed: 5).pointsEmit(seed: 3, _id: "emit").write(o0)')
  assert.deepEqual(explicit.draws, [])
  assert.equal(explicit.steps[0].params.seed, 5)
  assert.equal(explicit.steps[1].params.seed, 3)
})
