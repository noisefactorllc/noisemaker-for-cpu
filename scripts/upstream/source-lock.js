import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

export const PINNED_UPSTREAM_REVISION = '0bd35aa1adf866a17d22f4cbff1a3d0597625f7c'
export const PINNED_SOURCE_PATHS = Object.freeze(['shaders/effects', 'shaders/src'])
export const PINNED_SOURCE_DIGEST = 'f18fb089b6cb88c47dc3c706a96d5e4487d9e017ad85ad84e91cc0710683dc9c'
// Digest over the committed pinned-source manifest (pinned-source-manifest.json):
// sha256 over each entry's path, '\0', size, '\0', per-file sha256 (sorted by path).
// This anchors the pin to a committed, machine-checkable record of the upstream
// tree's file identities instead of a self-attested pair of strings; the
// env-gated test cross-checks every entry against a real reference checkout.
export const PINNED_SOURCE_MANIFEST_PATH = 'pinned-source-manifest.json'
export const PINNED_SOURCE_MANIFEST_DIGEST = '74a2dc8b07434dd631bbf810930586f548f8219594a21a37c8eb95abc350c570'

// Path ordering is part of the pinned digest, so it must not depend on the host:
// `String#localeCompare` without an explicit locale follows the ambient ICU
// default, and locales disagree about case. Under tr_TR, "I.glsl" sorts before
// "i.glsl"; under en_US the reverse. The committed manifest was produced with
// en-US collation, so pin it explicitly and keep the digest reproducible.
const PATH_COLLATOR = new Intl.Collator('en-US')

function sourceFiles(path, files) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const entryPath = join(path, entry.name)
    if (entry.isDirectory()) sourceFiles(entryPath, files)
    else if (entry.isFile()) files.push(entryPath)
    // Fail closed instead of silently hashing a subset of the tree: a symlink
    // (or socket/FIFO) is neither a pinned regular file nor a directory, and
    // skipping it would let content enter the checkout without entering the pin.
    else throw new Error(`Unsupported entry in pinned source tree, expected a regular file or directory: ${entryPath}`)
  }
}

// Pre-Hub snapshots retain their original digest and path order.
export function sourcePaths(hasHubPin) {
  return hasHubPin ? ['hub.json', 'shaders/effects', 'shaders/shared', 'shaders/src'] : PINNED_SOURCE_PATHS
}

function sortedSourceFiles(referenceRoot) {
  const files = []
  for (const sourcePath of sourcePaths(existsSync(join(referenceRoot, 'hub.json')))) {
    const path = join(referenceRoot, sourcePath)
    if (sourcePath === 'hub.json') files.push(path)
    else sourceFiles(path, files)
  }
  return files.sort((left, right) => PATH_COLLATOR.compare(relative(referenceRoot, left), relative(referenceRoot, right)))
}

// Same traversal and ordering as computePinnedSourceDigest, but records each
// file's identity (path, byte length, sha256) instead of hashing raw bytes, so
// the manifest can be committed, machine-checked anywhere, and cross-checked
// entry-by-entry against a reference checkout when one is available.
export function computeSourceManifest(referenceRoot) {
  const files = sortedSourceFiles(referenceRoot)
  return files.map((file) => {
    const bytes = readFileSync(file)
    return {
      path: relative(referenceRoot, file).split('\\').join('/'),
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    }
  })
}

export function sourceManifestDigest(entries) {
  const hash = createHash('sha256')
  for (const entry of entries) {
    hash.update(entry.path)
    hash.update('\0')
    hash.update(String(entry.size))
    hash.update('\0')
    hash.update(entry.sha256)
  }
  return hash.digest('hex')
}

export function computePinnedSourceDigest(referenceRoot) {
  const files = sortedSourceFiles(referenceRoot)

  const hash = createHash('sha256')
  for (const file of files) {
    const path = relative(referenceRoot, file).split('\\').join('/')
    const bytes = readFileSync(file)
    hash.update(path)
    hash.update('\0')
    hash.update(String(bytes.length))
    hash.update('\0')
    hash.update(bytes)
  }
  return hash.digest('hex')
}

export function assertPinnedSource(referenceRoot, expectedDigest = PINNED_SOURCE_DIGEST) {
  let digest
  try {
    digest = computePinnedSourceDigest(referenceRoot)
  } catch (error) {
    throw new Error(`Unable to hash Noisemaker source at ${referenceRoot}: ${error.message}`, { cause: error })
  }
  if (digest !== expectedDigest) {
    throw new Error(`Noisemaker source content digest mismatch: expected ${expectedDigest}, received ${digest}`)
  }
  return PINNED_UPSTREAM_REVISION
}
