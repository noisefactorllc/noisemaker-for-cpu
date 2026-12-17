import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

import { readPng } from '../../src/node/png.js'
import { compareRgba8 } from './lib.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
// The reviewed NEAR evidence stays bound to the authority revision it was captured
// at. It remains valid until a real validation at a later pin replaces it; the
// candidate pin may move independently.
export const NEAR_AUTHORITY_REVISION = '0bd35aa1adf866a17d22f4cbff1a3d0597625f7c'
const authorityRevision = NEAR_AUTHORITY_REVISION
const renderer = 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)'

// Particle simulations are chaotic, so a reviewed visual match passes for them
// (operator, 2026-10-17): "for particle effects, we're letting visual matches
// pass. our goal is passable ports, not perfect ports." Such a policy also records
// a 128x128 review capture of the same program on both sides, by SHA-256, with its
// measured difference.
const PARTICLE_VISUAL_MATCH = 'particle visual match (operator 2026-10-17: passable ports, not perfect ports)'

// One reviewed NEAR policy per case. Each binds the case fixture, the reviewed CPU
// candidate bytes, the pinned authority, the capture protocol, and every retained
// authority surface with its measured differences. The pinned reference capture
// and the candidate capture were reviewed side by side at native size; a
// visual-match policy states its verdict and its review capture.
const POLICIES = new Map([
  ['points/buddhabrot', {
    authorityCapture: {
      "sourceRevision": "0bd35aa1adf866a17d22f4cbff1a3d0597625f7c",
      "fixtureSha256": "553b7e2cee432e4743404d6b4471b35f503952bd637521210db92158dd3fe61a",
      "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)",
      "browser": "159.0.8154.6",
      "size": 8,
      "time": 0.25,
      "seed": 1,
      "frames": 60,
      "frameTimes": "wrap01(time - (frames - 1 - i) / 600)",
      "programStateApplied": true,
      "startedAt": "2026-12-17T08:49:59.956Z",
      "completedAt": "2026-12-17T08:50:00.249Z",
      "sourceFilesVerified": 3558,
      "independentRenderers": 2,
      "readsPerRenderer": 2,
      "surface": {
        "presented": "global_o0_read",
        "write": "global_o0_write"
      },
      "readbacks": [
        {
          "surface": "global_o0_read",
          "sha256": "714f20e64f3b590e64c0e6bc977c41691686b1f1d22e15c0fc2496e0af87f464",
          "repeatSha256": "714f20e64f3b590e64c0e6bc977c41691686b1f1d22e15c0fc2496e0af87f464",
          "independentSha256": "714f20e64f3b590e64c0e6bc977c41691686b1f1d22e15c0fc2496e0af87f464",
          "independentRepeatSha256": "714f20e64f3b590e64c0e6bc977c41691686b1f1d22e15c0fc2496e0af87f464"
        },
        {
          "surface": "global_o0_write",
          "sha256": "56ce840b91a4c6eb2c6c329a9e162acf4eb0f81f49cd989da25a58cee8eeed66",
          "repeatSha256": "56ce840b91a4c6eb2c6c329a9e162acf4eb0f81f49cd989da25a58cee8eeed66",
          "independentSha256": "56ce840b91a4c6eb2c6c329a9e162acf4eb0f81f49cd989da25a58cee8eeed66",
          "independentRepeatSha256": "56ce840b91a4c6eb2c6c329a9e162acf4eb0f81f49cd989da25a58cee8eeed66"
        }
      ],
      "writeCapture": {
        "startedAt": "2026-12-17T08:53:28.274Z",
        "completedAt": "2026-12-17T08:53:28.687Z"
      }
    },
    captureRevision: '2026-12-17-m4-metal-webgl2-0bd35aa1',
    reviewedCandidateRevision: 'f646d5b919f9e971efa3d64a9d55fc7c2bebb2f3e50334bd587d04b9fddec59c',
    candidateSha256: '569305be852a45aac36318eb9e366a4ac6742d0ed4e691cae69e1f20d94141ad',
    fixtureSha256: '553b7e2cee432e4743404d6b4471b35f503952bd637521210db92158dd3fe61a',
    protocol: {
      size: 8, time: 0.25, seed: 1, tolerance: 2, oneShot: 'initial',
      frames: 60, frameTimeStep: 1 / 600, renderer,
    },
    captures: [
      {
        "surface": "global_o0_read",
        "image": "parity/goldens/defaults/points__buddhabrot.golden.png",
        "pngSha256": "742fb07e3e380e83269549766ee90842d4b51df18f7e4810e03a23a3e324a011",
        "rawSha256": "714f20e64f3b590e64c0e6bc977c41691686b1f1d22e15c0fc2496e0af87f464",
        "maxError": 12,
        "meanError": 0.6953125,
        "differingChannels": 27,
        "channelsOverTolerance": 27,
        "pixels": [
          7,
          8,
          23,
          24,
          31,
          48,
          55,
          56,
          63
        ]
      },
      {
        "surface": "global_o0_write",
        "image": "parity/goldens/reviewed/points__buddhabrot.write.png",
        "pngSha256": "530cef89102d0e02ab4c460d596ce3a3112a14b8896f270789b8f8df44370f64",
        "rawSha256": "56ce840b91a4c6eb2c6c329a9e162acf4eb0f81f49cd989da25a58cee8eeed66",
        "maxError": 19,
        "meanError": 0.8515625,
        "differingChannels": 27,
        "channelsOverTolerance": 27,
        "pixels": [
          7,
          8,
          23,
          24,
          31,
          48,
          55,
          56,
          63
        ]
      }
    ],
  }],
  ['points/hydraulic', {
    authorityCapture: {
      "sourceRevision": "0bd35aa1adf866a17d22f4cbff1a3d0597625f7c",
      "fixtureSha256": "829684dd36eba52f34a5eb023bf85e3a83b633ac416c900e8153a3fac8312590",
      "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)",
      "browser": "159.0.8154.6",
      "size": 8,
      "time": 0.25,
      "seed": 1,
      "frames": 60,
      "frameTimes": "wrap01(time - (frames - 1 - i) / 600)",
      "programStateApplied": true,
      "startedAt": "2026-12-17T08:50:01.030Z",
      "completedAt": "2026-12-17T08:50:01.256Z",
      "sourceFilesVerified": 3558,
      "independentRenderers": 2,
      "readsPerRenderer": 2,
      "surface": {
        "presented": "global_o0_read"
      },
      "readbacks": [
        {
          "surface": "global_o0_read",
          "sha256": "52013875bbe4f70d4dda15a05bf3cb73da74fcdab467f30bf8aaafe6def48856",
          "repeatSha256": "52013875bbe4f70d4dda15a05bf3cb73da74fcdab467f30bf8aaafe6def48856",
          "independentSha256": "52013875bbe4f70d4dda15a05bf3cb73da74fcdab467f30bf8aaafe6def48856",
          "independentRepeatSha256": "52013875bbe4f70d4dda15a05bf3cb73da74fcdab467f30bf8aaafe6def48856"
        }
      ]
    },
    captureRevision: '2026-12-17-m4-metal-webgl2-0bd35aa1',
    reviewedCandidateRevision: 'f646d5b919f9e971efa3d64a9d55fc7c2bebb2f3e50334bd587d04b9fddec59c',
    candidateSha256: '03b7f438ac6ff30337178a4c40a4411f1bb54407f1907522d44cdf420556dada',
    fixtureSha256: '829684dd36eba52f34a5eb023bf85e3a83b633ac416c900e8153a3fac8312590',
    protocol: {
      size: 8, time: 0.25, seed: 1, tolerance: 2, oneShot: 'initial',
      frames: 60, frameTimeStep: 1 / 600, renderer,
    },
    visualVerdict: 'The eroded channels match in shape, palette and coverage. Individual particles differ.',
    mechanism: PARTICLE_VISUAL_MATCH,
    review: {
      "authorityCapture": {
        "sourceRevision": "0bd35aa1adf866a17d22f4cbff1a3d0597625f7c",
        "fixtureSha256": "829684dd36eba52f34a5eb023bf85e3a83b633ac416c900e8153a3fac8312590",
        "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)",
        "browser": "159.0.8154.6",
        "size": 128,
        "time": 0.25,
        "seed": 1,
        "frames": 60,
        "frameTimes": "wrap01(time - (frames - 1 - i) / 600)",
        "programStateApplied": true,
        "startedAt": "2026-12-17T08:53:31.100Z",
        "completedAt": "2026-12-17T08:53:31.739Z",
        "sourceFilesVerified": 3558,
        "independentRenderers": 2,
        "readsPerRenderer": 2,
        "surface": {
          "presented": "global_o0_read"
        },
        "readbacks": [
          {
            "surface": "global_o0_read",
            "sha256": "b8c8b7f0520236d952bb92f00a7f993e0b5d799a4ab2acb11314a5d9c98c56a1",
            "repeatSha256": "b8c8b7f0520236d952bb92f00a7f993e0b5d799a4ab2acb11314a5d9c98c56a1",
            "independentSha256": "b8c8b7f0520236d952bb92f00a7f993e0b5d799a4ab2acb11314a5d9c98c56a1",
            "independentRepeatSha256": "b8c8b7f0520236d952bb92f00a7f993e0b5d799a4ab2acb11314a5d9c98c56a1"
          }
        ]
      },
      "size": 128,
      "frames": 60,
      "authority": {
        "surface": "global_o0_read",
        "rawSha256": "b8c8b7f0520236d952bb92f00a7f993e0b5d799a4ab2acb11314a5d9c98c56a1",
        "pngSha256": "b67aa7ffb650348649ec4e72b95df85672021d1e5d6b0f86ddc6600d2f331345"
      },
      "candidate": {
        "rawSha256": "92da80219d6999986f9cc0334107ef40fb8c4e94e720f28c35eec42c41b689a2"
      },
      "candidateCapture": {
        "sourceRevision": "f646d5b919f9e971efa3d64a9d55fc7c2bebb2f3e50334bd587d04b9fddec59c",
        "independentRenderers": 2,
        "readsPerRenderer": 2,
        "captures": [
          {
            "instance": 0,
            "startedAt": "2026-12-17T09:35:54.627Z",
            "finishedAt": "2026-12-17T09:36:09.695Z",
            "readSha256": [
              "92da80219d6999986f9cc0334107ef40fb8c4e94e720f28c35eec42c41b689a2",
              "92da80219d6999986f9cc0334107ef40fb8c4e94e720f28c35eec42c41b689a2"
            ]
          },
          {
            "instance": 1,
            "startedAt": "2026-12-17T09:36:09.695Z",
            "finishedAt": "2026-12-17T09:36:24.489Z",
            "readSha256": [
              "92da80219d6999986f9cc0334107ef40fb8c4e94e720f28c35eec42c41b689a2",
              "92da80219d6999986f9cc0334107ef40fb8c4e94e720f28c35eec42c41b689a2"
            ]
          }
        ]
      },
      "sheetSha256": "99cdb471f16ed44ee9821d825208dcd9acb19130bb4352aa93c13d2b45738d11",
      "maxError": 185,
      "meanError": 0.022430419921875,
      "channelsOverTolerance": 45,
      "bounds": {
        "maxError": 185,
        "meanError": 0.022430419921875,
        "channelsOverTolerance": 45
      }
    },
    captures: [
      {
        "surface": "global_o0_read",
        "image": "parity/goldens/defaults/points__hydraulic.golden.png",
        "pngSha256": "e527eb238deec10a9e0c494e3f66679706a1d44d156952939c568cb09904c6c4",
        "rawSha256": "52013875bbe4f70d4dda15a05bf3cb73da74fcdab467f30bf8aaafe6def48856",
        "maxError": 121,
        "meanError": 3.20703125,
        "differingChannels": 25,
        "channelsOverTolerance": 25,
        "pixels": [
          8,
          9,
          16,
          17,
          18,
          25,
          29,
          32,
          36
        ]
      }
    ],
  }],
  ['points/flock', {
    authorityCapture: {
      "sourceRevision": "0bd35aa1adf866a17d22f4cbff1a3d0597625f7c",
      "fixtureSha256": "486d9d82c79a7872778bdb13d5e89cf92a48405f8c0d952643fd683eab2fd024",
      "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)",
      "browser": "159.0.8154.6",
      "size": 8,
      "time": 0.25,
      "seed": 1,
      "frames": 60,
      "frameTimes": "wrap01(time - (frames - 1 - i) / 600)",
      "programStateApplied": true,
      "startedAt": "2026-12-17T08:50:00.427Z",
      "completedAt": "2026-12-17T08:50:00.589Z",
      "sourceFilesVerified": 3558,
      "independentRenderers": 2,
      "readsPerRenderer": 2,
      "surface": {
        "presented": "global_o0_read"
      },
      "readbacks": [
        {
          "surface": "global_o0_read",
          "sha256": "96a1976665817a68f1050f0da74a9d22ec5335571ea0091ed1b2817de162a2c0",
          "repeatSha256": "96a1976665817a68f1050f0da74a9d22ec5335571ea0091ed1b2817de162a2c0",
          "independentSha256": "96a1976665817a68f1050f0da74a9d22ec5335571ea0091ed1b2817de162a2c0",
          "independentRepeatSha256": "96a1976665817a68f1050f0da74a9d22ec5335571ea0091ed1b2817de162a2c0"
        }
      ]
    },
    captureRevision: '2026-12-17-m4-metal-webgl2-0bd35aa1',
    reviewedCandidateRevision: 'f646d5b919f9e971efa3d64a9d55fc7c2bebb2f3e50334bd587d04b9fddec59c',
    candidateSha256: '6844c992532fdb0adf49866c3ad29c0408c07e8f847298f7c5691d3b6e96dff8',
    fixtureSha256: '486d9d82c79a7872778bdb13d5e89cf92a48405f8c0d952643fd683eab2fd024',
    protocol: {
      size: 8, time: 0.25, seed: 1, tolerance: 2, oneShot: 'initial',
      frames: 60, frameTimeStep: 1 / 600, renderer,
    },
    visualVerdict: 'The curved dotted trails match in colour and density. Individual paths differ.',
    mechanism: PARTICLE_VISUAL_MATCH,
    review: {
      "authorityCapture": {
        "sourceRevision": "0bd35aa1adf866a17d22f4cbff1a3d0597625f7c",
        "fixtureSha256": "486d9d82c79a7872778bdb13d5e89cf92a48405f8c0d952643fd683eab2fd024",
        "renderer": "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)",
        "browser": "159.0.8154.6",
        "size": 128,
        "time": 0.25,
        "seed": 1,
        "frames": 60,
        "frameTimes": "wrap01(time - (frames - 1 - i) / 600)",
        "programStateApplied": true,
        "startedAt": "2026-12-17T08:53:30.453Z",
        "completedAt": "2026-12-17T08:53:31.094Z",
        "sourceFilesVerified": 3558,
        "independentRenderers": 2,
        "readsPerRenderer": 2,
        "surface": {
          "presented": "global_o0_read"
        },
        "readbacks": [
          {
            "surface": "global_o0_read",
            "sha256": "8f8119d676e48c0cfa315681a529667901b50d2cb91cacdd1601e1ca14859cb8",
            "repeatSha256": "8f8119d676e48c0cfa315681a529667901b50d2cb91cacdd1601e1ca14859cb8",
            "independentSha256": "8f8119d676e48c0cfa315681a529667901b50d2cb91cacdd1601e1ca14859cb8",
            "independentRepeatSha256": "8f8119d676e48c0cfa315681a529667901b50d2cb91cacdd1601e1ca14859cb8"
          }
        ]
      },
      "size": 128,
      "frames": 60,
      "authority": {
        "surface": "global_o0_read",
        "rawSha256": "8f8119d676e48c0cfa315681a529667901b50d2cb91cacdd1601e1ca14859cb8",
        "pngSha256": "b4543dee4b6483b898cb42d3ddc62d6bfe1bfb1bda34e2716a84d7bce952106a"
      },
      "candidate": {
        "rawSha256": "ef99af98677ac530fcc9561ad6cd1a18b5bd5d711b2e3fd92a492c5c43dd4115"
      },
      "candidateCapture": {
        "sourceRevision": "f646d5b919f9e971efa3d64a9d55fc7c2bebb2f3e50334bd587d04b9fddec59c",
        "independentRenderers": 2,
        "readsPerRenderer": 2,
        "captures": [
          {
            "instance": 0,
            "startedAt": "2026-12-17T09:35:35.540Z",
            "finishedAt": "2026-12-17T09:35:44.920Z",
            "readSha256": [
              "ef99af98677ac530fcc9561ad6cd1a18b5bd5d711b2e3fd92a492c5c43dd4115",
              "ef99af98677ac530fcc9561ad6cd1a18b5bd5d711b2e3fd92a492c5c43dd4115"
            ]
          },
          {
            "instance": 1,
            "startedAt": "2026-12-17T09:35:44.920Z",
            "finishedAt": "2026-12-17T09:35:54.621Z",
            "readSha256": [
              "ef99af98677ac530fcc9561ad6cd1a18b5bd5d711b2e3fd92a492c5c43dd4115",
              "ef99af98677ac530fcc9561ad6cd1a18b5bd5d711b2e3fd92a492c5c43dd4115"
            ]
          }
        ]
      },
      "sheetSha256": "9e4ac021d7600ab128d9267878252c92cf54c6c991ae3f940fd51f16e4a86179",
      "maxError": 243,
      "meanError": 1.8626861572265625,
      "channelsOverTolerance": 3127,
      "bounds": {
        "maxError": 243,
        "meanError": 1.8626861572265625,
        "channelsOverTolerance": 3127
      }
    },
    captures: [
      {
        "surface": "global_o0_read",
        "image": "parity/goldens/defaults/points__flock.golden.png",
        "pngSha256": "b480d915fc0f71898b72cb062459d8071b17797a3a288bfa55f9c5ca4fa65934",
        "rawSha256": "96a1976665817a68f1050f0da74a9d22ec5335571ea0091ed1b2817de162a2c0",
        "maxError": 203,
        "meanError": 39.02734375,
        "differingChannels": 136,
        "channelsOverTolerance": 134,
        "pixels": [
          1,
          2,
          4,
          5,
          6,
          7,
          9,
          10,
          11,
          12,
          15,
          16,
          17,
          18,
          19,
          20,
          21,
          22,
          23,
          24,
          26,
          27,
          28,
          29,
          30,
          31,
          32,
          33,
          34,
          35,
          36,
          37,
          38,
          39,
          40,
          41,
          42,
          43,
          44,
          46,
          47,
          48,
          49,
          50,
          52,
          53,
          54,
          55,
          56,
          57,
          58,
          59,
          60,
          61,
          62,
          63
        ]
      }
    ],
  }],
])

export const NEAR_CASE_IDS = Object.freeze([...POLICIES.keys()])

const sha256 = (value) => createHash('sha256').update(value).digest('hex')
// The recorded fixture hash is of the committed LF bytes. A checkout that converts
// line endings (Git for Windows' default autocrlf) holds the same program.
const fixtureSha256Of = (source) => sha256(source.replace(/\r\n/g, '\n'))

function expectedReview(policy) {
  return {
    accepted: true,
    policy: policy.captureRevision,
    reviewedCandidateRevision: policy.reviewedCandidateRevision,
    candidateSha256: policy.candidateSha256,
    fixtureSha256: policy.fixtureSha256,
    authorityRevision,
    authorityCapture: structuredClone(policy.authorityCapture),
    protocol: { ...policy.protocol },
    visualVerdict: policy.visualVerdict ?? 'indistinguishable at native size',
    ...(policy.mechanism ? { mechanism: policy.mechanism } : {}),
    ...(policy.review ? { review: structuredClone(policy.review) } : {}),
    surfaces: policy.captures.map(({ differingChannels, channelsOverTolerance, pixels, ...capture }) => ({
      ...capture,
      exact: false, pass: false,
      differingChannels, channelsOverTolerance,
      differingPixels: pixels.length, pixels: [...pixels],
      bounds: {
        maxError: capture.maxError, meanError: capture.meanError,
        differingChannels, channelsOverTolerance,
        differingPixels: pixels.length, pixels: [...pixels],
      },
    })),
  }
}

function matchesProtocol(policy, meta) {
  const { protocol } = policy
  return policy.authorityCapture.sourceRevision === authorityRevision && meta?.size === protocol.size && meta.time === protocol.time &&
    meta.seed === protocol.seed && meta.tolerance === protocol.tolerance &&
    (meta.oneShot ?? 'initial') === protocol.oneShot
}

// Only these reviewed bytes qualify. Any changed candidate or capture needs a new
// review. Each review binds to the pinned authority itself: the evidence records the
// authority revision it was reviewed at, and its authority capture must come from
// that same source. A review bound to any other revision fails before the byte
// comparison. The summary's sourceRevision is the candidate pin, which moves with
// the port and is never the reviewed authority.
export function validateNearReview(caseId, review, meta) {
  const policy = POLICIES.get(caseId)
  return policy !== undefined && matchesProtocol(policy, meta) &&
    review?.authorityRevision === authorityRevision &&
    review.authorityCapture?.sourceRevision === review.authorityRevision &&
    isDeepStrictEqual(review, expectedReview(policy))
}

export async function reviewedNearComparison({ id: caseId, actual, source, meta, reference, authorityRevision: authority }) {
  const policy = POLICIES.get(caseId)
  if (!policy || !matchesProtocol(policy, meta) || authority !== authorityRevision ||
      fixtureSha256Of(source) !== policy.fixtureSha256 || sha256(actual) !== policy.candidateSha256 ||
      reference?.sha256 !== policy.captures[0].pngSha256 || reference.captureRevision !== policy.captureRevision ||
      reference.provenance !== 'recorded') return null

  const review = expectedReview(policy)
  for (const capture of review.surfaces) {
    const path = resolve(root, capture.image)
    if (sha256(await readFile(path)) !== capture.pngSha256) return null
    const expected = await readPng(path)
    if (expected.width !== policy.protocol.size || expected.height !== policy.protocol.size ||
        sha256(expected.data) !== capture.rawSha256) return null
    const measured = compareRgba8(actual, expected.data, policy.protocol.tolerance)
    for (const key of ['exact', 'pass', 'maxError', 'meanError', 'differingChannels', 'channelsOverTolerance']) {
      if (measured[key] !== capture[key]) return null
    }
    const changedPixels = []
    for (let pixel = 0; pixel < actual.length / 4; pixel += 1) {
      if (actual[pixel * 4 + 3] !== expected.data[pixel * 4 + 3]) return null
      if ([0, 1, 2].some((channel) => actual[pixel * 4 + channel] !== expected.data[pixel * 4 + channel])) {
        changedPixels.push(pixel)
      }
    }
    if (!isDeepStrictEqual(changedPixels, capture.pixels)) return null
  }
  return review
}
