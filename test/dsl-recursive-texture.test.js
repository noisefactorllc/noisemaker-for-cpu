import test from 'node:test'
import assert from 'node:assert/strict'

import { compileDsl } from '../src/dsl/compiler.js'
import { createDefaultRegistry } from '../src/effects/catalog.js'

const registry = createDefaultRegistry()

function compile(source) {
  return compileDsl(source, registry)
}

function assertRecursiveS005(source, name) {
  assert.throws(
    () => compile(source),
    (error) => {
      assert.notEqual(error.constructor.name, 'RangeError', 'a cycle must not overflow the stack')
      assert.equal(error.code, 'S005', `expected S005, got ${error.code ?? 'none'} (${error.message})`)
      assert.match(error.message, new RegExp(`: Recursive texture reference: '${name}'$`))
      return true
    },
    source,
  )
}

// A let that reads itself through a texture parameter has its own chain open
// while that chain compiles, so the port returns S005 without overflowing.
test('a let reading itself through blendTex reports S005, not RangeError', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet c = blendMode(blendTex: c())\nnoise().c().write(o0)\nrender(o0)',
    'c',
  )
})

test('a let whose repeated chain starts with a built-in names the saved binding', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet c = blendMode(blendTex: noise().c())\nnoise().c().write(o0)\nrender(o0)',
    'c',
  )
})

test('a nested texture around the repeated chain still names the saved binding', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet c = blendMode(blendTex: blendMode(blendTex: noise().c()))\nnoise().c().write(o0)\nrender(o0)',
    'c',
  )
})

// The cycle is tracked by the chain that is open, not by a head name: a use
// of the let whose chain is still expanding is caught even when the head of
// that chain is not the recursive call itself.
test('a texture let used mid-chain by its own argument reports S005', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet c = blendMode(blendTex: c().blur())\nnoise().c().write(o0)\nrender(o0)',
    'c',
  )
})

test('a mutually recursive pair of texture lets reports S005, not RangeError', () => {
  assertRecursiveS005(
    'search synth, mixer\nseed 7\nlet b = blendMode(blendTex: a)\nlet a = blendMode(blendTex: b())\nnoise().a().write(o0)\nrender(o0)',
    'b',
  )
})

test('an unused recursive texture let still compiles', () => {
  assert.doesNotThrow(() =>
    compile('search synth, mixer\nseed 8\nlet c = blendMode(blendTex: c())\nnoise().write(o0)\nrender(o0)'),
  )
})

test('a bare self-reference stays an S001 automation cycle', () => {
  assert.throws(
    () => compile('search synth, mixer\nseed 7\nlet c = c\nnoise().write(o0)\nrender(o0)'),
    (error) => {
      assert.equal(error.code, 'S001')
      assert.match(error.message, /: Automation cycle detected: c -> c$/)
      return true
    },
  )
})

// Controls: a texture let that is not part of a cycle expands as before, and
// a let chain read from a sibling let is still allowed.
// Nested inline chains of one built-in name are distinct chains, so they are
// not recursive and must still compile.
test('nested inline built-in texture chains of one name compile', () => {
  assert.doesNotThrow(() =>
    compile('search synth, mixer\nseed 7\nnoise().subdivide(colorTex: subdivide(colorTex: subdivide(colorTex: noise()))).write(o0)\nrender(o0)'),
  )
})

test('a non-recursive texture let is unaffected', () => {
  assert.doesNotThrow(() =>
    compile('search synth, mixer\nseed 7\nlet t = noise()\nnoise().blendMode(blendTex: t).write(o0)\nrender(o0)'),
  )
  assert.doesNotThrow(() =>
    compile(
      'search synth, mixer\nseed 7\nlet base = noise()\nlet mix = blendMode(blendTex: base())\nnoise().mix().write(o0)\nrender(o0)',
    ),
  )
})

// The diagnostic sits on the read that closes the cycle: the repeated chain's
// own start. Checked against the source text there and its tail, not against
// the message prefix (which is built from the same fields, so it cannot catch a
// bad offset or a name that does not match the construct at that spot).
function assertS005At(source, { line, column, token, name }) {
  assert.throws(
    () => compile(source),
    (error) => {
      assert.equal(error.code, 'S005')
      assert.deepEqual({ line: error.line, column: error.column }, { line, column })
      const text = source.split('\n')[line - 1].slice(column - 1)
      assert.ok(text.startsWith(token), `expected "${token}" at ${line}:${column}, found "${text.slice(0, 24)}"`)
      assert.ok(text.includes(`${name}()`), `tail "${text.slice(0, 40)}" must read the saved binding '${name}'`)
      assert.equal(error.message, `<dsl>:${line}:${column}: Recursive texture reference: '${name}'`)
      return true
    },
    source,
  )
}

test('S005 sits on the start of the repeated chain, which reads the saved binding', () => {
  // blendMode(blendTex: is 20 columns wide, so the inner chain starts at 3:29.
  assertS005At('search synth, mixer\nseed 7\nlet c = blendMode(blendTex: c())\nnoise().c().write(o0)\nrender(o0)', {
    line: 3, column: 29, token: 'c()', name: 'c',
  })
  // Mid-chain use: the repeated chain is the whole c().blur() suffix.
  assertS005At('search synth, mixer\nseed 7\nlet c = blendMode(blendTex: c().blur())\nnoise().c().write(o0)\nrender(o0)', {
    line: 3, column: 29, token: 'c().blur()', name: 'c',
  })
  // A nested texture: the repeated chain is the inner blendMode, and the name
  // is the saved binding it reads, not the built-in it starts with.
  assertS005At('search synth, mixer\nseed 7\nlet c = blendMode(blendTex: blendMode(blendTex: noise().c()))\nnoise().c().write(o0)\nrender(o0)', {
    line: 3, column: 29, token: 'blendMode(blendTex: noise().c())', name: 'c',
  })
  // Two-hop cycle entered from x: x's chain repeats, naming the y it reads.
  assertS005At('search synth, mixer\nseed 7\nlet x = blendMode(blendTex: y())\nlet y = blendMode(blendTex: x())\nnoise().x().write(o0)\nrender(o0)', {
    line: 3, column: 29, token: 'y()', name: 'y',
  })
})

test('a texture let read before its declaration is S001 at the read, not a cycle', () => {
  const early = 'search synth, mixer\nseed 7\nnoise().blendMode(blendTex: c()).write(o0)\nlet c = blendMode(blendTex: noise())\nrender(o0)'
  assert.throws(
    () => compile(early),
    (error) => {
      assert.equal(error.code, 'S001')
      assert.deepEqual({ line: error.line, column: error.column }, { line: 3, column: 29 })
      assert.equal(early.split('\n')[2].slice(28, 31), 'c()')
      return true
    },
  )
})

test('the entry path into a 2-hop cycle picks the hop that closes it', () => {
  // Entering via a repeats a's chain and names the b read inside it (3:29);
  // entering via u reaches the same cycle one hop later, from b (4:29, naming
  // a). Either way the name is a binding read at the reported position.
  const pair = 'let a = blendMode(blendTex: b())\nlet b = blendMode(blendTex: a())'
  const report = (body) => {
    const source = `search synth, mixer\nseed 7\n${body}\nrender(o0)`
    try {
      compile(source)
      return { code: 'compiled', text: '' }
    } catch (error) {
      const line = source.split('\n')[error.line - 1]
      return {
        code: `${error.code}@${error.line}:${error.column}`,
        text: line.slice(error.column - 1, error.column + 2),
        message: error.message,
      }
    }
  }
  const direct = report(`${pair}\nnoise().a().write(o0)`)
  assert.equal(direct.code, 'S005@3:29')
  assert.equal(direct.text, 'b()')
  assert.equal(direct.message, '<dsl>:3:29: Recursive texture reference: \'b\'')
  const viaThird = report(`${pair}\nlet u = blendMode(blendTex: a())\nnoise().u().write(o0)`)
  assert.equal(viaThird.code, 'S005@4:29')
  assert.equal(viaThird.text, 'a()')
  assert.equal(viaThird.message, '<dsl>:4:29: Recursive texture reference: \'a\'')
})

test('an S005 diagnostic is independent of the program seed and of repeat compiles', () => {
  const bodies = [
    'let c = blendMode(blendTex: c())\nnoise().c().write(o0)',
    'let a = blendMode(blendTex: b())\nlet b = blendMode(blendTex: a())\nnoise().a().write(o0)',
    'let c = blendMode(blendTex: blendMode(blendTex: noise().c()))\nnoise().c().write(o0)',
  ]
  const report = (body, seed) => {
    try {
      compile(`search synth, mixer\nseed ${seed}\n${body}\nrender(o0)`)
      return 'compiled'
    } catch (error) {
      return `${error.code}@${error.line}:${error.column}:${error.message}`
    }
  }
  for (const body of bodies) {
    const baseline = report(body, 7)
    assert.match(baseline, /^S005@\d+:\d+:/)
    for (const seed of [7, 8, 9]) assert.equal(report(body, seed), baseline, `seed ${seed}`)
    for (let i = 0; i < 3; i++) assert.equal(report(body, 7), baseline)
  }
})
