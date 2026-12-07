import { historicPaletteData, paletteData } from '../generated/canonical-adapter-data.js'
import { createHistoricPaletteFactory, createPaletteFactory } from './palette-core.js'

export const paletteFactory = createPaletteFactory(paletteData)
export const historicPaletteFactory = createHistoricPaletteFactory(historicPaletteData)
export { createHistoricPaletteFactory, createPaletteFactory }
