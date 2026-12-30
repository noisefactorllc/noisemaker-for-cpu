// The branch contract of the workflows. The test jobs run on pushes to `main`
// and to `2.x`. Every job that releases a kit, sends a notice or dispatches
// work runs only for `main`: by its workflow's branch filter, by
// `github.ref == 'refs/heads/main'`, or by `workflow_run.head_branch == 'main'`.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'

const workflow = (name) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8')

// The lines of a top-level key, up to the next top-level key.
function topBlock(text, key) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) => line === `${key}:`)
  assert.ok(start >= 0, `the workflow has a top-level ${key}:`)
  const end = lines.findIndex((line, index) => index > start && /^\S/.test(line))
  return lines.slice(start + 1, end < 0 ? lines.length : end)
}

// The entries of a block at an indent: name -> its lines.
function entries(lines, indent) {
  const result = {}
  let current = null
  for (const line of lines) {
    const match = new RegExp(`^ {${indent}}([A-Za-z0-9_-]+):`).exec(line)
    if (match && !line.startsWith(' '.repeat(indent + 1))) {
      current = match[1]
      result[current] = [line]
    } else if (current) {
      result[current].push(line)
    }
  }
  return result
}

const triggers = (text) => entries(topBlock(text, 'on'), 2)
const jobs = (text) => entries(topBlock(text, 'jobs'), 2)

function pushBranches(text) {
  const push = triggers(text).push
  assert.ok(push, 'the workflow runs on push')
  const line = push.find((entry) => /^ {4}branches:/.test(entry))
  assert.ok(line, 'the push trigger has a branch filter')
  return line.replace(/^ {4}branches:\s*\[|\]\s*$/g, '').split(',').map((name) => name.trim().replace(/^['"]|['"]$/g, ''))
}

const jobCondition = (lines) => (lines.find((line) => /^ {4}if:/.test(line)) ?? '').replace(/^ {4}if:\s*/, '')
// A condition limits a job to main when it has no `||`, no negation and no
// parentheses, and one of its `&&` terms is the main check.
const MAIN_CHECKS = ["github.ref == 'refs/heads/main'", "github.event.workflow_run.head_branch == 'main'", "workflow_run.head_branch == 'main'"]
const forMainOnly = (condition) => !/\|\||!(?!=)|[()]/.test(condition)
  && condition.split('&&').map((term) => term.trim()).some((term) => MAIN_CHECKS.includes(term))
// A condition that names main in any form limits a job to it, or tries to.
const namesMain = (condition) => /refs\/heads\/main|ref_name == 'main'|head_branch == 'main'/.test(condition)

// Every job of each workflow, by kind. A job that is not listed fails the
// test, so a new job is classified before it can run on `2.x`.
const WORKFLOWS = {
  'export-kit.yml': { test: ['test', 'parity'], release: ['dispatch'], manual2x: ['dispatch-2x'] },
  'platform-browser.yml': { test: ['windows', 'safari', 'webkit-floor', 'firefox-floor'], release: [], manual2x: [] },
  'downstream.yml': { test: [], release: ['notify'], manual2x: [] },
}

// A Windows checkout gives the workflow files CRLF line ends.
test('the contract reads workflow text with CRLF line ends as it reads LF text', () => {
  for (const name of Object.keys(WORKFLOWS)) {
    const text = workflow(name).replace(/\r\n/g, '\n')
    const crlf = text.replace(/\n/g, '\r\n')
    assert.deepEqual(triggers(crlf), triggers(text), name)
    assert.deepEqual(jobs(crlf), jobs(text), name)
  }
})

test('each workflow has only the jobs this contract classifies', () => {
  const files = readdirSync(new URL('../.github/workflows/', import.meta.url)).filter((file) => /\.ya?ml$/.test(file))
  assert.deepEqual(files.sort(), Object.keys(WORKFLOWS).sort(), 'every workflow file is classified')
  for (const [name, kinds] of Object.entries(WORKFLOWS)) {
    assert.deepEqual(Object.keys(jobs(workflow(name))).sort(), [...kinds.test, ...kinds.release, ...kinds.manual2x].sort(), name)
  }
})

// The jobs a push to `main` or `2.x` must run. export-kit.yml's parity job is
// classified as a test job only because it is not a release job: it runs on no
// push, so a push gate applies to the `test` job alone.
const PUSH_TEST_JOBS = {
  'export-kit.yml': ['test'],
  'platform-browser.yml': ['windows', 'safari', 'webkit-floor', 'firefox-floor'],
}

function assertTestJobsOnPush(name, text, kinds) {
  if (kinds.test.length === 0) return
  const branches = pushBranches(text)
  assert.ok(branches.includes('main') && branches.includes('2.x'), `${name} pushes run on ${branches.join(', ')}`)
  const byName = jobs(text)
  for (const job of kinds.test) {
    assert.ok(!namesMain(jobCondition(byName[job])), `${name} ${job} is not limited to main`)
  }
  for (const job of PUSH_TEST_JOBS[name] ?? []) {
    assert.ok(kinds.test.includes(job), `${name} ${job} is classified as a test job`)
    // A job-level condition or allowed failure can skip a push test job on
    // `2.x` without naming main, so such a job carries neither.
    const gated = byName[job].find((line) => /^ {4}(?:if|continue-on-error):/.test(line))
    assert.equal(gated, undefined, `${name} ${job} is not gated by a condition or continue-on-error`)
  }
}

test('the test jobs run on pushes to main and to 2.x', () => {
  for (const [name, kinds] of Object.entries(WORKFLOWS)) assertTestJobsOnPush(name, workflow(name), kinds)
})

function assertReleaseJobsMainOnly(name, text, kinds) {
  const on = triggers(text)
  // A branch filter limits a job to main only when every trigger of the
  // workflow is a push filtered to main alone.
  const filteredToMain = Object.keys(on).every((trigger) => trigger === 'push') && pushBranches(text).join() === 'main'
    && !on.push.some((line) => /^ {4}tags(-ignore)?:/.test(line))
  const byName = jobs(text)
  for (const job of kinds.release) {
    // Where the branch filter does not cover it, the condition itself carries
    // one of the main checks above and no other branch of the condition.
    assert.ok(filteredToMain || forMainOnly(jobCondition(byName[job])), `${name} ${job} runs only for main`)
  }
}

// Each form of main check the header names limits a job to main on its own, and
// a condition that also reaches another branch does not, in any of those forms.
test('the main-only rule accepts each form the header names and rejects one that also reaches 2.x', () => {
  // The three forms the header documents. A fourth form added to MAIN_CHECKS
  // fails here until it is proven above, so the rule and the header agree.
  assert.deepEqual([...MAIN_CHECKS].sort(), [
    "github.event.workflow_run.head_branch == 'main'",
    "github.ref == 'refs/heads/main'",
    "workflow_run.head_branch == 'main'",
  ], 'every form of main check the header names is checked here')
  for (const check of MAIN_CHECKS) {
    assert.ok(forMainOnly(check), check)
    assert.ok(forMainOnly(`github.event_name != 'push' && ${check}`), check)
    assert.ok(forMainOnly(`${check} && github.event_name == 'workflow_run'`), check)
    assert.ok(!forMainOnly(`${check} || github.ref == 'refs/heads/2.x'`), check)
    assert.ok(!forMainOnly(`!(${check})`), check)
    assert.ok(!forMainOnly(`${check.replace('main', '2.x')}`), check)
  }
})

test('every release, notice or dispatch job runs only for main', () => {
  for (const [name, kinds] of Object.entries(WORKFLOWS)) assertReleaseJobsMainOnly(name, workflow(name), kinds)
})

test('manual 2.x export-kit dispatch runs only on workflow_dispatch for 2.x after test and parity', () => {
  for (const [name, kinds] of Object.entries(WORKFLOWS)) {
    if (kinds.manual2x.length === 0) continue
    const text = workflow(name)
    const byName = jobs(text)
    for (const job of kinds.manual2x) {
      const lines = byName[job]
      assert.ok(lines, `${name} defines ${job}`)
      const condition = jobCondition(lines)
      assert.ok(!/\|\||!(?!=)|[()]/.test(condition), `${name} ${job} condition has no alternative or negation: ${condition}`)
      const terms = condition.split('&&').map((term) => term.trim())
      assert.ok(terms.includes("github.event_name == 'workflow_dispatch'"), `${name} ${job} requires workflow_dispatch`)
      assert.ok(terms.includes("github.ref == 'refs/heads/2.x'"), `${name} ${job} requires refs/heads/2.x`)
      const needsLine = lines.find((line) => /^ {4}needs:/.test(line)) ?? ''
      assert.match(needsLine, /needs:\s*\[\s*test\s*,\s*parity\s*\]/, `${name} ${job} waits on test and parity`)
      const block = lines.join('\n')
      assert.match(block, /-f series=2\.0/, `${name} ${job} dispatches series 2.0`)
    }
  }
})

// The secret and token contract. On `2.x` a push runs platform-browser.yml and
// the test job of export-kit.yml, and a manual dispatch runs export-kit.yml's
// parity job too. What those runs reach reads no secret, mints no token, holds
// no permission to dispatch a workflow and names neither the release nor the
// queue repository. Every workflow reads only the secrets listed here, each by
// its name, and uses no YAML anchor or alias, so each job is read as written.
const SECRETS = ['EHSRE_APP_PRIVATE_KEY', 'EXPORT_KIT_RELEASE_WORKFLOW', 'QUEUE_REPOSITORY', 'RELEASE_REPOSITORY']
const READS_A_SECRET = /\bsecrets\s*[.[]|\$\{\{[^}]*\bsecrets\b|\bsecrets\s*:\s*inherit/
const MINTS_A_TOKEN = /create-github-app-token/
const CAN_DISPATCH = /\bactions\s*:\s*write\b|\bpermission-actions\s*:\s*write\b|\bwrite-all\b/
const NAMES_A_RELEASE_TARGET = /\b(?:RELEASE_REPOSITORY|EXPORT_KIT_RELEASE_WORKFLOW|QUEUE_REPOSITORY)\b|\/dispatches\b/

// The text a `2.x` run reaches: the workflow without its release jobs.
function reachableOn2x(text, kinds) {
  const byName = jobs(text)
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) => line === 'jobs:')
  const end = lines.findIndex((line, index) => index > start && /^\S/.test(line))
  return [...lines.slice(0, start), ...(end < 0 ? [] : lines.slice(end)), ...kinds.test.flatMap((job) => byName[job])].join('\n')
}

function assertNoSecretOn2x(name, text, kinds) {
  const reachable = reachableOn2x(text, kinds)
  assert.doesNotMatch(reachable, READS_A_SECRET, `${name}: a 2.x run reads no secret`)
  assert.doesNotMatch(reachable, MINTS_A_TOKEN, `${name}: a 2.x run mints no token`)
  assert.doesNotMatch(reachable, CAN_DISPATCH, `${name}: a 2.x run holds no permission to dispatch a workflow`)
  assert.doesNotMatch(reachable, NAMES_A_RELEASE_TARGET, `${name}: a 2.x run names no release or queue repository and no dispatch endpoint`)
}

function assertKnownSecrets(name, text) {
  assert.doesNotMatch(text, /toJSON\(\s*secrets\s*\)|\bsecrets\s*\[|\bsecrets\s*\.\s*\*|\bsecrets\s*:\s*inherit/i, `${name} names each secret it reads`)
  assert.doesNotMatch(text, /(?:^|[\s[{,])[&*][A-Za-z0-9_][\w.-]*(?=[\s\]},]|$)/m, `${name} uses no YAML anchor or alias`)
  for (const [, secret] of text.matchAll(/\bsecrets\s*\.\s*([A-Za-z0-9_]+)/gi)) {
    assert.ok(SECRETS.includes(secret.toUpperCase()), `${name} reads secrets.${secret}, which is not on the list`)
  }
}

// The entries of the push trigger's paths filter, without quotes.
function pushPaths(text) {
  const push = triggers(text).push ?? []
  const start = push.findIndex((line) => /^ {4}paths:\s*$/.test(line))
  assert.ok(start >= 0, 'the push trigger has a paths filter')
  const paths = []
  for (const line of push.slice(start + 1)) {
    if (/^\s*(#.*)?$/.test(line)) continue
    const match = /^ {6}- (.*)$/.exec(line)
    if (!match) break
    // A trailing comment belongs to the file, not to the path, and it follows
    // the closing quote: strip it before unquoting, so `- "test/**" # suites`
    // keeps its path, and a `#` inside the quotes stays part of the path.
    const raw = match[1].trim()
    const quoted = /^(['"])(.*?)\1(?:\s+#.*)?$/.exec(raw)
    paths.push(quoted ? quoted[2] : raw.replace(/\s+#.*$/, ''))
  }
  return paths
}

// The shard count that .nm-test-shards declares for scripts/test-changed.mjs.
const SHARD_COUNT = Number.parseInt(readFileSync(new URL('../.nm-test-shards', import.meta.url), 'utf8').trim(), 10)

// The steps of a job, each from its `- ` line up to the next.
function jobSteps(lines) {
  const steps = []
  let current = null
  for (const line of lines) {
    if (/^ {6}- /.test(line)) steps.push(current = [line])
    else if (/^ {0,5}\S/.test(line)) current = null
    else if (current) current.push(line)
  }
  return steps
}

// The one value a step's env gives a variable.
function stepValue(step, key) {
  const values = step.map((line) => new RegExp(`^ +${key}:\\s*(['"]?)(\\d+)\\1\\s*$`).exec(line)).filter(Boolean)
  assert.equal(values.length, 1, `each test-changed.mjs step sets ${key} once`)
  return Number(values[0][2])
}

// A push that changes a workflow or a test runs the test job of
// export-kit.yml, and no condition or allowed failure skips the job or a step.
// scripts/test-changed.mjs gives each test file to one shard, so the job runs
// every shard of the declared count exactly once, and this file runs too.
function assertTestGate(text, shardCount) {
  const paths = pushPaths(text)
  for (const path of ['.github/workflows/**', 'test/**']) {
    assert.ok(paths.includes(path), `a push that changes ${path} runs the test job`)
  }
  const testJob = jobs(text).test
  assert.ok(testJob, 'export-kit.yml has a test job')
  const runs = jobSteps(testJob).filter((step) => step.some((line) => /^\s+(?:- )?run: node scripts\/test-changed\.mjs\s*$/.test(line)))
  assert.ok(runs.length > 0, 'the test job runs node scripts/test-changed.mjs')
  for (const step of runs) {
    assert.equal(stepValue(step, 'NM_SHARD_COUNT'), shardCount, 'each test-changed.mjs step uses the shard count of .nm-test-shards')
  }
  assert.deepEqual(runs.map((step) => stepValue(step, 'NM_SHARD_INDEX')).sort((a, b) => a - b),
    Array.from({ length: shardCount }, (_, index) => index), 'the test job runs each shard exactly once')
  const skip = testJob.find((line) => /^\s+(?:- )?(?:if|continue-on-error):/.test(line))
  assert.equal(skip, undefined, 'no condition or continue-on-error skips the test job or one of its steps')
}

test('a 2.x run reads no secret, mints no token and cannot dispatch work', () => {
  for (const [name, kinds] of Object.entries(WORKFLOWS)) {
    if (kinds.test.length > 0) assertNoSecretOn2x(name, workflow(name), kinds)
  }
})

test('the workflows read only the known secrets, each by its name, and use no YAML anchor or alias', () => {
  const files = readdirSync(new URL('../.github/workflows/', import.meta.url)).filter((file) => /\.ya?ml$/.test(file))
  for (const name of files) assertKnownSecrets(name, workflow(name))
})

test('a push to 2.x that changes a workflow or a test runs the test job of export-kit.yml, which nothing skips', () => {
  assert.ok(Number.isInteger(SHARD_COUNT) && SHARD_COUNT > 0, '.nm-test-shards declares a positive shard count')
  assertTestGate(workflow('export-kit.yml'), SHARD_COUNT)
})

// A path entry may carry a trailing comment after its closing quote, or be
// unquoted; either way the comment is not part of the path, and a `#` inside
// the quotes is. A commented-out entry is not a path at all.
test('the push paths reader keeps a commented or unquoted path and drops only the comment', () => {
  const filter = (entries) => ['on:', '  push:', '    branches: [main, 2.x]', '    paths:', ...entries].join('\n')
  const read = (entries) => pushPaths(filter(entries))
  assert.deepEqual(read(['      - "test/**"']), ['test/**'])
  assert.deepEqual(read(['      - "test/**" # suites']), ['test/**'])
  assert.deepEqual(read(["      - 'test/**'  # suites"]), ['test/**'])
  assert.deepEqual(read(['      - test/** # suites']), ['test/**'])
  assert.deepEqual(read(['      - test/**']), ['test/**'])
  assert.deepEqual(read(['      - "src/#a/**" # trailing']), ['src/#a/**'])
  assert.deepEqual(read(['      # - "test/**"']), [])
  assert.deepEqual(read(['      - "test/**" # suites', '', '      - "src/**"']), ['test/**', 'src/**'])
  // A comment on a real path is cosmetic: the gate still holds for both the
  // quoted and the unquoted form, so the reader cannot pass by dropping the path.
  const text = workflow('export-kit.yml').replace(/\r\n/g, '\n')
  for (const to of ['      - "test/**" # suites\n', '      - test/** # suites\n']) {
    const mutated = text.replace('      - "test/**"\n', to)
    assert.notEqual(mutated, text, 'the comment applies')
    assertTestGate(mutated, SHARD_COUNT)
  }
})

// Each mutation is one way a change could break the contract. The assertions
// read text only, so the files on disk stay as they are.
test('the secret and test-gate assertions fail on a mutated workflow, from text alone', () => {
  const texts = Object.fromEntries(Object.keys(WORKFLOWS).map((name) => [name, workflow(name).replace(/\r\n/g, '\n')]))
  const addStep = (job, step) => (text) => {
    const head = text.indexOf(`\n  ${job}:\n`)
    const at = head < 0 ? -1 : text.indexOf('\n    steps:\n', head)
    assert.ok(at >= 0, `${job} has steps`)
    const end = at + '\n    steps:\n'.length
    return text.slice(0, end) + step + text.slice(end)
  }
  const replace = (from, to) => (text) => text.replace(from, to)
  const isolation = (name, text) => assertNoSecretOn2x(name, text, WORKFLOWS[name])
  const gate = (name, text) => assertTestGate(text, SHARD_COUNT)
  const testJobsOnPush = (name, text) => assertTestJobsOnPush(name, text, WORKFLOWS[name])
  const secretStep = '      - run: echo "${{ secrets.EHSRE_APP_PRIVATE_KEY }}"\n'
  const tokenStep = '      - uses: actions/create-github-app-token@v3\n        with:\n          client-id: example\n'
  const mutations = [
    ['a secret read in a platform-browser.yml job', 'platform-browser.yml', addStep('windows', secretStep), isolation],
    ['a token minted in a platform-browser.yml job', 'platform-browser.yml', addStep('safari', tokenStep), isolation],
    ['actions: write in platform-browser.yml', 'platform-browser.yml', replace('\npermissions:\n  contents: read\n', '\npermissions:\n  contents: read\n  actions: write\n'), isolation],
    ['the queue repository named in a platform-browser.yml job', 'platform-browser.yml', addStep('webkit-floor', '      - run: echo "$QUEUE_REPOSITORY"\n'), isolation],
    ['a secret read in the export-kit.yml test job', 'export-kit.yml', addStep('test', secretStep), isolation],
    ['a secret read in the export-kit.yml parity job', 'export-kit.yml', addStep('parity', secretStep), isolation],
    ['a secret read in the export-kit.yml workflow env', 'export-kit.yml', replace('\npermissions: {}\n', '\npermissions: {}\n\nenv:\n  KEY: ${{ secrets.EHSRE_APP_PRIVATE_KEY }}\n'), isolation],
    ['a token minted in the export-kit.yml test job', 'export-kit.yml', addStep('test', tokenStep), isolation],
    ['a token minted in the export-kit.yml parity job', 'export-kit.yml', addStep('parity', tokenStep), isolation],
    ['actions: write in the export-kit.yml test job', 'export-kit.yml', replace('\n  test:\n    permissions:\n      contents: read\n', '\n  test:\n    permissions:\n      contents: read\n      actions: write\n'), isolation],
    ['a dispatch endpoint in the export-kit.yml test job', 'export-kit.yml', addStep('test', '      - run: gh api "repos/$GITHUB_REPOSITORY_OWNER/example/dispatches" -f event_type=push\n'), isolation],
    ['the release repository named in the export-kit.yml parity job', 'export-kit.yml', addStep('parity', '      - run: echo "$RELEASE_REPOSITORY"\n'), isolation],
    ['secrets: inherit', 'downstream.yml', replace('\n  notify:\n', '\n  notify:\n    secrets: inherit\n'), assertKnownSecrets],
    ['toJSON(secrets)', 'downstream.yml', addStep('notify', '      - run: echo "${{ toJSON(secrets) }}"\n'), assertKnownSecrets],
    ['a dynamic secrets[...] lookup', 'downstream.yml', addStep('notify', '      - run: echo "${{ secrets[matrix.name] }}"\n'), assertKnownSecrets],
    ['an unknown secret', 'downstream.yml', replace('secrets.QUEUE_REPOSITORY', 'secrets.DEPLOY_KEY'), assertKnownSecrets],
    ['a YAML anchor', 'export-kit.yml', replace('      - run: npm ci\n', '      - &install\n        run: npm ci\n'), assertKnownSecrets],
    ['a YAML alias', 'export-kit.yml', replace('      - run: npm ci\n', '      - *install\n'), assertKnownSecrets],
    ['.github/workflows/** removed from the push paths', 'export-kit.yml', replace('      - ".github/workflows/**"\n', ''), gate],
    ['test/** removed from the push paths', 'export-kit.yml', replace('      - "test/**"\n', ''), gate],
    ['the test path commented out', 'export-kit.yml', replace('      - "test/**"\n', '      # - "test/**"\n'), gate],
    ['a platform-browser.yml test job limited to a push other than 2.x', 'platform-browser.yml', replace('\n  windows:\n', "\n  windows:\n    if: github.event_name == 'push' && github.ref != 'refs/heads/2.x'\n"), testJobsOnPush],
    ['a platform-browser.yml test job gated to another branch', 'platform-browser.yml', replace('\n  firefox-floor:\n', "\n  firefox-floor:\n    if: github.ref == 'refs/heads/3.x'\n"), testJobsOnPush],
    ['continue-on-error on a platform-browser.yml test job', 'platform-browser.yml', replace('\n  webkit-floor:\n', '\n  webkit-floor:\n    continue-on-error: true\n'), testJobsOnPush],
    ['an export-kit.yml test job limited to a schedule', 'export-kit.yml', replace('\n  test:\n    permissions:\n', "\n  test:\n    if: github.event_name == 'schedule'\n    permissions:\n"), testJobsOnPush],
    ['a condition on the test job', 'export-kit.yml', replace('\n  test:\n', "\n  test:\n    if: github.event_name != 'push'\n"), gate],
    ['a condition on a test step', 'export-kit.yml', replace('      - name: Test shard 1\n', '      - name: Test shard 1\n        if: false\n'), gate],
    ['continue-on-error on a test step', 'export-kit.yml', replace('      - name: Test shard 0\n', '      - name: Test shard 0\n        continue-on-error: true\n'), gate],
    ['a test job that does not run scripts/test-changed.mjs', 'export-kit.yml', (text) => text.replaceAll('run: node scripts/test-changed.mjs', 'run: echo skipped'), gate],
    ['the last shard step removed', 'export-kit.yml', replace("      - name: Test shard 2\n        run: node scripts/test-changed.mjs\n        env:\n          NM_SHARD_COUNT: '3'\n          NM_SHARD_INDEX: '2'\n", ''), gate],
    ['one shard run twice and another not at all', 'export-kit.yml', replace("          NM_SHARD_INDEX: '2'\n", "          NM_SHARD_INDEX: '1'\n"), gate],
    ['a shard step with another shard count', 'export-kit.yml', replace("          NM_SHARD_COUNT: '3'\n", "          NM_SHARD_COUNT: '4'\n"), gate],
    ['a shard step without its shard index', 'export-kit.yml', replace("          NM_SHARD_INDEX: '0'\n", ''), gate],
  ]
  for (const [description, name, mutate, check] of mutations) {
    check(name, texts[name])
    const mutated = mutate(texts[name])
    assert.notEqual(mutated, texts[name], `${description}: the mutation applies`)
    assert.throws(() => check(name, mutated), assert.AssertionError, description)
  }
})
