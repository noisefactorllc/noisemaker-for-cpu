import { canonicalKernelFactories } from '../generated/canonical-kernels.js'
import { createBitEffectsFactory } from './bit-effects-core.js'

export const bitEffectsFactory = createBitEffectsFactory(
  canonicalKernelFactories['classicNoisedeck/bitEffects:bitEffects'],
)
export { createBitEffectsFactory }
