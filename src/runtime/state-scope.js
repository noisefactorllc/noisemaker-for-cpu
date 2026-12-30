/**
 * Cooperating-group and private per-instance state scoping for compiled plans
 * and the CPU runtime, matching upstream shaders/src/runtime/expander.js.
 *
 * Effects share a `global_*` resource only when they participate in the same
 * cooperating group (`particles`, `loop`, `mesh`). Coincidental `global_*`
 * names across unrelated effects — and private behavior/renderer state such as
 * `global_flow_base_color`, `global_life_data`, or `global_points_trail` —
 * always stay isolated per step instance.
 */

import { elementIdentity, elementStateKey } from './element-state-keys.js'

export const GROUP_OWNER_ROLES = new Set(['owner', 'writer', 'host-filled'])

const SHARED_PARTICLE_RESOURCES = new Set(['global_xyz', 'global_vel', 'global_rgba'])
const MESH_RESOURCES = new Set(['global_mesh0_positions', 'global_mesh0_normals'])
const LEGACY_PARTICLE_TEX_RE = /^global_(xyz|vel|rgba|points_trail|life_data|[a-z]+_base_color)$/

function fallbackCooperatingGroupResource(definition, texName) {
  if (!definition || typeof texName !== 'string' || !texName.startsWith('global_')) return null
  if (
    definition.tiling != null ||
    definition.loopLevel != null ||
    definition.format != null ||
    (definition.namespace !== 'points' && definition.namespace !== 'render')
  ) {
    return null
  }
  if (SHARED_PARTICLE_RESOURCES.has(texName)) {
    if (Object.hasOwn(definition.textures ?? {}, 'global_xyz')) {
      return { group: 'particles', role: 'owner', resourceRole: 'read-write' }
    }
    if (definition.id === 'render/pointsRender' || definition.id === 'render/pointsBillboardRender') {
      return { group: 'particles', role: 'reader', resourceRole: 'read' }
    }
    return { group: 'particles', role: 'reader-writer', resourceRole: 'read-write' }
  }
  if (texName === 'global_accum') {
    if (definition.loopRole === 'end') return { group: 'loop', role: 'writer', resourceRole: 'write' }
    if (definition.loopRole === 'begin') return { group: 'loop', role: 'reader', resourceRole: 'read' }
  }
  if (MESH_RESOURCES.has(texName)) {
    if (definition.id === 'render/meshLoader') return { group: 'mesh', role: 'host-filled', resourceRole: 'host-filled' }
    if (definition.id === 'render/meshRender') return { group: 'mesh', role: 'reader', resourceRole: 'read' }
  }
  return null
}

export function findCooperatingGroupResource(definition, texName) {
  if (!definition || typeof texName !== 'string') return null
  const groups = definition.cooperatingGroups
  if (Array.isArray(groups)) {
    for (const entry of groups) {
      if (entry?.resources && Object.prototype.hasOwnProperty.call(entry.resources, texName)) {
        return {
          group: entry.group,
          role: entry.role,
          resourceRole: entry.resources[texName],
        }
      }
    }
    return null
  }
  return fallbackCooperatingGroupResource(definition, texName)
}

export function isSharedParticleResource(definition, texName) {
  return findCooperatingGroupResource(definition, texName)?.group === 'particles'
}

export function isCooperatingGroupShared(defA, defB, texName) {
  const a = findCooperatingGroupResource(defA, texName)
  const b = findCooperatingGroupResource(defB, texName)
  return Boolean(a && b && a.group === b.group)
}

function collectStepGlobalTextures(definition) {
  const names = new Set()
  for (const name of Object.keys(definition?.textures ?? {})) {
    if (name.startsWith('global_')) names.add(name)
  }
  for (const pass of definition?.passes ?? []) {
    for (const value of Object.values(pass.inputs ?? {})) {
      if (typeof value === 'string' && value.startsWith('global_')) names.add(value)
    }
    for (const value of Object.values(pass.outputs ?? {})) {
      if (typeof value === 'string' && value.startsWith('global_')) names.add(value)
    }
    for (const value of Object.values(pass.storageTextures ?? {})) {
      if (typeof value === 'string' && value.startsWith('global_')) names.add(value)
    }
  }
  return [...names]
}

function collectChainCooperatingGroups(steps, chainScopeId) {
  const groups = new Map()
  for (const step of steps) {
    if (step.kind !== 'effect' || step._skip === true) continue
    const definition = step.definition
    const op = `${definition.namespace}.${definition.func}`
    const keyed = typeof step._id === 'string' && !step.idDuplicate
    const identity = keyed ? elementIdentity(step) : null
    const stateKey = identity !== null ? elementStateKey(identity, op) : null

    const entries = Array.isArray(definition.cooperatingGroups)
      ? definition.cooperatingGroups
      : (() => {
          const inferred = []
          const seenGroups = new Set()
          for (const texName of collectStepGlobalTextures(definition)) {
            const decl = fallbackCooperatingGroupResource(definition, texName)
            if (!decl || seenGroups.has(decl.group)) continue
            seenGroups.add(decl.group)
            inferred.push({ group: decl.group, role: decl.role })
          }
          return inferred
        })()

    for (const entry of entries) {
      if (!entry || entry.group === 'particles') continue
      const existing = groups.get(entry.group)
      const isOwner = GROUP_OWNER_ROLES.has(entry.role)
      if (!existing) {
        groups.set(entry.group, {
          group: entry.group,
          scopeId: isOwner && stateKey ? stateKey : chainScopeId,
          ownerOp: isOwner ? op : null,
          ownerIdentity: isOwner ? identity : null,
          ownerKey: isOwner ? stateKey : null,
        })
      } else if (isOwner && existing.ownerOp === null) {
        if (stateKey) existing.scopeId = stateKey
        existing.ownerOp = op
        existing.ownerIdentity = identity
        existing.ownerKey = stateKey
      }
    }
  }
  return groups
}

export function assignPlanStateScopes(chains, { legacy1x = false } = {}) {
  const elementKeys = {}
  const stepStateKeys = {}
  const mediaSteps = []
  let nextStepIndex = 0

  const visitChain = (chain, chainScopeId) => {
    const chainCooperatingGroups = legacy1x ? new Map() : collectChainCooperatingGroups(chain.steps, chainScopeId)
    const seenPrivateGlobals = new Map()
    const seenLegacyEffects = new Set()
    let currentParticlePipelineId = null
    let currentParticleOwner = null

    for (const step of chain.steps) {
      if (step.inlineChains) {
        for (let inlineIndex = 0; inlineIndex < step.inlineChains.length; inlineIndex += 1) {
          visitChain(step.inlineChains[inlineIndex].chain, `${chainScopeId}_inline_${inlineIndex}`)
        }
      }
      const stepIndex = nextStepIndex++
      if (step.kind !== 'effect') continue
      step.stepIndex = stepIndex
      const definition = step.definition
      const op = `${definition.namespace}.${definition.func}`
      const nodeId = `node_${stepIndex}`
      const keyed = typeof step._id === 'string' && !step.idDuplicate
      const identity = keyed ? elementIdentity(step) : null
      const stateKey = identity !== null ? elementStateKey(identity, op) : null
      if (stateKey !== null) step.stateKey = stateKey

      const extTex = definition.externalTexture
      let mediaTextureId = null
      if (extTex) {
        mediaTextureId = stateKey !== null ? `${stateKey}_${extTex}` : `${extTex}_step_${stepIndex}`
        step.mediaTextureId = mediaTextureId
        mediaSteps.push(Object.freeze({
          stepIndex,
          op,
          textureId: mediaTextureId,
          externalTexture: extTex,
          ...(stateKey !== null ? { stateKey, id: identity } : {}),
        }))
      }

      // A skipped step never runs (the renderer skips it before touching state), so it must not
      // become the particle pipeline owner the steps after it bind to, nor reset an inherited
      // owner — the same rule `collectChainCooperatingGroups` applies to group ownership.
      const createsParticleTextures = Object.hasOwn(definition.textures ?? {}, 'global_xyz')
      if (step._skip !== true) {
        if (createsParticleTextures) {
          currentParticlePipelineId = stateKey ?? `${chainScopeId}_${nodeId}`
          currentParticleOwner = { ownerOp: op, ownerIdentity: identity, ownerKey: stateKey }
        } else if (step.inlineStarter) {
          // Upstream compiles an inline 2.x starter as a fresh chain head, so it replaces
          // the chain image. A particle pipeline opened upstream no longer owns anything
          // the steps after it read; leaving the owner in place leaks `global_xyz_id_*`.
          // A skipped starter never runs, so the chain keeps the owner it inherited.
          currentParticlePipelineId = null
          currentParticleOwner = null
        }
      }

      const nodePrivateScopes = new Map()
      const privateGlobalScope = (texName) => {
        if (stateKey) return stateKey
        if (nodePrivateScopes.has(texName)) return nodePrivateScopes.get(texName)
        const claimant = seenPrivateGlobals.get(texName)
        let scope
        // A skipped step never runs, so it claims no private global's chain scope: the
        // next live step declaring it must still get `global_ca_state_chain_0` rather
        // than a per-node suffix that only a dead sibling "won".
        if (step._skip === true) {
          scope = chainScopeId
          nodePrivateScopes.set(texName, scope)
          return scope
        }
        if (claimant === undefined || claimant === nodeId) {
          seenPrivateGlobals.set(texName, nodeId)
          scope = chainScopeId
        } else {
          scope = `${chainScopeId}_${nodeId}`
        }
        nodePrivateScopes.set(texName, scope)
        return scope
      }

      const legacyInstanceScopeId = legacy1x
        ? (stateKey ?? (seenLegacyEffects.has(definition) ? `${chainScopeId}_${nodeId}` : chainScopeId))
        : null
      if (legacy1x) seenLegacyEffects.add(definition)

      const ownedState = {}
      const sharedBindings = {}

      for (const texName of collectStepGlobalTextures(definition)) {
        if (legacy1x) {
          const virtualTexId = currentParticlePipelineId && LEGACY_PARTICLE_TEX_RE.test(texName)
            ? `${texName}_${currentParticlePipelineId}`
            : `${texName}_${legacyInstanceScopeId}`
          ownedState[texName] = virtualTexId
          continue
        }
        const groupDecl = findCooperatingGroupResource(definition, texName)
        if (groupDecl) {
          if (groupDecl.group === 'particles') {
            const scopeId = currentParticlePipelineId || privateGlobalScope(texName)
            const virtualTexId = `${texName}_${scopeId}`
            const isOwner = groupDecl.role === 'owner' || createsParticleTextures || !currentParticlePipelineId
            if (isOwner) {
              ownedState[texName] = virtualTexId
            } else {
              sharedBindings[texName] = Object.freeze({
                group: groupDecl.group,
                role: groupDecl.role,
                resourceRole: groupDecl.resourceRole,
                ownerOp: currentParticleOwner?.ownerOp ?? null,
                ownerIdentity: currentParticleOwner?.ownerIdentity ?? null,
                ownerKey: currentParticleOwner?.ownerKey ?? null,
                key: virtualTexId,
              })
            }
            continue
          }
          const groupInfo = chainCooperatingGroups.get(groupDecl.group)
          const scopeId = groupInfo?.scopeId ?? chainScopeId
          const virtualTexId = `${texName}_${scopeId}`
          const isOwner = GROUP_OWNER_ROLES.has(groupDecl.role)
          if (isOwner) {
            ownedState[texName] = virtualTexId
          } else {
            sharedBindings[texName] = Object.freeze({
              group: groupDecl.group,
              role: groupDecl.role,
              resourceRole: groupDecl.resourceRole,
              ownerOp: groupInfo?.ownerOp ?? null,
              ownerIdentity: groupInfo?.ownerIdentity ?? null,
              ownerKey: groupInfo?.ownerKey ?? null,
              key: virtualTexId,
            })
          }
          continue
        }
        ownedState[texName] = `${texName}_${privateGlobalScope(texName)}`
      }

      if (stateKey !== null) {
        if (Object.hasOwn(definition.params ?? {}, 'zoom') && Object.keys(ownedState).length > 0) {
          ownedState.zoom = `zoom_${stateKey}`
        }
        if (Object.hasOwn(definition.params ?? {}, 'volumeSize') && (definition.domain === 'volume-generator' || step.inlineStarter)) {
          ownedState.volumeSize = `volumeSize_${stateKey}`
        }
      }

      const hasState = Object.keys(ownedState).length > 0
      const hasShared = Object.keys(sharedBindings).length > 0
      const frozenState = hasState ? Object.freeze(ownedState) : null
      const frozenShared = hasShared ? Object.freeze(sharedBindings) : null

      if (stateKey !== null) {
        elementKeys[identity] = Object.freeze({
          op,
          key: stateKey,
          ...(mediaTextureId !== null ? { mediaTextureId } : {}),
          ...(frozenState ? { state: frozenState } : {}),
        })
      }
      stepStateKeys[stepIndex] = Object.freeze({
        op,
        key: stateKey ?? nodeId,
        ...(mediaTextureId !== null ? { mediaTextureId } : {}),
        ...(frozenState ? { state: frozenState } : {}),
        ...(frozenShared ? { shared: frozenShared } : {}),
      })
    }
  }

  chains.forEach((chain, chainIndex) => visitChain(chain, `chain_${chainIndex}`))
  return { elementKeys, stepStateKeys, mediaSteps }
}
