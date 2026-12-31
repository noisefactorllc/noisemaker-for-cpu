// A saved call `let c = a()`, where `a` held a chain, is a partial with no
// element of its own. A later bare rebind of `a` must not hand the copy of `c`
// a new occurrence: `let d = c` reuses `c`'s unresolved callee draw, keyed
// `let:c/<op>@a_1/seed/inherit`.
import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = await createDefaultRegistry()

const program = (body) => `search synth, mixer
seed 7
${body}
render(o0)`

function compile(body) {
  const draws = []
  const compiled = compileDsl(program(body), registry, { onDraw: (draw) => draws.push(draw.key) })
  const noiseSeeds = compiled.chains.map((chain) => chain.steps
    .filter((step) => step.kind === 'effect' && step.definition.id === 'synth/noise')
    .map((step) => step.params.seed))
  const inlineSeeds = compiled.chains.map((chain) => chain.steps.flatMap((step) => (step.inlineChains ?? [])
    .flatMap((inline) => inline.chain.steps
      .filter((inner) => inner.definition?.id === 'synth/noise')
      .map((inner) => inner.params.seed))))
  return { compiled, draws, noiseSeeds, inlineSeeds }
}

const rebind = 'let a = noise().noise()\nlet c = a()\nlet a = noise\n'

test('a copy of a saved call reuses the unresolved callee draw', () => {
  const { noiseSeeds, draws } = compile(`${rebind}let d = c\nd().write(o0)`)
  assert.deepEqual(noiseSeeds, [[32]])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit'])
})

test('a copy of a copy draws the same seed', () => {
  const { noiseSeeds, draws } = compile(`${rebind}let d = c\nlet e = d\ne().write(o0)`)
  assert.deepEqual(noiseSeeds, [[32]])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit'])
})

// Nested saved calls: `c` is a copy of `a`'s saved call, so `d` reuses the
// draw `c` stamped, and the outer let's own key names it.
test('seed 7: a copy of a copy of a saved call renders 7', () => {
  const body = `let b = noise().noise()
let a = b()
let c = a()
let b = noise
let d = c
d().write(o0)`
  const { noiseSeeds } = compile(body)
  assert.deepEqual(noiseSeeds, [[7]])
})

test('seed 7: a saved call of a saved call renders 25', () => {
  const body = `let a = noise().noise()
let c = a()
let d = c()
let a = noise
let e = d
e().write(o0)`
  const { noiseSeeds } = compile(body)
  assert.deepEqual(noiseSeeds, [[25]])
})

test('seed 7: a labelled nested saved call renders 93', () => {
  const body = `let b = noise().noise()
let a = b()
let c = a(_id: "q")
let b = noise
let d = c
d().write(o0)`
  const { noiseSeeds } = compile(body)
  assert.deepEqual(noiseSeeds, [[93]])
})

// Card cases: the same seed-7 programs, written one after the other.
test('seed 7: a copy of a saved call renders 93, not 32', () => {
  const body = `let a = noise().noise()
let c = a(_id: "q")
let a = noise
let d = c
d().write(o0)`
  const { noiseSeeds, draws } = compile(body)
  assert.deepEqual(noiseSeeds, [[93]])
  // The stamp the card prescribes takes the written `_id:` first.
  assert.deepEqual(draws, ['let:c/synth.noise@q/seed/inherit'])
})

test('seed 7: a copy of a copy renders 32, not 65', () => {
  const body = `let a = noise().noise()
let c = a()
let d = c
let a = noise
let e = d
e().write(o0)`
  const { noiseSeeds, draws } = compile(body)
  assert.deepEqual(noiseSeeds, [[32]])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit'])
})

test('two copies writing different surfaces draw once each', () => {
  const body = `let a = noise().noise()
let c = a()
let a = noise
let d = c
let f = c
d().write(o0)
f().write(o1)`
  const { compiled, noiseSeeds, draws } = compile(body)
  assert.equal(compiled.chains.length, 2)
  assert.deepEqual(noiseSeeds, [[32], [32]])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit', 'let:c/synth.noise@a_1/seed/inherit'])
})

test('a saved call with its own argument reuses the callee draw', () => {
  const { noiseSeeds, draws } = compile('let a = noise().noise()\nlet c = a(octaves: 3)\nlet a = noise\nlet d = c\nd().write(o0)')
  assert.deepEqual(noiseSeeds, [[32]])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit'])
})

test('a copy passed as a texture argument keeps the callee draw', () => {
  const { noiseSeeds, inlineSeeds, draws } = compile(`${rebind}let d = c\nnoise().blendMode(blendTex: d).write(o0)`)
  assert.deepEqual(noiseSeeds, [[61]])
  assert.deepEqual(inlineSeeds, [[32]])
  assert.deepEqual(draws, ['synth.noise@noise_3/seed/inherit', 'let:c/synth.noise@a_1/seed/inherit'])
})

// The saved call is looked up again where the copy is written, so a rebind to
// a different generator draws that generator's element, still under the
// occurrence `a` stamped when the call was saved.
test('a copy follows a rebind to a different generator', () => {
  const { draws } = compile(`${rebind.replace('let a = noise\n', 'let a = cell\n')}let d = c\nd().write(o0)`)
  assert.deepEqual(draws, ['let:c/synth.cell@a_1/seed/inherit'])
})

// A copy of a copy takes its arguments from the copy it was written from, so
// its inline chain is the copy's, not the saved call's, and the let that holds
// it names the draw.
test('a copy of a copy passed as a texture argument keeps the copy\'s arguments', () => {
  const { noiseSeeds, inlineSeeds, draws } = compile(`${rebind}let d = c\nlet e = d(octaves: 2)\nnoise().blendMode(blendTex: e).write(o0)`)
  assert.deepEqual(noiseSeeds, [[61]])
  assert.deepEqual(inlineSeeds, [[52]])
  assert.deepEqual(draws, ['synth.noise@noise_3/seed/inherit', 'let:e/synth.noise@a_1/seed/inherit'])
})

// A rebind through another name still reaches the generator, and the copy keeps
// the occurrence stamped when the call was saved, so the draw key is unchanged.
test('a copy follows a rebind through an alias of the generator', () => {
  const { noiseSeeds, draws } = compile(`${rebind.replace('let a = noise\n', 'let b = noise\nlet a = b\n')}let d = c\nd().write(o0)`)
  assert.deepEqual(noiseSeeds, [[32]])
  assert.deepEqual(draws, ['let:c/synth.noise@a_1/seed/inherit'])
})

test('controls keep their own declaration paths', () => {
  // Rebinding with a call still takes a fresh occurrence.
  assert.deepEqual(compile('let a = noise().noise()\nlet c = a()\nlet a = noise()\nlet d = c\nd().write(o0)').noiseSeeds, [[60]])
  // The original let draws its own call.
  assert.deepEqual(compile('let a = noise()\nlet c = a()\nlet a = noise\nlet d = c\nd().write(o0)').noiseSeeds, [[83]])
  // A call of a bare effect rebind is the let's declared element.
  assert.deepEqual(compile('let a = noise\nlet d = a()\nd().write(o0)').noiseSeeds, [[50]])
  // A plain copy of an effect let keeps that effect's draw.
  assert.deepEqual(compile('let a = noise\nlet d = a\nd().write(o0)').noiseSeeds, [[8]])
})

test('calling the saved call or a copy of it stays S001', () => {
  for (const body of [`${rebind}c().write(o0)`, `${rebind}let d = c()\nd().write(o0)`]) {
    assert.throws(() => compile(body), (error) => error.code === 'S001')
  }
})

test('a labelled saved call counts once and copying a saved call takes no occurrence', () => {
  for (const first of ['a(_id: "q")', 'a()']) {
    for (const copy of ['', 'let x = b']) {
      const { noiseSeeds, draws } = compile(`let a = noise().noise()
let b = ${first}
${copy}
let c = a()
let a = noise
let d = c
d().write(o0)`)
      assert.deepEqual(noiseSeeds, [[66]])
      assert.deepEqual(draws, ['let:c/synth.noise@a_2/seed/inherit'])
    }
  }
})

// A copy written with its own arguments (`let d = c(octaves: 2)`) is a copy of
// the saved call: at a statement it draws the rebinding under `d`, reusing the
// occurrence `c` stamped, exactly as a no-argument copy does. Only the copy's
// options differ.
test('a copy with its own arguments draws the rebinding at a statement', () => {
  const { noiseSeeds, draws } = compile(`${rebind}let d = c(octaves: 2)\nd().write(o0)`)
  assert.deepEqual(noiseSeeds, [[25]])
  assert.deepEqual(draws, ['let:d/synth.noise@a_1/seed/inherit'])
})

test('a copy with arguments draws the same element at a statement and as a texture', () => {
  const { draws } = compile(`${rebind}let d = c(octaves: 2)
d().write(o0)
noise().blendMode(blendTex: d).write(o1)`)
  assert.deepEqual(draws, ['let:d/synth.noise@a_1/seed/inherit',
    'synth.noise@noise_3/seed/inherit', 'let:d/synth.noise@a_1/seed/inherit'])
})

test('two copies with different arguments keep their own let keys', () => {
  const { noiseSeeds, draws } = compile(`${rebind}let d = c(octaves: 2)
let e = c(octaves: 3)
d().write(o0)
e().write(o1)`)
  assert.deepEqual(noiseSeeds, [[25], [52]])
  assert.deepEqual(draws, ['let:d/synth.noise@a_1/seed/inherit', 'let:e/synth.noise@a_1/seed/inherit'])
})

// A copy is a let of this name, so its written arguments are held to the same
// rules as any other let's: a random call in one is S013 whether or not the
// callee was rebound, and whether the rebind is bare or a partial.
test('a copy with a random argument is S013 like any let that holds an effect', () => {
  const bare = 'let a = noise().noise()\nlet c = a()\nlet a = noise\n'
  const partial = 'let a = noise().noise()\nlet c = a()\nlet a = noise(octaves: 4)\n'
  for (const head of ['let a = noise().noise()\nlet c = a()\n', bare, partial]) {
    for (const arg of ['scaleX: rand(1,9)', 'octaves: rand(1,9)', 'colorMode: vec2(rand(1,9),1)']) {
      assert.throws(() => compile(`${head}let d = c(${arg})\nd().write(o0)`),
        (error) => error.code === 'S013', `${head.split('\n').length}:${arg}`)
    }
  }
  // The same argument on a let that holds the effect directly is S013 too.
  assert.throws(() => compile('let n = noise(scaleX: rand(1,9))\nn().write(o0)'),
    (error) => error.code === 'S013')
})

// A label written in the copy names the element it draws, exactly as it does on
// a let that copies a partial without a rebind in between.
test('a label in a copy names the element under either rebind', () => {
  for (const head of ['let a = noise().noise()\nlet c = a()\nlet a = noise\n',
    'let a = noise().noise()\nlet c = a()\nlet a = noise(octaves: 4)\n']) {
    const { draws } = compile(`${head}let d = c(octaves: 2, _id: "z")\nd().write(o0)`)
    assert.equal(draws[0], 'let:d/synth.noise@z/seed/inherit')
  }
  // A copy that writes no label keeps the occurrence the saved call stamped.
  const { draws } = compile(`${rebind}let d = c(octaves: 2)\nd().write(o0)`)
  assert.equal(draws[0], 'let:d/synth.noise@a_1/seed/inherit')
})

// A chain written in a copy's argument is counted where the copy is written, so
// the element after it takes the next occurrence — one later than beside a copy
// with a plain argument, in every rebind form.
test('an inline chain in a copy argument consumes the occurrence it draws', () => {
  const cases = [
    ['let a = noise().noise()\nlet c = a()\n', 'noise_3', 'noise_4'],
    ['let a = noise().noise()\nlet c = a()\nlet a = noise\n', 'noise_3', 'noise_4'],
    ['let a = noise().noise()\nlet c = a()\nlet a = noise(octaves: 4)\n', 'noise_4', 'noise_5'],
  ]
  for (const [head, plain, inline] of cases) {
    const after = (arg) => compile(`${head}let d = c(${arg})\nlet e = noise()\ne().write(o0)`)
    assert.deepEqual(after('scaleX: 2').draws, [`let:e/synth.noise@${plain}/seed/inherit`], head)
    assert.deepEqual(after('scaleX: noise()').draws, [`let:e/synth.noise@${inline}/seed/inherit`], head)
  }
})

test('a copy with arguments follows a partial rebind under its own let key', () => {
  const body = 'let a = noise().noise()\nlet c = a()\nlet a = noise(octaves: 4)\nlet d = c(octaves: 2)\nd().write(o0)'
  const { noiseSeeds, draws } = compile(body)
  assert.deepEqual(noiseSeeds, [[60]])
  assert.deepEqual(draws, ['let:d/synth.noise@noise_3/seed/inherit'])
})

// Copies are isolated wherever they are written: a copy inside an if, a maybe
// or a part keeps its own let key over the unresolved callee, and never
// disturbs the occurrence the saved call stamped.
test('a copy in a block or a part keeps the saved occurrence', () => {
  const block = (body) => compile(`${rebind}${body}`)
  assert.deepEqual(block('if (1) {\nlet d = c(octaves: 2)\nd().write(o0)\n}').draws,
    ['if_1/b0/let:d/synth.noise@a_1/seed/inherit'])
  const maybe = block('maybe (1) {\nlet d = c(octaves: 2)\nd().write(o0)\n}')
  assert.deepEqual(maybe.draws, ['maybe_1/decide', 'maybe_1/let:d/synth.noise@a_1/seed/inherit'])
  // The block copy draws one element, seeded once, and compiling it twice
  // gives the same seed: the copy does not take a fresh occurrence there.
  assert.equal(maybe.noiseSeeds.length, 1)
  assert.equal(maybe.noiseSeeds[0].length, 1)
  assert.deepEqual(block('maybe (1) {\nlet d = c(octaves: 2)\nd().write(o0)\n}').noiseSeeds, maybe.noiseSeeds)
  const part = compile(`part p {\n  let a = noise().noise()\n  let c = a()\n  let a = noise\n  let d = c(octaves: 2)\n  d().write(o0)\n}\nuse(p)\nuse(p)`)
  assert.deepEqual(part.draws, ['use@use_1/let:d/synth.noise@a_1/seed/inherit',
    'use@use_2/let:d/synth.noise@a_1/seed/inherit'])
  assert.deepEqual(part.noiseSeeds, [[78], [19]])
})

// A copy of a copy merges its arguments left to right over the rebinding, and
// a `_seed` written in the copy reseeds it exactly as it does on a let that
// holds the effect directly.
test('a copy of a copy merges its arguments and a written _seed reseeds it', () => {
  const merged = compile(`${rebind}let d = c(scaleX: 9)\nlet e = d(octaves: 3)\ne().write(o0)`)
  assert.deepEqual(merged.draws, ['let:e/synth.noise@a_1/seed/inherit'])
  assert.deepEqual(merged.noiseSeeds, [[52]])
  const reseeded = compile(`${rebind}let d = c(_seed: 5)\nd().write(o0)`)
  assert.deepEqual(reseeded.draws, ['synth.noise/seed/inherit'])
  assert.deepEqual(reseeded.noiseSeeds, [[61]])
})

// The S013 refusal holds for a copy of a copy and for a copy inside a block,
// not only for a top-level statement copy.
test('a random argument is S013 in a copied copy and in a block copy', () => {
  for (const body of [`let d = c(octaves: 2)\nlet e = d(scaleX: rand(1,9))\ne().write(o0)`,
    'if (1) {\nlet d = c(scaleX: rand(1,9))\nd().write(o0)\n}',
    'let d = c(scaleX: noise(seed: rand(1,9)))\nd().write(o0)']) {
    assert.throws(() => compile(`${rebind}${body}`), (error) => error.code === 'S013', body)
  }
})

// The copy's arguments are checked where the copy is written, so the refusal
// does not depend on how the copy is used: a copy passed as a texture argument
// is S013 just as a copy drawn at a statement is, under every rebind form.
test('a random argument in a copy is S013 in the texture position too', () => {
  for (const head of ['let a = noise().noise()\nlet c = a()\nlet a = noise\n',
    'let a = noise().noise()\nlet c = a()\nlet a = noise(octaves: 4)\n']) {
    for (const arg of ['scaleX: rand(1,9)', 'octaves: rand(1,9)']) {
      assert.throws(() => compile(`${head}let d = c(${arg})\nnoise().blendMode(blendTex: d).write(o0)`),
        (error) => error.code === 'S013', `${arg} as texture`)
    }
  }
})

// A copy carries its own arguments into both positions: the element a copy
// draws at a statement and the element it passes as a texture argument have the
// same parameters, and both differ from the arguments the saved call had.
test('a copy applies its own arguments at a statement and as a texture', () => {
  // The copy's element is the noise seeded 25: the saved call's occurrence.
  const copyParams = (body) => {
    const { compiled } = compile(body)
    const found = []
    const walk = (chain) => (chain.steps || []).forEach((step) => {
      if (step.kind === 'effect' && step.params?.seed === 25) found.push(step.params)
      ;(step.inlineChains || []).forEach((inline) => inline.chain && walk(inline.chain))
    })
    compiled.chains.forEach(walk)
    return found.map(({ scaleX, octaves }) => ({ scaleX, octaves }))
  }
  const saved = 'let a = noise().noise()\nlet c = a(scaleX: 9)\nlet a = noise\n'
  const stmt = copyParams(`${saved}let d = c(scaleX: 3, octaves: 4)\nd().write(o0)`)
  const tex = copyParams(`${saved}let d = c(scaleX: 3, octaves: 4)\nnoise().blendMode(blendTex: d).write(o0)`)
  // The copy's own arguments win over the saved call's, in both positions.
  assert.deepEqual(stmt, [{ scaleX: 3, octaves: 4 }])
  assert.deepEqual(tex, stmt)
})

// A copy's written arguments take the very same code path as any other let's,
// so the guard is not only on the top-level statement copy: the refusal holds
// inside a part, in a copied copy, nested inside an argument chain, and after a
// partial rather than a bare rebind.
test('a random argument in a copy is refused inside blocks, parts and copies', () => {
  const direct = 'let a = noise()\nlet c = a()\nlet a = noise\n'
  for (const body of [`${direct}part p {\nlet d = c(scaleX: rand(1,9))\nd().write(o0)\n}\nuse(p)`,
    `${direct}maybe (1) {\nlet d = c(octaves: rand(1,9))\nd().write(o0)\n}`,
    `${direct}let d = c(octaves: 2)\nlet e = d(scaleX: rand(1,9))\ne().write(o0)`,
    `${direct}let d = c(scaleX: noise(seed: rand(1,9)))\nd().write(o0)`]) {
    assert.throws(() => compile(body), (error) => error.code === 'S013', body)
  }
  // `vec2(...)` and a bare call value are held to it too, as on any let.
  for (const arg of ['scaleX: vec2(rand(1,9),1)', 'scaleX: noise(seed: rand(1,9))', 'colorMode: rand(1,9)']) {
    assert.throws(() => compile(`${direct}let d = c(${arg})\nd().write(o0)`),
      (error) => error.code === 'S013', arg)
  }
})

// The copy's own written label names its element under a bare and a partial
// rebind alike, and an inline chain written beside the label is still counted:
// writing a chain in the argument moves the next element on by one occurrence,
// exactly as it does on a partial written directly.
test('a label and an inline chain in one copy agree with a direct partial', () => {
  for (const head of ['let a = noise().noise()\nlet c = a()\nlet a = noise\n',
    'let a = noise().noise()\nlet c = a()\nlet a = noise(octaves: 4)\n']) {
    const labelled = compile(`${head}let d = c(_id: "q", scaleX: 9)\nd().write(o0)`)
    assert.equal(labelled.draws[0], 'let:d/synth.noise@q/seed/inherit', head)
    // The element written after the let: a plain argument, then a chain.
    const after = (target, arg) => {
      const name = compile(`${head}let d = ${target}(${arg})\nlet e = noise\ne().write(o0)`).draws[0]
      return Number(/noise_(\d+)/.exec(name)[1])
    }
    // Each form counts the inline chain's own element, one more than a plain
    // argument: copy and direct partial agree on that step.
    assert.equal(after('c', 'scaleX: noise()') - after('c', 'scaleX: 2'), 1, head)
    assert.equal(after('a', 'scaleX: noise()') - after('a', 'scaleX: 2'), 1, head)
  }
})

// A copy that writes only an argument takes no occurrence of its own: the
// element written after it keeps the calm count, exactly as beside a copy that
// writes none, and the copy still draws the saved occurrence.
test('a copy with arguments takes no occurrence of its own', () => {
  const plain = compile(`${rebind}let d = c(octaves: 2)\nlet e = noise\ne().write(o0)`)
  const bare = compile(`${rebind}let d = c\nlet e = noise\ne().write(o0)`)
  assert.deepEqual(plain.draws[1], bare.draws[1])
  assert.deepEqual(plain.noiseSeeds.at(-1), bare.noiseSeeds.at(-1))
})

// A copy of a chain let is only reachable once the callee is rebound: with no
// rebind in between, `c` still holds a chain let and calling it stays S001,
// whether or not the copy writes arguments.
test('a copy with arguments of a chain-let call stays S001 without a rebind', () => {
  for (const body of ['let a = noise().noise()\nlet c = a()\nlet d = c(octaves: 2)\nd().write(o0)',
    'let a = noise().noise()\nlet c = a()\nlet d = c(octaves: 2)\nnoise().blendMode(blendTex: d).write(o0)']) {
    assert.throws(() => compile(body), (error) => error.code === 'S001', body)
  }
})

// A copy written inside a part whose callee was saved outside it draws under
// that part instance once, exactly as a no-argument copy does: the copy's body
// is the key scope it is written in, so the use scope is not pushed twice.
test('a copy with arguments in a part pushes the use scope once', () => {
  const withArgs = compile(`part p {\n  let a = noise().noise()\n  let c = a()\n  let a = noise\n  let d = c(octaves: 2)\n  d().write(o0)\n}\nuse(p)`)
  const plain = compile(`part p {\n  let a = noise().noise()\n  let c = a()\n  let a = noise\n  let d = c\n  d().write(o0)\n}\nuse(p)`)
  // One `use@use_1/` prefix, as the no-argument copy has, not two nested ones.
  assert.deepEqual(withArgs.draws, ['use@use_1/let:d/synth.noise@a_1/seed/inherit'])
  assert.equal(plain.draws[0].split('/').filter((part) => part.startsWith('use@')).length, 1)
  for (const draw of withArgs.draws) {
    assert.equal(draw.split('/').filter((part) => part.startsWith('use@')).length, 1, draw)
  }
})

// A copy that writes its own `_id:` claims that name where it is written, the
// same as a let of the effect written directly: two copies claiming one label
// are a duplicate (S010), and a second copy that writes a different label is
// not.
test('a duplicate label on two copies is S010, as on two direct lets', () => {
  const twice = (body, chainsDrawn = 2) => {
    const { diagnostics, chains } = compileDsl(program(body), registry)
    // Both elements really drew, so the duplicate is between two compiled
    // elements rather than between one element and a never-emitted let.
    assert.equal(chains.length, chainsDrawn, body)
    return diagnostics.map((entry) => entry.code)
  }
  assert.deepEqual(twice(`${rebind}let d = c(_id: "x")\nlet e = c(_id: "x")\nd().write(o0)\ne().write(o1)`), ['S010'])
  assert.deepEqual(twice(`${rebind}let d = c(_id: "x")\nlet e = c(_id: "y")\nd().write(o0)\ne().write(o1)`), [])
  // A label on a copy is held against any other element's label, not only
  // against another copy's: a let of the effect written directly collides.
  assert.deepEqual(twice(`${rebind}let d = c(_id: "x")\nlet e = noise(_id: "x")\nd().write(o0)\ne().write(o1)`), ['S010'])
  // The same holds for a copied copy and for a copy after a partial rebind.
  assert.deepEqual(twice(`${rebind}let d = c(_id: "x")\nlet e = d(_id: "x")\nd().write(o0)\ne().write(o1)`), ['S010'])
  assert.deepEqual(twice('let a = noise().noise()\nlet c = a()\nlet a = noise(octaves: 4)\nlet d = c(_id: "x")\nlet e = c(_id: "x")\nd().write(o0)\ne().write(o1)'), ['S010'])
  // One copy alone claims its label once, so nothing is duplicated.
  assert.deepEqual(twice(`${rebind}let d = c(_id: "x")\nd().write(o0)`, 1), [])
})

// The copy names its element in the key scope the copy is written in, so a
// copy written inside a part is prefixed by that part's use once, whether or
// not the copy writes its own arguments. The saved call's scope is not
// stacked on top: a copy of `c` is not a use of the let that saved it. The two
// copies keep different keys because they are different elements: a copy with
// no arguments re-emits the call `c` saved under `c`'s key, while one with
// arguments declares a new element under its own let key.
test('a copy written inside a part is scoped by that use once', () => {
  const head = 'let a = noise().noise()\nlet c = a()\nlet a = noise\n'
  const body = (inside) => `${head}part p {\n  ${inside}\n  d().write(o0)\n}\nuse(p, _id: "u1")`
  for (const [inside, key] of [
    ['let d = c(octaves: 2)', 'use@u1/let:d/synth.noise@a_1/seed/inherit'],
    ['let d = c', 'use@u1/outer/let:c/synth.noise@a_1/seed/inherit'],
  ]) {
    const { draws } = compile(body(inside))
    assert.deepEqual(draws, [key])
    // No key repeats a use segment.
    assert.equal(key.split('/').filter((part) => part.startsWith('use@')).length, 1)
  }
})

// Each use instance gets its own copy of the element, under its own use key
// and the occurrence the saved call stamped. Each instance draws the copy under
// its own key, so each takes its own seed from that key, exactly as a let of
// the effect written inside the part does for every use instance.
test('a copy inside a part used twice draws once per use instance', () => {
  const body = `let a = noise().noise()
let c = a()
let a = noise
part p {
  let d = c(octaves: 2)
  d().write(o0)
}
use(p, _id: "u1")
use(p, _id: "u2")`
  const { draws, noiseSeeds } = compile(body)
  assert.deepEqual(draws, ['use@u1/let:d/synth.noise@a_1/seed/inherit', 'use@u2/let:d/synth.noise@a_1/seed/inherit'])
  // One noise draw per instance, keyed apart, so the two seeds differ.
  assert.equal(noiseSeeds.length, 2)
  for (const seeds of noiseSeeds) assert.equal(seeds.length, 1)
  assert.notDeepEqual(noiseSeeds[0], noiseSeeds[1])
  // The same holds for the direct let the copy stands in for.
  const direct = compile(`part p {
  let d = noise(octaves: 2)
  d().write(o0)
}
use(p, _id: "u1")
use(p, _id: "u2")`)
  assert.equal(direct.noiseSeeds.length, 2)
  assert.notDeepEqual(direct.noiseSeeds[0], direct.noiseSeeds[1])
})

// A block inside a part nests its own key scope under the use, and the copy
// still pushes the use scope once: the parts of the key are `use@`, `if_1/b0`
// and the copy's own let key, in that order, with no repeated `use@` segment.
test('a copy in a block inside a part keeps one use scope', () => {
  const body = `let a = noise().noise()
let c = a()
let a = noise
part p {
  if (1) {
    let d = c(octaves: 2)
    d().write(o0)
  }
}
use(p)`
  const { draws } = compile(body)
  assert.deepEqual(draws, ['use@use_1/if_1/b0/let:d/synth.noise@a_1/seed/inherit'])
  assert.equal(draws[0].split('/').filter((part) => part.startsWith('use@')).length, 1)
})

// The duplicate label is a diagnostic of the declarations, not of the write:
// two copies labelled `x` are S010 whether the copies are drawn at statements
// or only one of them reaches a texture argument.
test('a duplicate label on two copies is S010 in the texture position too', () => {
  const head = 'let a = noise().noise()\nlet c = a()\nlet a = noise\n'
  const diagnosticsOf = (body) => compileDsl(program(body), registry).diagnostics.map((entry) => entry.code)
  assert.deepEqual(diagnosticsOf(`${head}let d = c(_id: "x")\nlet e = c(_id: "x")\n`
    + 'd().write(o0)\nnoise().blendMode(blendTex: e).write(o1)'), ['S010'])
  assert.deepEqual(diagnosticsOf(`${head}let d = c(_id: "x")\nlet e = d(_id: "x")\n`
    + 'noise().blendMode(blendTex: d).write(o0)\ne().write(o1)'), ['S010'])
})

// A copy of a copy inside a part keeps the copy's arguments and stays under
// one use scope, so the label and the occurrence are unchanged.
test('a copy with a label inside a part keeps one use scope per instance', () => {
  const body = `let a = noise().noise()
let c = a()
let a = noise
part p {
  let d = c(_id: "q")
  d().write(o0)
}
use(p, _id: "u1")
use(p, _id: "u2")`
  const { draws } = compile(body)
  assert.deepEqual(draws, ['use@u1/let:d/synth.noise@q/seed/inherit', 'use@u2/let:d/synth.noise@q/seed/inherit'])
})
