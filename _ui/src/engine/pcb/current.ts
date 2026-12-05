// Current capacity and voltage spacing of PCB conductors, after IPC-2221B:
// the trace width chart's curve fit (section 6.2, I = k·ΔT^0.44·A^0.725)
// and Table 6-1 (electrical conductor spacing by peak voltage). IPC-2221
// is conservative for wide traces (IPC-2152 charts are more precise), and
// its spacing is a design guide, not a safety certification: mains products
// need creepage/clearance per their safety standard (e.g. IEC 62368-1).

import { type NetClass, type Pcb, copperLayersOf } from '../doc'

export const COPPER_RHO = 1.72e-8
export const COPPER_ALPHA = 0.00393
export const DEFAULT_COPPER_UM = 35
export const DEFAULT_TEMP_RISE = 10

const MIL = 0.0254
const k = (external: boolean) => (external ? 0.048 : 0.024)

/** Minimum width (mm) to carry current (A) at a temperature rise (°C) in copper of thickness µm. */
export function minTraceWidth(current: number, tempRise: number, copperUm: number, external: boolean): number {
  const area = (current / (k(external) * tempRise ** 0.44)) ** (1 / 0.725)
  return (area / (copperUm / 1000 / MIL)) * MIL
}

/** Current (A) a track of width mm carries at a temperature rise (°C) in copper of thickness µm. */
export function traceCurrent(width: number, tempRise: number, copperUm: number, external: boolean): number {
  const area = (width / MIL) * (copperUm / 1000 / MIL)
  return k(external) * tempRise ** 0.44 * area ** 0.725
}

/** DC resistance (Ω) of a track: width and length mm, copper µm, at a copper temperature °C (default 20). */
export function traceResistance(width: number, length: number, copperUm: number, tempC = 20): number {
  const rho = COPPER_RHO * (1 + COPPER_ALPHA * (tempC - 20))
  return (rho * (length / 1000)) / ((width / 1000) * (copperUm / 1e6))
}

/** IPC-2221B Table 6-1 columns used here. */
export type SpacingColumn = 'B1' | 'B2' | 'B4' | 'A6'

export const SPACING_COLUMNS: Record<SpacingColumn, string> = {
  B1: 'internal conductors',
  B2: 'external conductors, uncoated, sea level to 3050 m',
  B4: 'external conductors with permanent polymer coating',
  A6: 'external component leads/terminations with conformal coating',
}

// [upper bound of peak voltage, B1, B2, B4, A6] in mm.
const TABLE_6_1: [number, number, number, number, number][] = [
  [15, 0.05, 0.1, 0.05, 0.13],
  [30, 0.05, 0.1, 0.05, 0.25],
  [50, 0.1, 0.6, 0.13, 0.4],
  [100, 0.1, 0.6, 0.13, 0.5],
  [150, 0.2, 0.6, 0.4, 0.8],
  [170, 0.2, 1.25, 0.4, 0.8],
  [250, 0.2, 1.25, 0.4, 0.8],
  [300, 0.2, 1.25, 0.4, 0.8],
  [500, 0.25, 2.5, 0.8, 1.5],
]
const ABOVE_500: Record<SpacingColumn, number> = { B1: 0.0025, B2: 0.005, B4: 0.00305, A6: 0.00305 }
const COLUMN_INDEX: Record<SpacingColumn, number> = { B1: 1, B2: 2, B4: 3, A6: 4 }

/** Minimum conductor spacing (mm) for a peak voltage between them (V), IPC-2221B Table 6-1. */
export function ipcSpacing(voltage: number, column: SpacingColumn): number {
  const v = Math.abs(voltage)
  const row = TABLE_6_1.find((r) => v <= r[0])
  if (row) return row[COLUMN_INDEX[column]]
  const last = TABLE_6_1[TABLE_6_1.length - 1]
  return Math.round((last[COLUMN_INDEX[column]] + ABOVE_500[column] * (v - 500)) * 1e4) / 1e4
}

export const isOuterLayer = (layer: string) => layer === 'F.Cu' || layer === 'B.Cu'

/** The spacing column for copper on a layer: B1 inside, B2 outside (A6 when the board is conformally coated). */
export const spacingColumn = (layer: string, coated: boolean | undefined): SpacingColumn => (isOuterLayer(layer) ? (coated ? 'A6' : 'B2') : 'B1')

/** Copper thickness (µm) of a layer: from the stackup when set, else 35 µm (1 oz). */
export function layerCopperUm(pcb: Pick<Pcb, 'layers' | 'stackup'>, layer: string): number {
  const i = copperLayersOf(pcb.layers).indexOf(layer as never)
  return (i >= 0 ? pcb.stackup?.copper[i] : undefined) ?? DEFAULT_COPPER_UM
}

/** IPC-2221 minimum width (mm) for a class's current on a layer; 0 when the class gives no current. */
export function classMinWidth(pcb: Pick<Pcb, 'layers' | 'stackup'>, cls: NetClass, layer: string): number {
  if (!cls.current) return 0
  return minTraceWidth(cls.current, cls.temp_rise ?? DEFAULT_TEMP_RISE, layerCopperUm(pcb, layer), isOuterLayer(layer))
}

/**
 * The width routing uses for a class: its track, at least the IPC-2221 width its current needs on the
 * outer layers (rounded up to 0.01 mm). The same object when the class gives no current or is wide enough.
 */
export function routingClass(pcb: Pick<Pcb, 'layers' | 'stackup'>, cls: NetClass): NetClass {
  if (!cls.current) return cls
  const need = Math.max(...['F.Cu', 'B.Cu'].map((l) => classMinWidth(pcb, cls, l)))
  const w = Math.ceil(need * 100 - 1e-6) / 100
  return w > cls.track + 1e-9 ? { ...cls, track: w } : cls
}

/** Whether a class's routing width carries its current on a layer (inner layers often need much more). */
export const carriesOn = (pcb: Pick<Pcb, 'layers' | 'stackup'>, cls: NetClass, layer: string) => classMinWidth(pcb, cls, layer) <= cls.track + 1e-3

/**
 * IPC-2221 spacing (mm) between copper of two voltages on a layer, or 0 when neither gives a voltage
 * (then only the class clearances apply).
 */
export function voltageGap(va: number | undefined, vb: number | undefined, layer: string, coated: boolean | undefined): number {
  if (!va && !vb) return 0
  return ipcSpacing(Math.abs((va ?? 0) - (vb ?? 0)), spacingColumn(layer, coated))
}
