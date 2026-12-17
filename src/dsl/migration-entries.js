/**
 * The forward migration's entries, and the names that draws are keyed by,
 * ported from upstream shaders/src/lang/migration-entries.js.
 *
 * An entry that renames or merges keeps the old name, and an element's draws
 * are keyed by the first name in its chain of names, so a renamed effect or
 * input draws the values it drew before on both forward-migrated and S007
 * aliased paths.
 */

export const MIGRATION_ENTRIES = Object.freeze([
  Object.freeze({ revision: 1, kind: 'rule', name: 'camera' }),
  Object.freeze({ revision: 2, kind: 'rule', name: 'moveEffects' }),
  Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.cellRefract', to: 'filter.cellRefract' }),
  Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.coalesce', to: 'mixer.coalesce' }),
  Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.composite', to: 'mixer.composite' }),
  Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.kaleido', to: 'filter.kaleido' }),
  Object.freeze({ revision: 2, kind: 'renameEffect', from: 'classicNoisedeck.refract', to: 'filter.refract' }),
  Object.freeze({ revision: 3, kind: 'rule', name: 'discreteInts' }),
  Object.freeze({ revision: 4, kind: 'rule', name: 'inputTextures' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'filter.lighting', from: 'heightMap', to: 'heightTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'filter.parallax', from: 'heightMap', to: 'heightTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.alphaMask', from: 'tex', to: 'blendTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.applyMode', from: 'tex', to: 'blendTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.blendMode', from: 'tex', to: 'blendTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.cellSplit', from: 'tex', to: 'blendTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.centerMask', from: 'tex', to: 'blendTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.coalesce', from: 'tex', to: 'blendTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.composite', from: 'tex', to: 'blendTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.distortion', from: 'tex', to: 'displacementTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.focusBlur', from: 'tex', to: 'depthTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'source', to: 'baseTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer0_tex', to: 'layer0Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer1_tex', to: 'layer1Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer2_tex', to: 'layer2Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer3_tex', to: 'layer3Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer4_tex', to: 'layer4Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer5_tex', to: 'layer5Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer6_tex', to: 'layer6Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.mashup', from: 'layer7_tex', to: 'layer7Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.patternMix', from: 'tex', to: 'blendTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.shadow', from: 'tex', to: 'blendTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.shapeMask', from: 'tex', to: 'blendTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.split', from: 'tex', to: 'blendTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.thresholdMix', from: 'tex', to: 'blendTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'mixer.uvRemap', from: 'tex', to: 'uvTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'render.pointsBillboardRender', from: 'tex', to: 'spriteTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.cellularAutomata', from: 'tex', to: 'seedTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.mnca', from: 'tex', to: 'seedTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.navierStokes', from: 'tex', to: 'forceTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.reactionDiffusion', from: 'tex', to: 'seedTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone0_tex', to: 'zone0Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone1_tex', to: 'zone1Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone2_tex', to: 'zone2Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone3_tex', to: 'zone3Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone4_tex', to: 'zone4Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone5_tex', to: 'zone5Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone6_tex', to: 'zone6Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.remap', from: 'zone7_tex', to: 'zone7Tex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth.subdivide', from: 'tex', to: 'colorTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.cellularAutomata3d', from: 'source', to: 'seedVol' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.cellularAutomata3d', from: 'geoSource', to: 'seedGeo' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.heightmap3d', from: 'tex', to: 'colorTex' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.reactionDiffusion3d', from: 'source', to: 'seedVol' }),
  Object.freeze({ revision: 4, kind: 'renameParam', op: 'synth3d.reactionDiffusion3d', from: 'geoSource', to: 'seedGeo' }),
  Object.freeze({ revision: 5, kind: 'rule', name: 'meshAndLitCamera' }),
  Object.freeze({ revision: 6, kind: 'rule', name: 'mergeClassicNoise' }),
  Object.freeze({ revision: 6, kind: 'mergeEffect', from: 'classicNoisedeck.noise', to: 'synth.noise' }),
  Object.freeze({ revision: 6, kind: 'mergeEffect', from: 'synth.noise', to: 'synth.noise' }),
  Object.freeze({ revision: 6, kind: 'renameParam', op: 'classicNoisedeck.noise', from: 'xScale', to: 'scaleX' }),
  Object.freeze({ revision: 6, kind: 'renameParam', op: 'classicNoisedeck.noise', from: 'yScale', to: 'scaleY' }),
  Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'refractAmt', toOp: 'filter.refract', toParam: 'amount' }),
  Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'kaleido', toOp: 'filter.kaleido', toParam: 'sides' }),
  Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'metric', toOp: 'filter.kaleido', toParam: 'metric' }),
  Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'palette', toOp: 'filter.palette', toParam: 'index' }),
  Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'cyclePalette', toOp: 'filter.palette', toParam: 'rotation' }),
  Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'rotatePalette', toOp: 'filter.palette', toParam: 'offset' }),
  Object.freeze({ revision: 6, kind: 'splitParam', fromOp: 'classicNoisedeck.noise', fromParam: 'repeatPalette', toOp: 'filter.palette', toParam: 'repeat' }),
  Object.freeze({ revision: 7, kind: 'rule', name: 'retireClassicEffects', pragmaFirst: true }),
  Object.freeze({ revision: 8, kind: 'rule', name: 'mergeClassicShapes' }),
  Object.freeze({ revision: 8, kind: 'mergeEffect', from: 'classicNoisedeck.shapes', to: 'synth.shape' }),
  Object.freeze({ revision: 8, kind: 'mergeEffect', from: 'synth.shape', to: 'synth.shape' }),
  Object.freeze({ revision: 8, kind: 'splitParam', fromOp: 'classicNoisedeck.shapes', fromParam: 'palette', toOp: 'filter.palette', toParam: 'index' }),
  Object.freeze({ revision: 8, kind: 'splitParam', fromOp: 'classicNoisedeck.shapes', fromParam: 'cyclePalette', toOp: 'filter.palette', toParam: 'rotation' }),
  Object.freeze({ revision: 8, kind: 'splitParam', fromOp: 'classicNoisedeck.shapes', fromParam: 'rotatePalette', toOp: 'filter.palette', toParam: 'offset' }),
  Object.freeze({ revision: 8, kind: 'splitParam', fromOp: 'classicNoisedeck.shapes', fromParam: 'repeatPalette', toOp: 'filter.palette', toParam: 'repeat' }),
  Object.freeze({ revision: 9, kind: 'rule', name: 'mergeClassicCellNoise' }),
  Object.freeze({ revision: 9, kind: 'mergeEffect', from: 'classicNoisedeck.cellNoise', to: 'synth.cell' }),
  Object.freeze({ revision: 9, kind: 'mergeEffect', from: 'synth.cell', to: 'synth.cell' }),
  Object.freeze({ revision: 9, kind: 'renameParam', op: 'classicNoisedeck.cellNoise', from: 'smooth', to: 'cellSmooth' }),
  Object.freeze({ revision: 9, kind: 'splitEffect', fromOp: 'classicNoisedeck.cellNoise', toOp: 'filter.invert' }),
  Object.freeze({ revision: 9, kind: 'splitParam', fromOp: 'classicNoisedeck.cellNoise', fromParam: 'palette', toOp: 'filter.palette', toParam: 'index' }),
  Object.freeze({ revision: 9, kind: 'splitParam', fromOp: 'classicNoisedeck.cellNoise', fromParam: 'cyclePalette', toOp: 'filter.palette', toParam: 'rotation' }),
  Object.freeze({ revision: 9, kind: 'splitParam', fromOp: 'classicNoisedeck.cellNoise', fromParam: 'rotatePalette', toOp: 'filter.palette', toParam: 'offset' }),
  Object.freeze({ revision: 9, kind: 'splitParam', fromOp: 'classicNoisedeck.cellNoise', fromParam: 'repeatPalette', toOp: 'filter.palette', toParam: 'repeat' }),
  Object.freeze({ revision: 10, kind: 'rule', name: 'bareEnumMembers' }),
])

export function revisionOf(entries) {
  return entries.reduce((max, entry) => Math.max(max, entry.revision), 0)
}

export const MIGRATION_REVISION = revisionOf(MIGRATION_ENTRIES)

const renamesEffect = (entry) => entry.kind === 'renameEffect' || entry.kind === 'mergeEffect'

function only(entries, predicate) {
  const found = entries.filter(predicate)
  return found.length === 1 ? found[0] : null
}

function opChain(op, entries) {
  const chain = [op]
  for (;;) {
    const name = chain.at(-1)
    const entry = only(entries, (e) => renamesEffect(e) && e.to === name)
    if (!entry || chain.includes(entry.from)) return chain
    chain.push(entry.from)
  }
}

export function drawKeyEffectName(op, entries = MIGRATION_ENTRIES) {
  return opChain(op, entries).at(-1)
}

export function drawKeyParamName(op, param, entries = MIGRATION_ENTRIES) {
  const ops = new Set(opChain(op, entries))
  let name = param
  const seen = new Set([name])
  for (;;) {
    const entry = only(entries, (e) => e.kind === 'renameParam' && ops.has(e.op) && e.to === name)
    if (!entry || seen.has(entry.from)) return name
    name = entry.from
    seen.add(name)
  }
}

export function isMergeOrRenameOrigin(origin, op, entries = MIGRATION_ENTRIES) {
  const reachable = new Set([origin])
  for (const current of reachable) {
    for (const entry of entries) {
      if (!renamesEffect(entry) || entry.from !== current) continue
      if (entry.to === op) return true
      reachable.add(entry.to)
    }
  }
  return false
}

function matchesSplit(entry, origin, op, entries) {
  return (entry.kind === 'splitParam' || entry.kind === 'splitEffect') &&
    (entry.fromOp === origin || isMergeOrRenameOrigin(origin, entry.fromOp, entries)) &&
    (entry.toOp === op || isMergeOrRenameOrigin(entry.toOp, op, entries))
}

export function isValidSplitOrigin(origin, op, entries = MIGRATION_ENTRIES) {
  return entries.some((entry) => matchesSplit(entry, origin, op, entries))
}

export function drawKeySplitParamName(origin, op, name, entries = MIGRATION_ENTRIES) {
  const entry = entries.find((item) => item.kind === 'splitParam' && item.toParam === name && matchesSplit(item, origin, op, entries))
  return drawKeyParamName(origin, entry?.fromParam ?? name, entries)
}
