import test from 'node:test'
import assert from 'node:assert/strict'

import * as snapshot from '../src/effects/generated/upstream-snapshot.js'

const {
  UPSTREAM_REVISION,
  effectRecords,
  eligibleEffectIds,
  excludedEffects,
  sourceEffectIds,
} = snapshot

const EXPECTED_IDS = [
  'classicNoisedeck/bitEffects',
  'classicNoisedeck/colorLab',
  'classicNoisedeck/effects',
  'classicNoisedeck/fractal',
  'classicNoisedeck/glitch',
  'classicNoisedeck/lensDistortion',
  'classicNoisedeck/shapeMixer',
  'classicNoisedeck/shapes3d',
  'filter/adjust',
  'filter/bloom',
  'filter/blur',
  'filter/bulge',
  'filter/celShading',
  'filter/cellRefract',
  'filter/channel',
  'filter/chroma',
  'filter/chromaticAberration',
  'filter/chrome',
  'filter/clouds',
  'filter/colorReplace',
  'filter/convolutionFeedback',
  'filter/corrupt',
  'filter/craquelure',
  'filter/crt',
  'filter/degauss',
  'filter/deriv',
  'filter/directionalBlur',
  'filter/dither',
  'filter/edge',
  'filter/emboss',
  'filter/extrude',
  'filter/feedback',
  'filter/fibers',
  'filter/flipMirror',
  'filter/fxaa',
  'filter/glowingEdge',
  'filter/glyphMap',
  'filter/grade',
  'filter/grain',
  'filter/grime',
  'filter/halftone',
  'filter/hatch',
  'filter/highPass',
  'filter/historicPalette',
  'filter/invert',
  'filter/kaleido',
  'filter/lens',
  'filter/lensFlare',
  'filter/lensWarp',
  'filter/lightLeak',
  'filter/lighting',
  'filter/lowPoly',
  'filter/median',
  'filter/morphology',
  'filter/mosaicTiles',
  'filter/motionBlur',
  'filter/normalMap',
  'filter/normalize',
  'filter/octaveWarp',
  'filter/oilPaint',
  'filter/osd',
  'filter/outline',
  'filter/palette',
  'filter/parallax',
  'filter/patchwork',
  'filter/photocopy',
  'filter/pinch',
  'filter/pixelSort',
  'filter/pixels',
  'filter/plasticWrap',
  'filter/polar',
  'filter/pondRipples',
  'filter/posterize',
  'filter/prismaticAberration',
  'filter/refract',
  'filter/reindex',
  'filter/relief',
  'filter/repeat',
  'filter/reverb',
  'filter/ridge',
  'filter/rotate',
  'filter/scale',
  'filter/scanlineError',
  'filter/scatter',
  'filter/scratches',
  'filter/scroll',
  'filter/seamless',
  'filter/sharpen',
  'filter/simpleAberration',
  'filter/sine',
  'filter/skew',
  'filter/smooth',
  'filter/smoothstep',
  'filter/snow',
  'filter/sobel',
  'filter/spatter',
  'filter/spinBlur',
  'filter/spiral',
  'filter/spookyTicker',
  'filter/stamp',
  'filter/step',
  'filter/stipple',
  'filter/strayHair',
  'filter/strokes',
  'filter/temporalAberration',
  'filter/tetraColorArray',
  'filter/tetraCosine',
  'filter/text',
  'filter/texture',
  'filter/threshold',
  'filter/tile',
  'filter/tint',
  'filter/translate',
  'filter/tunnel',
  'filter/unsharpMask',
  'filter/vaseline',
  'filter/vignette',
  'filter/warp',
  'filter/watercolor',
  'filter/waves',
  'filter/wind',
  'filter/wobble',
  'filter/wormhole',
  'filter/zoomBlur',
  'filter3d/flow3d',
  'filter3d/palette3d',
  'mixer/alphaMask',
  'mixer/applyMode',
  'mixer/blendMode',
  'mixer/cellSplit',
  'mixer/centerMask',
  'mixer/channelCombine',
  'mixer/coalesce',
  'mixer/composite',
  'mixer/distortion',
  'mixer/focusBlur',
  'mixer/mashup',
  'mixer/patternMix',
  'mixer/shadow',
  'mixer/shapeMask',
  'mixer/split',
  'mixer/thresholdMix',
  'mixer/uvRemap',
  'points/attractor',
  'points/buddhabrot',
  'points/dla',
  'points/flock',
  'points/flow',
  'points/heightGrid',
  'points/hydraulic',
  'points/lenia',
  'points/life',
  'points/physarum',
  'points/physical',
  'render/loopBegin',
  'render/loopEnd',
  'render/meshLoader',
  'render/meshRender',
  'render/pointsBillboardRender',
  'render/pointsEmit',
  'render/pointsRender',
  'render/render3d',
  'render/renderCubemap3d',
  'render/renderCubemapSurface',
  'render/renderLandscape3d',
  'render/renderLit3d',
  'synth/bitwise',
  'synth/cell',
  'synth/cellularAutomata',
  'synth/curl',
  'synth/gabor',
  'synth/gradient',
  'synth/julia',
  'synth/mandala',
  'synth/mandelbrot',
  'synth/media',
  'synth/mnca',
  'synth/modPattern',
  'synth/navierStokes',
  'synth/newton',
  'synth/noise',
  'synth/osc2d',
  'synth/pattern',
  'synth/perlin',
  'synth/polygon',
  'synth/reactionDiffusion',
  'synth/remap',
  'synth/roll',
  'synth/sacredGeometry',
  'synth/scope',
  'synth/shape',
  'synth/solid',
  'synth/spectrum',
  'synth/subdivide',
  'synth/testPattern',
  'synth3d/cell3d',
  'synth3d/cellularAutomata3d',
  'synth3d/flythrough3d',
  'synth3d/fractal3d',
  'synth3d/heightmap3d',
  'synth3d/noise3d',
  'synth3d/reactionDiffusion3d',
  'synth3d/shape3d',
  'tiles/abaloneSteps',
  'tiles/bullseyeBrick',
  'tiles/cairoFan',
  'tiles/caneSeat',
  'tiles/cedarHemp',
  'tiles/chairInflation',
  'tiles/chevronFolds',
  'tiles/columnarTide',
  'tiles/compoundEye',
  'tiles/coolingFins',
  'tiles/copperCross',
  'tiles/corrugatedTiles',
  'tiles/crossStitch',
  'tiles/cubicBores',
  'tiles/cutworkGrid',
  'tiles/dovetailDance',
  'tiles/dragonflyGlass',
  'tiles/duneRidges',
  'tiles/elongatedCells',
  'tiles/fibonacciRain',
  'tiles/foldedIslands',
  'tiles/fourfoldCrease',
  'tiles/goldenKiln',
  'tiles/granadaBraid',
  'tiles/greatCircles',
  'tiles/gyroidFolds',
  'tiles/hexRelay',
  'tiles/hexagonalCrystals',
  'tiles/hexagonalWells',
  'tiles/honeyArmour',
  'tiles/ikatFlight',
  'tiles/interferenceGrille',
  'tiles/irisBank',
  'tiles/janusArcade',
  'tiles/kelvinCells',
  'tiles/kilimHorns',
  'tiles/kiteQuartet',
  'tiles/linkedTori',
  'tiles/lotusPods',
  'tiles/mengerVoids',
  'tiles/mirrorDisk',
  'tiles/moonHareTriad',
  'tiles/morphoVeil',
  'tiles/nestedCages',
  'tiles/oakHerringbone',
  'tiles/obliqueBlocks',
  'tiles/octahedralShells',
  'tiles/octaveLock',
  'tiles/octetTruss',
  'tiles/opalFoam',
  'tiles/owlParliament',
  'tiles/paddyTerraces',
  'tiles/pantiles',
  'tiles/peacockMail',
  'tiles/piercedDuodecagon',
  'tiles/pinwheelSplit',
  'tiles/pistonGrid',
  'tiles/pivotCountry',
  'tiles/pivotSquares',
  'tiles/pleatedDrums',
  'tiles/porcelainFret',
  'tiles/powerDiagram',
  'tiles/prismNet',
  'tiles/pulseGrid',
  'tiles/pythagoras',
  'tiles/quarterTurns',
  'tiles/radialPress',
  'tiles/reciprocalOgee',
  'tiles/reefKnot',
  'tiles/rhombicTransit',
  'tiles/ribbedBond',
  'tiles/rookery',
  'tiles/saddleStack',
  'tiles/saltPans',
  'tiles/shellExchange',
  'tiles/shoalCut',
  'tiles/silicaWheel',
  'tiles/silverWindow',
  'tiles/smithFold',
  'tiles/sphereStrings',
  'tiles/spiralTreads',
  'tiles/steppedGables',
  'tiles/steppedPyramids',
  'tiles/stippleWaves',
  'tiles/stomata',
  'tiles/tetrahedralHoneycomb',
  'tiles/tidalFans',
  'tiles/triadCourt',
  'tiles/triadicRift',
  'tiles/triangularPrisms',
  'tiles/triskelionInlay',
  'tiles/truchetPipes',
  'tiles/tulipVault',
  'tiles/turquoiseFault',
  'tiles/twelveChimes',
  'tiles/twillShift',
  'tiles/vaultGlass',
  'tiles/vaultedGrid',
  'tiles/velvetPaws',
  'tiles/vesperCuts',
  'vj/afterimageCourt',
  'vj/amberFault',
  'vj/asterion',
  'vj/axonCloud',
  'vj/binaryReef',
  'vj/blackIce',
  'vj/cardioidRelay',
  'vj/cathedralLung',
  'vj/causticCrown',
  'vj/chlorophyll',
  'vj/chromaticHarp',
  'vj/chrysalisPassage',
  'vj/clearInterval',
  'vj/coilExchange',
  'vj/crownOfEyes',
  'vj/crystalEngine',
  'vj/cubicOracle',
  'vj/deepSignal',
  'vj/deltaGate',
  'vj/departureBoard',
  'vj/doubleHorizon',
  'vj/dreamRay',
  'vj/dreamViaduct',
  'vj/drosteArcade',
  'vj/drownedFresco',
  'vj/endlessOssuary',
  'vj/endlessPrint',
  'vj/eventHorizon',
  'vj/fernCrown',
  'vj/foldingGem',
  'vj/frostVault',
  'vj/glassHive',
  'vj/glassRain',
  'vj/gordianCurrent',
  'vj/gyroidLantern',
  'vj/helixLadder',
  'vj/horizonBloom',
  'vj/hornedSentinel',
  'vj/infiniteAbacus',
  'vj/infinityEngine',
  'vj/ionNautilus',
  'vj/irisRelay',
  'vj/jadeThroat',
  'vj/jellyCircuit',
  'vj/jellyShepherd',
  'vj/lacunaChoir',
  'vj/lastMeridian',
  'vj/lightningAtlas',
  'vj/liquidFlake',
  'vj/liquidSplice',
  'vj/machinePsalm',
  'vj/magmaLace',
  'vj/magneticBloom',
  'vj/mercuryLock',
  'vj/mirrorMoth',
  'vj/motherOfPearl',
  'vj/negativeSun',
  'vj/nightFerry',
  'vj/opalineDrift',
  'vj/oracleBeetle',
  'vj/orbitScript',
  'vj/orreryFrieze',
  'vj/parallaxInk',
  'vj/peacockDial',
  'vj/petrolCathedral',
  'vj/plasmaScript',
  'vj/prismSwarm',
  'vj/prismaticLift',
  'vj/pulsarBraid',
  'vj/quasarMuzzle',
  'vj/rainGate',
  'vj/ribbonAurora',
  'vj/riftLens',
  'vj/rollerGhost',
  'vj/rootMemory',
  'vj/saffronStatic',
  'vj/sapphireAtrium',
  'vj/serpentBanner',
  'vj/serratedSun',
  'vj/silkVortex',
  'vj/solarFloe',
  'vj/solarWhisk',
  'vj/spectralAccordion',
  'vj/sphericalLoom',
  'vj/splitReliquary',
  'vj/sporeChoir',
  'vj/squidChoir',
  'vj/synapticWell',
  'vj/tessera',
  'vj/threeSisters',
  'vj/tidalCrucible',
  'vj/timeMosaic',
  'vj/trinaryRising',
  'vj/vanishingCity',
  'vj/veiledGiant',
  'vj/velvetAtom',
  'vj/venusComb',
  'vj/vitreousSeed',
  'vj/waterClock',
  'vj/wovenDiamond',
]

const EXPECTED_ITERATED = [
  'filter/convolutionFeedback',
  'filter/feedback',
  'filter/motionBlur',
  'filter/temporalAberration',
  'filter3d/flow3d',
  'points/attractor',
  'points/buddhabrot',
  'points/dla',
  'points/flock',
  'points/flow',
  'points/hydraulic',
  'points/lenia',
  'points/life',
  'points/physarum',
  'points/physical',
  'render/loopBegin',
  'render/pointsBillboardRender',
  'render/pointsEmit',
  'render/pointsRender',
  'synth/cellularAutomata',
  'synth/mnca',
  'synth/navierStokes',
  'synth/reactionDiffusion',
  'synth3d/cellularAutomata3d',
  'synth3d/reactionDiffusion3d',
]

test('upstream snapshot imports the exact wave F source tree with no exclusions', () => {
  assert.equal(UPSTREAM_REVISION, '0bd35aa1adf866a17d22f4cbff1a3d0597625f7c')
  assert.deepEqual(eligibleEffectIds, EXPECTED_IDS)
  assert.deepEqual(
    Object.fromEntries(['classicNoisedeck', 'filter', 'filter3d', 'mixer', 'points', 'render', 'synth', 'synth3d', 'tiles', 'vj'].map((namespace) => [
      namespace,
      eligibleEffectIds.filter((id) => id.startsWith(`${namespace}/`)).length,
    ])),
    { classicNoisedeck: 8, filter: 116, filter3d: 2, mixer: 17, points: 11, render: 12, synth: 29, synth3d: 8, tiles: 100, vj: 100 },
  )
  assert.deepEqual(excludedEffects, {})
  assert.deepEqual(sourceEffectIds, EXPECTED_IDS)
})

test('upstream snapshot preserves parity-critical definition metadata', () => {
  const byId = new Map(effectRecords.map((record) => [record.id, record]))
  assert.equal(byId.get('synth/cell').description, 'Cellular/Voronoi noise with selectable cell shapes')
  const adjust = byId.get('filter/adjust')
  assert.equal(adjust.params.mode.default, 0)
  assert.deepEqual(adjust.params.mode.choices, { rgb: 0, hsv: 1, oklab: 2, oklch: 3 })
  assert.deepEqual(adjust.passes[0].inputs, { inputTex: 'inputTex' })

  const noise = byId.get('synth/noise')
  assert.equal(noise.params.type.define, 'NOISE_TYPE')
  assert.equal(noise.params.loopOffset.define, 'LOOP_OFFSET')
  assert.equal(noise.params.colorMode.default, 1)

  const blend = byId.get('mixer/blendMode')
  assert.deepEqual(blend.passes[0].inputs, { inputTex: 'inputTex', tex: 'blendTex' })
  assert.equal(blend.params.mode.choices.screen, 13)

  const media = byId.get('synth/media')
  assert.equal(media.externalTexture, 'imageTex')
  assert.equal(media.params.imageSize.type, 'vec2')

  const text = byId.get('filter/text')
  assert.equal(text.externalTexture, 'textTex')
  assert.equal(text.params.text.type, 'string')
  assert.equal(text.params.text.default, 'Hello World')

  const channel = byId.get('filter/channel')
  assert.deepEqual(channel.params.channel.choices, { r: 0, g: 1, b: 2, a: 3 })
  assert.equal(channel.params.channel.default, 'channel.r')

  const pondRipples = byId.get('filter/pondRipples')
  assert.equal(pondRipples.params.speed.type, 'int')
  assert.equal(pondRipples.params.speed.default, 0)
  assert.equal(pondRipples.params.speed.uniform, 'speed')
  assert.equal(pondRipples.params.speed.min, -5)
  assert.equal(pondRipples.params.speed.max, 5)

  const volumeNoise = byId.get('synth3d/noise3d')
  assert.equal(volumeNoise.domain, 'volume-generator')
  assert.equal(volumeNoise.outputTex3d, 'volumeCache')
  assert.equal(volumeNoise.outputGeo, 'geoBuffer')
  assert.deepEqual(volumeNoise.passes[0].viewport.height,
    { param: 'volumeSize', power: 2, default: 4096 })

  const volumeRenderer = byId.get('render/render3d')
  assert.equal(volumeRenderer.domain, 'volume-renderer')
  assert.equal(volumeRenderer.outputTex3d, 'inputTex3d')
  assert.equal(volumeRenderer.outputGeo, 'screenGeoBuffer')

  assert.equal(byId.get('render/loopBegin').loopRole, 'begin')
  assert.equal(byId.get('render/loopEnd').loopRole, 'end')

  const landscape = byId.get('render/renderLandscape3d')
  assert.equal(landscape.params.filtering.type, 'int')
  assert.equal(landscape.params.filtering.default, 1)
  assert.equal(landscape.params.filtering.define, 'FILTERING')
  assert.deepEqual(landscape.params.filtering.choices, { isosurface: 0, voxel: 1 })
})

test('stateful and particle records carry CPU iteration metadata', () => {
  const byId = new Map(effectRecords.map((record) => [record.id, record]))
  const iterated = effectRecords.filter((record) => record.iterated === true).map((record) => record.id)
  assert.deepEqual(iterated, EXPECTED_ITERATED)
  for (const id of EXPECTED_ITERATED) {
    const param = byId.get(id).params.iterationCount
    assert.deepEqual(param, { type: 'int', default: 60, min: 0, max: 10000, cpuOnly: true })
  }
  assert.equal(byId.get('synth/reactionDiffusion').passes[0].repeat, 'iterations')
  assert.equal(byId.get('synth/navierStokes').passes[3].repeat, 'iterations')
  assert.equal(byId.get('render/pointsEmit').passes[0].drawBuffers, 3)
  const lifeAgent = byId.get('points/life').passes.find((pass) => pass.name === 'agent')
  assert.equal(lifeAgent.drawBuffers, 4)
  assert.equal(lifeAgent.inputs.baseColorTex, 'global_life_base_color')
  // Reference 0ed489ec split `deposit` into per-viewMode clones (deposit_0/1/2) alongside the
  // new depthKeys/depthMerge/spriteMean(Tiles)/clearDefocus/depositDefocus passes that precede
  // it in the list, so the additive-blend deposit pass is found by name, not position.
  assert.deepEqual(byId.get('render/pointsBillboardRender').passes.find((pass) => pass.name === 'deposit_0').conditions,
    { runIf: [{ uniform: 'blendMode', equals: 0 }, { uniform: 'viewMode', equals: 0 }] })
  assert.deepEqual(byId.get('synth/cellularAutomata').textures.global_ca_state.width,
    { screenDivide: 'zoom', default: 32 })
  assert.deepEqual(byId.get('render/pointsEmit').textures.global_xyz,
    { width: { param: 'stateSize', default: 256 }, height: { param: 'stateSize', default: 256 }, format: 'rgba32f' })
  assert.equal(byId.get('render/pointsEmit').outputXyz, 'global_xyz')
  assert.equal(byId.get('filter/feedback').kind, 'filter')
  assert.equal(byId.get('filter/temporalAberration').kind, 'filter')
  assert.equal(byId.get('points/flock').kind, 'filter')
  assert.equal(byId.get('render/pointsRender').kind, 'filter')
  assert.equal(byId.get('synth/reactionDiffusion').kind, 'generator')
  // points/life's forceMatrix is a fixed 8x8 lookup texture (internal, not image-shaped),
  // unlike filter/wormhole's canvas-relative "100%" accumulator, which stays a real
  // (mixer-classified) own-texture reference exactly as already shipped.
  assert.equal(byId.get('points/life').kind, 'filter')
  assert.equal(byId.get('filter/wormhole').kind, 'mixer')
  // `inferKind`'s old surface-param exemption existed only to force render/pointsBillboardRender
  // to `filter` (its `spriteTex` is a real `type: 'surface'` param). Removing that exemption
  // entirely and adding an explicit points/render namespace shortcut instead corrected 12
  // pre-existing filter/* effects that had no surface params at all (their old `mixer` label was
  // an artifact of the exemption's predecessor rule tripping on internal `_scratch` pass inputs),
  // while leaving 6 other pre-existing mixer/* effects - which DO reference a genuine
  // second-surface param - correctly unchanged. Pinned individually so a future regeneration
  // can't silently flip any of them.
  assert.equal(byId.get('render/pointsBillboardRender').kind, 'filter')
  for (const id of ['filter/bloom', 'filter/chrome', 'filter/highPass', 'filter/oilPaint',
    'filter/photocopy', 'filter/plasticWrap', 'filter/relief', 'filter/smooth', 'filter/stamp',
    'filter/strokes', 'filter/unsharpMask', 'filter/watercolor']) {
    assert.equal(byId.get(id).kind, 'filter', id)
  }
  for (const id of ['mixer/coalesce', 'mixer/composite',
    'classicNoisedeck/shapeMixer', 'filter/lighting', 'filter/parallax']) {
    assert.equal(byId.get(id).kind, 'mixer', id)
  }
  assert.equal('stateful' in excludedEffects, false)
  assert.equal('particles' in excludedEffects, false)
  assert.equal('control' in excludedEffects, false)
  assert.equal('mesh' in excludedEffects, false)
})

// --- inventory record invariants -------------------------------------------------
// The generators emit one record per eligible effect; a duplicate, missing, or
// half-projected record must never reach consumers (catalog.js, parity summaries).
// `inventoryViolations` encodes those expectations once so both the live snapshot
// and the synthetic negative controls below are checked by the same rules.

const ID_PATTERN = /^[a-z][A-Za-z0-9]*\/[A-Za-z][A-Za-z0-9]*$/
const PASS_NAME_PATTERN = /^[A-Za-z0-9_]+$/
const DEFINE_PATTERN = /^[A-Z][A-Z0-9_]*$/
const UNIFORM_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
const KNOWN_KINDS = new Set(['generator', 'filter', 'mixer'])
const KNOWN_DOMAINS = new Set([
  'image', 'loop-begin', 'loop-end', 'volume-filter', 'volume-generator', 'volume-renderer',
])
const KNOWN_PARAM_TYPES = new Set([
  'boolean', 'color', 'float', 'geometry', 'int', 'mat3', 'member', 'palette', 'string',
  'surface', 'vec2', 'vec3', 'vec4', 'volume',
])
const SIZE_DRIVERS = ['param', 'screenDivide']

function sizeViolations(id, textureName, slot, spec) {
  const problems = []
  const where = `${id}/${textureName}.${slot}`
  if (typeof spec === 'string') {
    if (spec.trim() === '') problems.push(`${where} is an empty size string`)
  } else if (typeof spec === 'number') {
    if (!Number.isInteger(spec) || spec < 1) problems.push(`${where} is not a positive integer`)
  } else if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
    // Exactly one driver picks the size; `power` only scales a `param` driver.
    const drivers = SIZE_DRIVERS.filter((key) => key in spec)
    if (drivers.length !== 1) problems.push(`${where} has ${drivers.length} size drivers`)
    if (typeof spec.default !== 'number') problems.push(`${where} has no numeric default`)
    const driver = drivers[0]
    if (driver === 'param' && typeof spec.param !== 'string') problems.push(`${where}.param is not a name`)
    if (driver === 'screenDivide' && typeof spec.screenDivide !== 'string') problems.push(`${where}.screenDivide is not a name`)
    if ('power' in spec) {
      if (driver !== 'param') problems.push(`${where} has power without a param driver`)
      if (!Number.isInteger(spec.power) || spec.power < 1) problems.push(`${where}.power is not a positive integer`)
    }
  } else {
    problems.push(`${where} is not a string, number, or spec object`)
  }
  return problems
}

function inventoryViolations(records) {
  const problems = []
  const seen = new Set()
  records.forEach((record, index) => {
    if (!record || typeof record !== 'object') {
      problems.push(`record ${index} is not an object`)
      return
    }
    const id = record.id
    const label = typeof id === 'string' ? id : `record ${index}`
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
      problems.push(`record ${index} has malformed id ${JSON.stringify(id)}`)
    } else {
      if (seen.has(id)) problems.push(`duplicate id ${id}`)
      seen.add(id)
      if (id !== `${record.namespace}/${record.directoryName}`) {
        problems.push(`${id} disagrees with namespace/directoryName`)
      }
    }
    for (const key of ['name', 'func', 'description']) {
      if (typeof record[key] !== 'string' || record[key].trim() === '') {
        problems.push(`${label} has no usable ${key}`)
      }
    }
    if (!KNOWN_KINDS.has(record.kind)) problems.push(`${label} has unknown kind ${record.kind}`)
    if (!KNOWN_DOMAINS.has(record.domain)) problems.push(`${label} has unknown domain ${record.domain}`)
    if (!Array.isArray(record.tags)) problems.push(`${label} has no tags array`)
    else if (record.tags.some((tag) => typeof tag !== 'string' || tag.trim() === '')) {
      problems.push(`${label} has a malformed tag`)
    }
    if (record.externalTexture !== null && typeof record.externalTexture !== 'string') {
      problems.push(`${label} has a non-string externalTexture`)
    }
    if (!record.textures || typeof record.textures !== 'object' || Array.isArray(record.textures)) {
      problems.push(`${label} has no textures object`)
    } else {
      for (const [textureName, texture] of Object.entries(record.textures)) {
        if (!texture || typeof texture !== 'object' || Array.isArray(texture)) {
          problems.push(`${label} texture ${textureName} is not an object`)
          continue
        }
        if (!PASS_NAME_PATTERN.test(textureName)) problems.push(`${label} has a malformed texture name ${textureName}`)
        // A texture must carry a pixel format, or explicit dimensions to derive one.
        if (typeof texture.format !== 'string' && !('width' in texture) && !('height' in texture)) {
          problems.push(`${label}/${textureName} has neither format nor dimensions`)
        }
        for (const slot of ['width', 'height']) {
          if (slot in texture) problems.push(...sizeViolations(label, textureName, slot, texture[slot]))
        }
      }
    }
    const params = record.params
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
      problems.push(`${label} has no params object`)
    } else {
      for (const [name, param] of Object.entries(params)) {
        if (!PASS_NAME_PATTERN.test(name)) problems.push(`${label} has a malformed param name ${name}`)
        if (!param || typeof param !== 'object' || Array.isArray(param)) {
          problems.push(`${label}:${name} is not a param object`)
          continue
        }
        if (!KNOWN_PARAM_TYPES.has(param.type)) problems.push(`${label}:${name} has unknown type ${param.type}`)
        if (!Object.hasOwn(param, 'default')) problems.push(`${label}:${name} lacks a default`)
        if (param.type === 'int' && typeof param.default === 'number' && !Number.isInteger(param.default)) {
          problems.push(`${label}:${name} has a non-integer int default`)
        }
        if (typeof param.min === 'number' && typeof param.max === 'number') {
          if (param.min > param.max) problems.push(`${label}:${name} has min ${param.min} > max ${param.max}`)
          if (typeof param.default === 'number' && (param.default < param.min || param.default > param.max)) {
            problems.push(`${label}:${name} default ${param.default} is outside [${param.min}, ${param.max}]`)
          }
        }
        if (param.define !== undefined && !DEFINE_PATTERN.test(String(param.define))) {
          problems.push(`${label}:${name} has a malformed define ${param.define}`)
        }
        if (param.uniform !== undefined && !UNIFORM_PATTERN.test(String(param.uniform))) {
          problems.push(`${label}:${name} has a malformed uniform ${param.uniform}`)
        }
        if (param.choices !== undefined) {
          const entries = param.choices && typeof param.choices === 'object' && !Array.isArray(param.choices)
            ? Object.entries(param.choices)
            : null
          if (entries === null) {
            problems.push(`${label}:${name} has a non-object choices table`)
          } else if (entries.length === 0) {
            problems.push(`${label}:${name} has an empty choices table`)
          } else {
            for (const [choiceLabel, choiceValue] of entries) {
              if (choiceValue === null) {
                // Section headers are spelled with a trailing colon; any other null
                // would project as an unselectable value.
                if (!choiceLabel.endsWith(':')) {
                  problems.push(`${label}:${name} has a null choice ${JSON.stringify(choiceLabel)}`)
                }
                continue
              }
              if (typeof choiceValue !== 'number' && typeof choiceValue !== 'string') {
                problems.push(`${label}:${name} choice ${choiceLabel} has an unsupported value`)
              }
            }
            const numeric = entries.map(([, value]) => value).filter((value) => typeof value === 'number')
            if (numeric.length !== new Set(numeric).size) problems.push(`${label}:${name} repeats choice values`)
          }
        }
      }
    }
    if (!Array.isArray(record.passes) || record.passes.length === 0) {
      problems.push(`${label} has no passes`)
    } else {
      const passNames = new Set()
      for (const pass of record.passes) {
        if (!pass || typeof pass !== 'object' || Array.isArray(pass)) {
          problems.push(`${label} has a non-object pass`)
          continue
        }
        if (typeof pass.name !== 'string' || !PASS_NAME_PATTERN.test(pass.name)) {
          problems.push(`${label} has a pass with a malformed name ${JSON.stringify(pass.name)}`)
        } else if (passNames.has(pass.name)) {
          problems.push(`${label} repeats the pass name ${pass.name}`)
          passNames.add(pass.name)
        } else {
          passNames.add(pass.name)
        }
        if (typeof pass.program !== 'string' || pass.program.trim() === '') {
          problems.push(`${label}/${pass.name} has no program`)
        }
        if (pass.inputs !== undefined) {
          if (!pass.inputs || typeof pass.inputs !== 'object' || Array.isArray(pass.inputs)) {
            problems.push(`${label}/${pass.name} has a non-object inputs map`)
          } else {
            for (const [slot, target] of Object.entries(pass.inputs)) {
              if (typeof target !== 'string' || target.trim() === '') {
                problems.push(`${label}/${pass.name} input ${slot} has no target`)
              }
            }
          }
        }
        if (pass.drawBuffers !== undefined && (!Number.isInteger(pass.drawBuffers) || pass.drawBuffers < 1)) {
          problems.push(`${label}/${pass.name} has an invalid drawBuffers ${pass.drawBuffers}`)
        }
        if (pass.repeat !== undefined && pass.repeat !== 'iterations'
          && (!Number.isInteger(pass.repeat) || pass.repeat < 1)) {
          problems.push(`${label}/${pass.name} has an invalid repeat ${pass.repeat}`)
        }
        if (pass.conditions !== undefined) {
          if (!pass.conditions || typeof pass.conditions !== 'object' || Array.isArray(pass.conditions)) {
            problems.push(`${label}/${pass.name} has a non-object conditions map`)
          } else {
            for (const [gate, list] of Object.entries(pass.conditions)) {
              if (gate !== 'runIf' && gate !== 'skipIf') problems.push(`${label}/${pass.name} has an unknown gate ${gate}`)
              if (!Array.isArray(list)) {
                problems.push(`${label}/${pass.name} gate ${gate} is not an array`)
                continue
              }
              for (const condition of list) {
                if (!condition || typeof condition.uniform !== 'string') {
                  problems.push(`${label}/${pass.name} gate ${gate} has an unnamed uniform`)
                  continue
                }
                // A gate on an undeclared uniform would never match at runtime.
                const declared = params && typeof params === 'object'
                  && (Object.hasOwn(params, condition.uniform)
                    || Object.values(params).some((param) => param && param.uniform === condition.uniform))
                if (!declared) {
                  problems.push(`${label}/${pass.name} gate ${gate} reads undefined uniform ${condition.uniform}`)
                }
              }
            }
          }
        }
      }
    }
    // Iteration metadata is reciprocal: `iterated` is set exactly when the CPU-only
    // iterationCount param was injected, so neither can drift on its own.
    const hasIterationParam = Boolean(params) && Object.hasOwn(params, 'iterationCount')
    if (Boolean(record.iterated) !== hasIterationParam) {
      problems.push(`${label} iteration metadata is not reciprocal`)
    }
  })
  return problems
}

test('inventory exposes one well-formed record per source effect id', () => {
  assert.deepEqual(inventoryViolations(effectRecords), [])
  assert.equal(effectRecords.length, EXPECTED_IDS.length)

  // Ids are unique, ascending, and identical across all three projections, so a
  // dropped or duplicated record cannot stay hidden behind a length match.
  assert.equal(new Set(effectRecords.map((record) => record.id)).size, effectRecords.length)
  const ids = effectRecords.map((record) => record.id)
  assert.deepEqual(ids, [...ids].sort())
  assert.deepEqual(eligibleEffectIds, ids)
  assert.equal(new Set(sourceEffectIds).size, sourceEffectIds.length)
  assert.deepEqual([...sourceEffectIds].sort(), EXPECTED_IDS)

  // `excludedEffects` is empty at this pin, so subtracting it must be a no-op;
  // a populated exclusion would subtract exactly its own keys and nothing else.
  assert.deepEqual(Object.keys(excludedEffects), [])
  assert.deepEqual(sourceEffectIds.filter((id) => !Object.hasOwn(excludedEffects, id)), eligibleEffectIds)

  // Param-less records are legal but must still carry at least one pass.
  assert.deepEqual(
    effectRecords.filter((record) => Object.keys(record.params).length === 0).map((record) => record.id),
    ['filter/normalMap', 'filter/normalize', 'render/loopEnd', 'render/meshLoader'],
  )
})

test('inventory invariant checks flag duplicate, missing, and malformed records', () => {
  const sample = effectRecords.find((record) => record.id === 'filter/adjust')
  // A multi-pass record is needed to exercise the duplicate-pass-name and input cases.
  const multiPass = effectRecords.find((record) => record.id === 'filter/relief')
  assert.deepEqual(inventoryViolations([sample]), [])

  const clones = () => JSON.parse(JSON.stringify(sample))
  const mutated = (edit) => {
    const record = clones()
    edit(record)
    return inventoryViolations([record])
  }
  const multiMutated = (edit) => {
    const record = JSON.parse(JSON.stringify(multiPass))
    edit(record)
    return inventoryViolations([record])
  }

  // Missing id: a record that lost its identity must not pass as valid.
  assert.match(mutated((record) => { delete record.id }).join('\n'), /malformed id undefined/)
  assert.match(mutated((record) => { record.id = '' }).join('\n'), /malformed id ""/)
  // Malformed id: trailing separator, empty namespace, and stray whitespace.
  assert.match(mutated((record) => { record.id = 'filter/' }).join('\n'), /malformed id/)
  assert.match(mutated((record) => { record.id = '/adjust' }).join('\n'), /malformed id/)
  assert.match(mutated((record) => { record.id = 'filter/adjust ' }).join('\n'), /malformed id/)
  // Duplicate id: the second copy must be reported against the first.
  assert.match(mutated((record) => { record.id = 'filter/blur' }).join('\n'),
    /disagrees with namespace\/directoryName/)
  assert.match(inventoryViolations([clones(), clones()]).join('\n'), /duplicate id filter\/adjust/)
  // Missing or empty descriptive fields.
  assert.match(mutated((record) => { delete record.description }).join('\n'), /no usable description/)
  assert.match(mutated((record) => { record.name = '  ' }).join('\n'), /no usable name/)
  assert.match(mutated((record) => { record.kind = 'shader' }).join('\n'), /unknown kind shader/)
  assert.match(mutated((record) => { record.domain = 'image2d' }).join('\n'), /unknown domain image2d/)
  // Missing default, out-of-range default, and unknown param type.
  assert.match(mutated((record) => { delete record.params.mode.default }).join('\n'), /mode lacks a default/)
  assert.match(mutated((record) => { record.params.mode.min = 1; record.params.mode.max = 2 }).join('\n'),
    /mode default 0 is outside \[1, 2\]/)
  assert.match(mutated((record) => { record.params.rotation.min = 500 }).join('\n'), /min 500 > max 180/)
  assert.match(mutated((record) => { record.params.mode.type = 'enum' }).join('\n'), /unknown type enum/)
  assert.match(mutated((record) => { record.params.mode.define = 'lower_case' }).join('\n'), /malformed define/)
  // Malformed choices: a null that is not a section header, and a repeated value.
  assert.match(mutated((record) => { record.params.mode.choices.broken = null }).join('\n'),
    /null choice "broken"/)
  assert.match(mutated((record) => { record.params.mode.choices.hsv = 0 }).join('\n'), /repeats choice values/)
  assert.match(mutated((record) => { record.params.mode.choices = [] }).join('\n'), /non-object choices table/)
  // Empty pass list, duplicated pass name, unusable input target.
  assert.match(mutated((record) => { record.passes = [] }).join('\n'), /has no passes/)
  assert.match(multiMutated((record) => { record.passes[1].name = record.passes[0].name }).join('\n'),
    /repeats the pass name blurH/)
  assert.match(multiMutated((record) => { record.passes[0].inputs.inputTex = '' }).join('\n'), /has no target/)
  assert.match(mutated((record) => { record.passes[0].drawBuffers = 0 }).join('\n'), /invalid drawBuffers 0/)
  // A gate that reads an undeclared uniform would never fire at runtime.
  assert.match(mutated((record) => { record.passes[0].conditions = { runIf: [{ uniform: 'ghost', equals: 1 }] } })
    .join('\n'), /reads undefined uniform ghost/)
  // Non-reciprocal iteration metadata: the flag without the param, and vice versa.
  assert.match(mutated((record) => { record.iterated = true }).join('\n'), /iteration metadata is not reciprocal/)
  assert.match(mutated((record) => {
    record.params.iterationCount = { type: 'int', default: 60, min: 0, max: 10000, cpuOnly: true }
  }).join('\n'), /iteration metadata is not reciprocal/)
  // Texture without a format or dimensions, and a size with two drivers.
  assert.match(mutated((record) => { record.textures = { scratch: {} } }).join('\n'),
    /neither format nor dimensions/)

  // Texture sizes: the driver count, the default, and `power` are separate faults.
  // Atomic cases keep each message unambiguous (no other fault can mask it).
  const sized = (width) => mutated((record) => {
    record.textures = { scratch: { format: 'rgba16f', width } }
  }).join('\n')
  assert.match(sized({ param: 'size', screenDivide: 'zoom', default: 8 }), /has 2 size drivers/)
  assert.match(sized({ power: 2, default: 8 }), /has 0 size drivers/)
  assert.match(sized({ param: 'size' }), /has no numeric default/)
  assert.doesNotMatch(sized({ param: 'size' }), /size drivers/,
    'a single driver must not be reported as a driver-count fault')
  assert.match(sized({ screenDivide: 'zoom', power: 2, default: 8 }), /power without a param driver/)
  assert.match(sized({ param: 'size', power: 0, default: 8 }), /power is not a positive integer/)
  // Boundary sizes: a 1-pixel size is the smallest legal value, not an error.
  assert.match(sized(''), /empty size string/)
  assert.match(sized('   '), /empty size string/)
  assert.equal(sized(1), '', 'a 1-pixel size must be accepted')
  assert.match(sized(0), /not a positive integer/)
  assert.match(sized(1.5), /not a positive integer/)
  assert.match(sized(null), /not a string, number, or spec object/)
  assert.equal(sized({ param: 'size', power: 2, default: 8 }), '',
    'param driver with power is the shape the live snapshot emits')
})

test('iteration metadata covers exactly the stateful and particle records', () => {
  const flagged = effectRecords.filter((record) => record.iterated === true)
  const parameterized = effectRecords.filter((record) => Object.hasOwn(record.params, 'iterationCount'))
  assert.deepEqual(flagged.map((record) => record.id), parameterized.map((record) => record.id))
  assert.equal(flagged.length, EXPECTED_ITERATED.length)

  for (const record of flagged) {
    assert.deepEqual(record.params.iterationCount, {
      type: 'int', default: 60, min: 0, max: 10000, cpuOnly: true,
    })
    assert.equal(record.params.iterationCount.cpuOnly, true)
  }
  // A pass may only defer to the loop counter when the record actually iterates
  // (the converse does not hold: stateful records iterate inside their own shaders).
  const iteratedIds = new Set(flagged.map((record) => record.id))
  const loopDriven = effectRecords.filter((record) => record.passes.some((pass) => pass.repeat === 'iterations'))
  assert.deepEqual(loopDriven.map((record) => record.id),
    ['synth/navierStokes', 'synth/reactionDiffusion', 'synth3d/reactionDiffusion3d'])
  for (const record of loopDriven) {
    assert.equal(iteratedIds.has(record.id), true, record.id)
  }
})

test('inventory exports are frozen and index-aligned', () => {
  for (const [name, value] of Object.entries({
    sourceEffectIds, excludedEffects, effectRecords, eligibleEffectIds,
  })) {
    assert.equal(Object.isFrozen(value), true, name)
  }
  for (const [index, record] of effectRecords.entries()) {
    assert.equal(eligibleEffectIds[index], record.id)
  }
  // The pinned revision is a full 40-character hex commit.
  assert.match(UPSTREAM_REVISION, /^[0-9a-f]{40}$/)
})
