import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

// Negative CLI regression: option bounds are validated before the program file
// is read, so an oversized frame is refused on its dimensions without ever
// touching (or allocating) the .dsl source. The 16,777,216 pixel ceiling makes
// 4096x4096 the largest fitting frame and 4097x4096 the first refused one.

const cli = resolve('bin/noisemaker-cpu.js')

function run(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
}

test('CLI refuses an oversized render frame before reading the program', () => {
  const missing = resolve('no-such-kit-input.dsl')
  assert.equal(existsSync(missing), false)

  const fits = run(['render', missing, '--width', '4096', '--height', '4096'])
  assert.notEqual(fits.status, 0)
  assert.match(fits.stderr, /ENOENT/)
  assert.doesNotMatch(fits.stderr, /pixel CLI limit/)

  const oversized = run(['render', missing, '--width', '4097', '--height', '4096'])
  assert.notEqual(oversized.status, 0)
  assert.match(oversized.stderr, /render exceeds the 16,777,216 pixel CLI limit/)
  assert.doesNotMatch(oversized.stderr, /ENOENT/)
  assert.doesNotMatch(oversized.stderr, /no-such-kit-input/)
})

// The ceiling is a product, not a per-axis limit: the widest single row and the
// tallest single column both fit, while one pixel more in either orientation is
// refused. A frame that fits still falls through to the missing program.
test('CLI pixel ceiling holds on both axes and one pixel over is refused', () => {
  const missing = resolve('no-such-kit-input.dsl')
  for (const [width, height] of [['16777216', '1'], ['1', '16777216'], ['8192', '2048'], ['2048', '8192']]) {
    const fits = run(['render', missing, '--width', width, '--height', height])
    assert.match(fits.stderr, /ENOENT/, `${width}x${height}`)
    assert.doesNotMatch(fits.stderr, /pixel CLI limit/, `${width}x${height}`)
  }
  for (const [width, height] of [['16777217', '1'], ['1', '16777217'], ['8192', '2049'], ['2049', '8192']]) {
    const over = run(['render', missing, '--width', width, '--height', height])
    assert.match(over.stderr, /render exceeds the 16,777,216 pixel CLI limit/, `${width}x${height}`)
    assert.doesNotMatch(over.stderr, /ENOENT/, `${width}x${height}`)
  }
})

// A dimension that is not a positive integer is refused at the flag, before the
// program file is opened, and never degrades into the pixel-ceiling message.
test('CLI refuses non-positive-integer dimensions at the flag', () => {
  const missing = resolve('no-such-kit-input.dsl')
  for (const [flag, value] of [['--width', '0'], ['--width', '-1'], ['--width', '1.5'], ['--width', 'abc'],
    ['--height', '0'], ['--height', '-4096'], ['--height', '2.5'], ['--width=', '']]) {
    const args = value === '' ? ['render', missing, flag] : ['render', missing, flag, value]
    const refused = run(args)
    assert.notEqual(refused.status, 0, `${flag} ${value}`)
    assert.match(refused.stderr, /must be a positive integer/, `${flag} ${value}`)
    assert.doesNotMatch(refused.stderr, /ENOENT/, `${flag} ${value}`)
    assert.doesNotMatch(refused.stderr, /pixel CLI limit/, `${flag} ${value}`)
  }
  const bare = run(['render', missing, '--width'])
  assert.match(bare.stderr, /Option --width requires a value/)
  assert.doesNotMatch(bare.stderr, /ENOENT/)
})

// The `--flag=value` spelling reaches the same checks, and a repeated flag takes
// its last value: 4096x4096 fits while a later --width past the ceiling wins.
test('CLI bounds hold for --flag=value syntax and repeated flags', () => {
  const missing = resolve('no-such-kit-input.dsl')
  const fits = run(['render', missing, '--width=4096', '--height=4096'])
  assert.match(fits.stderr, /ENOENT/)
  assert.doesNotMatch(fits.stderr, /pixel CLI limit/)
  const over = run(['render', missing, '--width=4097', '--height=4096'])
  assert.match(over.stderr, /render exceeds the 16,777,216 pixel CLI limit/)
  assert.doesNotMatch(over.stderr, /ENOENT/)

  const repeated = run(['render', missing, '--width', '32', '--width', '4097', '--height', '4096'])
  assert.match(repeated.stderr, /render exceeds the 16,777,216 pixel CLI limit/)
  assert.doesNotMatch(repeated.stderr, /ENOENT/)
  const repeatedFit = run(['render', missing, '--width', '4097', '--width', '4096', '--height', '4096'])
  assert.match(repeatedFit.stderr, /ENOENT/)
  assert.doesNotMatch(repeatedFit.stderr, /pixel CLI limit/)
})

// The 512x512 defaults sit under the ceiling, so a one-sided flag is measured
// against the default on the other axis; a non-integer spelling is refused by
// the value check rather than by the pixel product, and a huge exponent is
// refused by the ceiling after passing the integer check.
test('CLI measures one-sided flags against defaults and splits integer from ceiling', () => {
  const missing = resolve('no-such-kit-input.dsl')
  const widthOnly = run(['render', missing, '--width', '16384'])
  assert.match(widthOnly.stderr, /ENOENT/)
  assert.doesNotMatch(widthOnly.stderr, /pixel CLI limit/)
  const heightOnly = run(['render', missing, '--height', '16384'])
  assert.match(heightOnly.stderr, /ENOENT/)
  assert.doesNotMatch(heightOnly.stderr, /pixel CLI limit/)
  // 512 * 32768 is exactly the ceiling; one more row of the same width is not.
  const defaultEdge = run(['render', missing, '--height', '32768'])
  assert.match(defaultEdge.stderr, /ENOENT/)
  const defaultOver = run(['render', missing, '--height', '32769'])
  assert.match(defaultOver.stderr, /render exceeds the 16,777,216 pixel CLI limit/)
  assert.doesNotMatch(defaultOver.stderr, /ENOENT/)

  // A huge but finite integral value passes the integer check (JS counts 1e300
  // as an integer) and is then caught by the product; NaN and Infinity are not
  // integers at all and are refused at the flag before any product is formed.
  const huge = run(['render', missing, '--width', '1e300'])
  assert.match(huge.stderr, /render exceeds the 16,777,216 pixel CLI limit/)
  assert.doesNotMatch(huge.stderr, /ENOENT/)
  for (const value of ['NaN', 'Infinity']) {
    const refused = run(['render', missing, '--width', value])
    assert.notEqual(refused.status, 0, value)
    assert.match(refused.stderr, /width must be a positive integer/, value)
    assert.doesNotMatch(refused.stderr, /pixel CLI limit/, value)
  }
  for (const value of ['4096.0', '+4096']) {
    const numeric = run(['render', missing, '--width', value, '--height', '1'])
    assert.match(numeric.stderr, /ENOENT/, value)
    assert.doesNotMatch(numeric.stderr, /pixel CLI limit/, value)
  }
})

// The ceiling is compared as a product, so a narrow-by-tall frame is measured on
// its area and not on either side: 96x172,961 fits while one extra column (which
// crosses 16,777,216) is refused. Both shapes stay far below either per-axis
// value, so a per-axis comparison would accept the refused one.
test('CLI ceiling is the area on a narrow and tall frame', () => {
  const missing = resolve('no-such-kit-input.dsl')
  const fits = run(['render', missing, '--width', '96', '--height', '172961'])
  assert.notEqual(fits.status, 0)
  assert.match(fits.stderr, /ENOENT/)
  assert.doesNotMatch(fits.stderr, /pixel CLI limit/)

  const over = run(['render', missing, '--width', '97', '--height', '172961'])
  assert.notEqual(over.status, 0)
  assert.match(over.stderr, /render exceeds the 16,777,216 pixel CLI limit/)
  assert.doesNotMatch(over.stderr, /ENOENT/)
})

// Every command that can allocate a frame goes through the same option check,
// so an oversized request is refused before the effect name or input file is
// resolved (the error names the frame, not the missing argument).
test('CLI applies the pixel ceiling to run, generate and apply too', () => {
  const oversized = ['--width', '4097', '--height', '4096']
  const cases = [
    ['run', []],
    ['generate', []],
    ['apply', ['blur', 'no-such-kit-input.png']],
  ]
  for (const [command, extra] of cases) {
    const refused = spawnSync(process.execPath, [cli, command, ...extra, ...oversized], { encoding: 'utf8' })
    assert.notEqual(refused.status, 0, command)
    assert.match(refused.stderr, /render exceeds the 16,777,216 pixel CLI limit/, command)
    assert.doesNotMatch(refused.stderr, /no-such-kit-input/, command)
  }
})

// The ceiling is not specific to `render`: csl and animate allocate the same
// Surface, and a huge integral width still passes the integer check, so both
// must be refused before any input file or effect is resolved.
test('CLI applies the pixel ceiling to csl and animate too', () => {
  const oversized = ['--width', '4097', '--height', '4096']
  const cases = [
    ['csl', ['no-such-csl-input.csl']],
    ['animate', ['solid']],
  ]
  for (const [command, extra] of cases) {
    const refused = run([command, ...extra, ...oversized])
    assert.notEqual(refused.status, 0, command)
    assert.match(refused.stderr, /render exceeds the 16,777,216 pixel CLI limit/, command)
    assert.doesNotMatch(refused.stderr, /no-such-csl-input|Unknown command|ENOENT/, command)
  }
})

// JS counts 1e21 as an integer, so it survives the width check and is the
// product check that has to stop it; a value with a separator is not a number
// at all and is refused one check earlier.
test('the widest integral width is stopped by the product, not by the integer check', () => {
  const missing = resolve('no-such-kit-input.dsl')
  const huge = run(['render', missing, '--width', '1e21', '--height', '4096'])
  assert.match(huge.stderr, /render exceeds the 16,777,216 pixel CLI limit/)
  assert.doesNotMatch(huge.stderr, /must be a positive integer/)
  assert.doesNotMatch(huge.stderr, /ENOENT/)

  const separator = run(['render', missing, '--width', '1_0', '--height', '4096'])
  assert.match(separator.stderr, /width must be a positive integer/)
  assert.doesNotMatch(separator.stderr, /pixel CLI limit/)
})
