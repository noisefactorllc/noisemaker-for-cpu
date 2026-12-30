import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const wrapper = resolve('scripts/test-changed.mjs')

// The wrapper's selected run re-executes this very file; the depth guard keeps
// the recursion at exactly one level.
const GUARD = 'NM_WRAPPER_TEST_DEPTH'

// The instance the wrapper selects is this same file with the depth guard set,
// so every top-level test is collected with no nesting; the ones that reach the
// guard return before spawning, so each reports one pass. Bump this and any
// other expected count when adding a test.
const EXPECTED_PASSES = 14

function runWrapper(changedFiles, shard = {}) {
  // Strip NODE_TEST_CONTEXT so the spawned node --test actually executes files
  // instead of treating the launch as a nested runner run, and strip the shard
  // variables so a sharded outer run does not shard the wrapper's own child.
  const { NODE_TEST_CONTEXT, NM_SHARD_COUNT, NM_SHARD_INDEX, ...env } = process.env
  return spawnSync(process.execPath, [wrapper], {
    encoding: 'utf8',
    cwd: process.cwd(),
    env: { ...env, NM_CHANGED_FILES: changedFiles, [GUARD]: '1', ...shard },
  })
}

// A throwaway checkout: the wrapper copied into scripts/ plus two trivial test
// files. Boundary runs fall back to the whole suite, so keeping the fixture tiny
// keeps them cheap and keeps this repository's real test tree out of them.
function makeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'nm-wrapper-'))
  mkdirSync(join(root, 'scripts'), { recursive: true })
  mkdirSync(join(root, 'test', 'nested'), { recursive: true })
  copyFileSync(wrapper, join(root, 'scripts', 'test-changed.mjs'))
  writeFileSync(join(root, 'test', 'alpha.test.js'), "import test from 'node:test'\ntest('fixture alpha', () => {})\n")
  writeFileSync(join(root, 'test', 'nested', 'beta.test.js'), "import test from 'node:test'\ntest('fixture beta', () => {})\n")
  return root
}

function withFixture(body) {
  const root = makeFixture()
  try {
    return body(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function runInFixture(root, changedFiles, shard = {}) {
  const { NODE_TEST_CONTEXT, NM_SHARD_COUNT, NM_SHARD_INDEX, ...env } = process.env
  return spawnSync(process.execPath, [join(root, 'scripts', 'test-changed.mjs')], {
    encoding: 'utf8',
    cwd: root,
    env: { ...env, NM_CHANGED_FILES: changedFiles, ...shard },
  })
}

test('wrapper runs only the referenced test file when NM_CHANGED_FILES is set', () => {
  if (process.env[GUARD]) return

  const result = runWrapper('test/test-changed-wrapper.test.js')

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /NM_CHANGED_FILES: running 1 test file\(s\)/)
  assert.match(result.stdout, /wrapper runs only the referenced test file when NM_CHANGED_FILES is set/)
  assert.match(result.stdout, new RegExp(`pass ${EXPECTED_PASSES}\\b`))
  assert.match(result.stdout, /fail 0/)
  assert.doesNotMatch(result.stdout, /parity-near\.test\.js/)
  // The direct invocation is not sharded, so no shard banner may appear.
  assert.doesNotMatch(result.stderr, /running shard/)
})

test('wrapper runs nothing when no test file references the changed paths', () => {
  if (process.env[GUARD]) return

  // Assembled at runtime so this file's own source cannot match the wrapper's
  // source scan.
  const missing = ['scripts', 'definitely', 'no', 'tests', 'here'].join('/') + '.js'
  const result = runWrapper(missing)

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /no test file references the changed paths/)
  assert.doesNotMatch(result.stderr, /running \d+ test file/)
})

test('wrapper runs only its shard of the changed-path selection', () => {
  if (process.env[GUARD]) return

  // Which shard holds a file follows the wrapper's own contract: the sorted
  // list of every *.test.* file under test/, taken modulo the shard count.
  // Recomputing that index here keeps this test independent of the tree order.
  const testFiles = []
  const walk = (relative) => {
    for (const entry of readdirSync(join('test', relative), { withFileTypes: true })) {
      const child = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(child)
      else if (/\.test\.[cm]?js$/.test(entry.name)) testFiles.push(`test/${child}`)
    }
  }
  walk('')
  testFiles.sort()
  const own = testFiles.indexOf('test/test-changed-wrapper.test.js')
  assert.ok(own >= 0, 'this file must be in the sorted test list')
  const held = own % 3
  const empty = (held + 1) % 3

  // A shard that does not hold the file reports the empty-selection message.
  const emptyRun = runWrapper('test/test-changed-wrapper.test.js', { NM_SHARD_COUNT: '3', NM_SHARD_INDEX: String(empty) })
  assert.equal(emptyRun.status, 0, emptyRun.stderr)
  assert.match(emptyRun.stderr, /no test file references the changed paths/)

  // The shard that holds the file runs it.
  const heldRun = runWrapper('test/test-changed-wrapper.test.js', { NM_SHARD_COUNT: '3', NM_SHARD_INDEX: String(held) })
  assert.equal(heldRun.status, 0, heldRun.stderr)
  assert.match(heldRun.stderr, new RegExp(`NM_CHANGED_FILES: running shard ${held}/3: 1 test file\\(s\\)`))
  assert.match(heldRun.stdout, new RegExp(`pass ${EXPECTED_PASSES}\\b`))
  assert.match(heldRun.stdout, /fail 0/)
})

test('wrapper normalizes duplicate, CRLF and quoted path spellings', () => {
  if (process.env[GUARD]) return

  // The supervisor emits one path per line, but separators vary: CRLF, blank
  // lines, duplicate entries, surrounding whitespace, a leading ./ and Windows
  // backslashes. Duplicates must collapse (the needle set dedupes) instead of
  // inflating the file count to 2.
  const noisy = ['test/test-changed-wrapper.test.js\r', '', '   ', '\t',
    'test/test-changed-wrapper.test.js', '  test/test-changed-wrapper.test.js  ',
    './test/test-changed-wrapper.test.js', 'test\\test-changed-wrapper.test.js'].join('\n')
  const result = runWrapper(noisy)

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /NM_CHANGED_FILES: running 1 test file\(s\)/)
  assert.doesNotMatch(result.stderr, /running 2 test file/)
  assert.match(result.stdout, /fail 0/)

  // A leading ./ is dropped by the needle set, so the parent-directory needle
  // ".test" also matches the wrapper's own test file and yields the same one.
  const dotted = runWrapper('./test/test-changed-wrapper.test.js')
  assert.equal(dotted.status, 0, dotted.stderr)
  assert.match(dotted.stderr, /NM_CHANGED_FILES: running 1 test file\(s\)/)

  // A shell-quoted path is a literal, not a path: quoted text is not a mapped
  // spelling, so nothing is selected and the run exits 0 without a suite. The
  // fixture is used because this file's own source necessarily contains the
  // quoted spelling of its own path, which the substring scan would match.
  const quoted = withFixture((root) => runInFixture(root, '"test/alpha.test.js"'))
  assert.equal(quoted.status, 0, quoted.stderr)
  assert.match(quoted.stderr, /no test file references the changed paths/)
  assert.equal(quoted.stdout.trim(), '')
})

test('wrapper keeps spaces in a path literal instead of stripping or splitting', () => {
  // Spaces are legal in paths and must survive verbatim: the fixture's spaced
  // test file is selected by the exact spaced spelling, and the quoted spelling
  // of the same path is a different literal that selects nothing.
  const { spaced, quoted } = withFixture((root) => {
    writeFileSync(join(root, 'test', 'with space.test.js'),
      "import test from 'node:test'\ntest('fixture spaced', () => {})\n")
    return {
      spaced: runInFixture(root, 'test/with space.test.js'),
      quoted: runInFixture(root, '"test/with space.test.js"'),
    }
  })

  assert.equal(spaced.status, 0, spaced.stderr)
  assert.match(spaced.stderr, /NM_CHANGED_FILES: running 1 test file\(s\)/)
  assert.match(spaced.stdout, /fixture spaced/)
  assert.doesNotMatch(spaced.stdout, /fixture alpha|fixture beta/)
  assert.match(spaced.stdout, /fail 0/)

  assert.equal(quoted.status, 0, quoted.stderr)
  assert.match(quoted.stderr, /no test file references the changed paths/)
  assert.equal(quoted.stdout.trim(), '')
})

test('wrapper maps src/, extensionless and bare basename spellings to test files', () => {
  if (process.env[GUARD]) return

  // src/foo.js is referenced from a test as "foo.js"; the wrapper also drops
  // the src/ prefix, the extension and keeps the bare basename. Several
  // spellings of one changed path must select the same single test file. The
  // fixture keeps each iteration to one cheap file instead of the real tree.
  const fixture = makeFixture()
  try {
    // "alpha.test" is deliberately absent: only a path or its basename with
    // the .js dropped maps, and a bare "alpha.test" is no needle at all.
    for (const spelling of [
      'test/alpha.test.js',
      'test/alpha.test',
      'alpha.test.js',
    ]) {
      const result = runInFixture(fixture, spelling)
      assert.equal(result.status, 0, `${spelling}: ${result.stderr}`)
      assert.match(result.stderr, /NM_CHANGED_FILES: running 1 test file\(s\)/, spelling)
      assert.match(result.stdout, /fixture alpha/, spelling)
      assert.doesNotMatch(result.stdout, /fixture beta/, spelling)
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})

test('wrapper ignores a shard pair that is out of range or malformed', () => {
  const cases = [
    { NM_SHARD_COUNT: '3', NM_SHARD_INDEX: '3' },
    { NM_SHARD_COUNT: '3', NM_SHARD_INDEX: '-1' },
    { NM_SHARD_COUNT: '0', NM_SHARD_INDEX: '0' },
    { NM_SHARD_COUNT: 'two', NM_SHARD_INDEX: '0' },
    { NM_SHARD_COUNT: '3' },
  ]
  for (const shard of cases) {
    const result = withFixture((root) => runInFixture(root, 'test/alpha.test.js', shard))
    const label = JSON.stringify(shard)
    assert.equal(result.status, 0, `${label}: ${result.stderr}`)
    // Not sharded: the plain changed-path banner, no shard suffix.
    assert.match(result.stderr, /NM_CHANGED_FILES: running 1 test file\(s\)/, label)
    assert.doesNotMatch(result.stderr, /running shard/, label)
    assert.doesNotMatch(result.stderr, /NM_SHARD_INDEX=/, label)
    assert.match(result.stdout, /fixture alpha/, label)
    assert.doesNotMatch(result.stdout, /fixture beta/, label)
  }
})

test('wrapper indexes shards over the full sorted list, not the selected subset', () => {
  // Files sort as test/alpha.test.js (0) and test/nested/beta.test.js (1).
  // Shard 1 of 2 must report "1/2: 1 test file(s)" for beta: the index comes
  // from the full list, so a changed-path run keeps the same file-to-shard
  // mapping as the full-suite run.
  const beta = withFixture((root) => runInFixture(root, 'test/nested/beta.test.js', { NM_SHARD_COUNT: '2', NM_SHARD_INDEX: '1' }))
  assert.equal(beta.status, 0, beta.stderr)
  assert.match(beta.stderr, /NM_CHANGED_FILES: running shard 1\/2: 1 test file\(s\)/)
  assert.match(beta.stdout, /fixture beta/)
  assert.doesNotMatch(beta.stdout, /fixture alpha/)

  // The complementary shard holds no beta, so it reports the empty selection.
  const other = withFixture((root) => runInFixture(root, 'test/nested/beta.test.js', { NM_SHARD_COUNT: '2', NM_SHARD_INDEX: '0' }))
  assert.equal(other.status, 0, other.stderr)
  assert.match(other.stderr, /no test file references the changed paths/)
  assert.equal(other.stdout.trim(), '')

  // And the full-suite selection of the same shard agrees on the mapping.
  const suiteShard = withFixture((root) => runInFixture(root, '', { NM_SHARD_COUNT: '2', NM_SHARD_INDEX: '1' }))
  assert.equal(suiteShard.status, 0, suiteShard.stderr)
  assert.match(suiteShard.stderr, /NM_SHARD_INDEX=1\/2: running 1 test file\(s\)/)
  assert.match(suiteShard.stdout, /fixture beta/)
})

test('wrapper skips a changed path that maps to no test file', () => {
  // Unmapped inputs: absolute paths outside the tree, parent traversals and
  // names that appear in no test file. Each selects nothing, exits 0 and starts
  // no suite (an empty stdout proves no child node --test ran).
  const cases = [
    '/etc/passwd',
    '../../../../etc/shadow',
    'docs/README-absent.md',
    'src/only-in-node-modules/absent.mjs',
    'gamma',
  ]
  for (const spelling of cases) {
    const result = withFixture((root) => runInFixture(root, spelling))
    assert.equal(result.status, 0, `${spelling}: ${result.stderr}`)
    assert.match(result.stderr, /no test file references the changed paths/, spelling)
    assert.doesNotMatch(result.stderr, /running \d+ test file/, spelling)
    assert.equal(result.stdout.trim(), '', spelling)
  }

  // A directory-prefix path that no test file contains also selects nothing.
  const nested = withFixture((root) => runInFixture(root, 'test/nested'))
  assert.equal(nested.status, 0, nested.stderr)
  assert.match(nested.stderr, /no test file references the changed paths/)
  assert.equal(nested.stdout.trim(), '')
})

test('wrapper maps bare directory spellings by substring, running the whole tree', () => {
  // Boundary of the substring rule, not a skip: "test/" is contained in every
  // "test/..." path and "test" in every import of node:test, so both select all
  // fixture files. Pinned so a future change to the matching rule is deliberate.
  for (const spelling of ['test/', 'test']) {
    const result = withFixture((root) => runInFixture(root, spelling))
    assert.equal(result.status, 0, `${spelling}: ${result.stderr}`)
    assert.match(result.stderr, /NM_CHANGED_FILES: running 2 test file\(s\)/, spelling)
    assert.match(result.stdout, /fixture alpha/, spelling)
    assert.match(result.stdout, /fixture beta/, spelling)
    assert.match(result.stdout, /fail 0/, spelling)
  }
})

test('wrapper treats an empty or whitespace-only diff as the full suite', () => {
  // An empty changed list is the documented full-suite mode: no selection banner
  // is printed before the child's own output, and no changed-path message
  // appears. Both files must run, so the fixture stays cheap.
  for (const empty of ['', '\n', '\n\r\n   \n\t\n']) {
    const result = withFixture((root) => runInFixture(root, empty))
    const label = JSON.stringify(empty)
    assert.equal(result.status, 0, `${label}: ${result.stderr}`)
    assert.equal(result.stderr.trim(), '', label)
    assert.match(result.stdout, /fixture alpha/, label)
    assert.match(result.stdout, /fixture beta/, label)
    assert.match(result.stdout, /fail 0/, label)
  }
})

test('wrapper propagates a failing test exit code in both selection modes', () => {
  // A green fixture cannot distinguish "ran and passed" from "exit code lost":
  // the wrapper forwards the child's code, so a red file must exit 1 in the
  // changed-path mode and in full-suite mode. Observed: both exit 1.
  const failing = "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('fixture red', () => { assert.equal(1, 2) })\n"
  const exitOf = (changedFiles) => withFixture((root) => {
    writeFileSync(join(root, 'test', 'red.test.js'), failing)
    return runInFixture(root, changedFiles)
  })

  const selected = exitOf('test/red.test.js')
  assert.equal(selected.status, 1, selected.stderr)
  assert.match(selected.stderr, /NM_CHANGED_FILES: running 1 test file\(s\)/)
  assert.match(selected.stdout, /fixture red/)
  assert.match(selected.stdout, /fail 1/)

  const suite = exitOf('')
  assert.equal(suite.status, 1, suite.stderr)
  assert.match(suite.stdout, /fail 1/)
})

test('wrapper strips the src/ prefix so a src change maps to its test', () => {
  // The positive half of the src/ rule: src/foo.js must select the test that
  // mentions it, which only the src/-stripped needle can match, since the full
  // "src/foo.js" spelling appears in no fixture file.
  const { stripped, bare } = withFixture((root) => {
    // The changed-path literal appears as text only; importing an absent module
    // would make the fixture itself fail and mask the selection result.
    writeFileSync(join(root, 'test', 'uses-src.test.js'),
      "import test from 'node:test'\n// references foo.js without importing it\ntest('fixture src user', () => {})\n")
    return {
      stripped: runInFixture(root, 'src/foo.js'),
      bare: runInFixture(root, 'test/uses-src.test.js'),
    }
  })

  assert.equal(stripped.status, 0, stripped.stderr)
  assert.match(stripped.stderr, /NM_CHANGED_FILES: running 1 test file\(s\)/)
  assert.match(stripped.stdout, /fixture src user/)
  assert.doesNotMatch(stripped.stdout, /fixture alpha|fixture beta/)
  assert.match(stripped.stdout, /fail 0/)

  assert.equal(bare.status, 0, bare.stderr)
  assert.match(bare.stdout, /fixture src user/)
})

test('wrapper over-selects the whole tree for a trailing-slash path', () => {
  // Boundary pin, not a desired behavior: a spelling ending in "/" (or a bare
  // "/") yields an empty needle, and "".includes-style matching matches every
  // file. Observed: an unmapped "ghostdir/" runs all fixture files instead of
  // none. Pinned so tightening the needle rule is a deliberate, visible change.
  for (const spelling of ['ghostdir/', '/']) {
    const result = withFixture((root) => runInFixture(root, spelling))
    assert.equal(result.status, 0, `${spelling}: ${result.stderr}`)
    assert.match(result.stderr, /NM_CHANGED_FILES: running 2 test file\(s\)/, spelling)
    assert.match(result.stdout, /fixture alpha/, spelling)
    assert.match(result.stdout, /fixture beta/, spelling)
  }
})
