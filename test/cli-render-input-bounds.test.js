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
