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
