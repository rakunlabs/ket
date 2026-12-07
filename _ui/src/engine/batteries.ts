// Batteries for anything that moves or is carried: cell chemistries, real
// cells (18650, 21700, 26650, AA, AAA, coin, 9 V), ready packs (LiPo pouch
// cells, hobby RC packs), holders, connectors and chargers, with the pack
// arithmetic and a planner (battery_plan). Pure data and functions, no I/O.
//
// Values are datasheet / seller figures; ≈ marks estimates or values that
// vary by batch and source. Internal resistance is a DC estimate (≈), used
// only for voltage sag. Sources (fetched 2026-12):
// [BU410] Battery University BU-410 charge/discharge temperatures:
//   https://www.batteryuniversity.com/article/bu-410-charging-at-high-and-low-temperatures/
// [BU808] BU-808 storage, charge voltage and life:
//   https://www.batteryuniversity.com/article/bu-808-how-to-prolong-lithium-based-batteries/
// [P45B] Molicel INR21700-P45B: https://www.molicel.com/inr-21700-p45b/ (45 A continuous, -40..60 °C charge 0..60 °C)
// [M50LT] LG M50LT: https://www.aboutenergy.io/voltt-battery-library/lg-m50lt (4.8 Ah, 14.4 A, 67.5 g)
// [40T] Samsung 40T: https://imrbatteries.com/products/samsung-40t-21700-4000mah-35a-battery (35 A, 21.1 × 70.4, 66.8 g)
// [30Q] Samsung 30Q: https://www.dnkpower.com/samsung-inr21700-50g/ (15 A, ≤ 48 g)
// [50E] Samsung 50E: https://www.18650batterystore.com/products/samsung-50e (5000 mAh, 9.8 A)
// [VTC6] Murata VTC6: https://en.best-batteries.com/reviews/murata-vtc6/ (15 A, 46.6 g)
// [HG2] LG HG2 spec: https://lygte-info.dk/review/batteries2012/LG%2018650%20HG2%203000mAh%20(Brown)%20UK.html (20 A, 47 g)
// [NCRB] Panasonic NCR18650B spec: https://www.batteryspace.com/prod-specs/ncr18650b.pdf (48.5 g max, charge 0..45 °C)
// [P28A] Molicel P28A: https://www.cellbench.io/cells (35 A, ≈ 46 g)
// [A123] LithiumWerks ANR26650m1B: https://lithiumwerks.com/products/lithium-ion-26650-cells/ (2.5 Ah, 50 A, 120 A 10 s, 76 g)
// [CR2032] Energizer CR2032: http://data.energizer.com/pdfs/cr2032_eu.pdf (235 mAh to 2.0 V, 3.0 g)
// [ENELOOP] Eneloop BK-3MCC: https://mt.rsdelivers.com/product/eneloop/bk-3mcde/4be/ (Ø14.35 × 50.4, 27 g, 1900-2000 mAh)
// [E91] Energizer E91 AA alkaline (2850 mAh at low drain)
// [ADA] Adafruit LiPo 1570 (100 mAh), 1578 (500 mAh), 258 (1200 mAh), 2011 (2000 mAh): sizes and masses on the product pages
// [HK] HobbyKing Turnigy 1300 2S 20C, 2200 2S/3S 25C, 5000 3S 25C product pages
// [CNHL] CNHL Black Series 1500 mAh 4S 100C: 73.5 × 35 × 34 mm, 183 g
// [CNHL6] chinahobbyline.com/products/cnhl-gplus-series-2200mah-22-2v-6s-70c-lipo-battery-with-xt60-plug (109 × 35 × 51, 349 g)
// [HK6] hobbyking.com/turnigy-graphene-panther-5000mah-6s-80c-battery-pack.html (146 × 46 × 52, 712 g); internal resistances ≈
// [AMASS] AMASS connector catalogue: XT30U 20 A rated (16 AWG, ΔT < 85 °C)
// [LCSC] LCSC numbers checked with find_parts: TP4056-42-ESOP8 C16581, MCP73831T-2ACI/OT C424093,
//   BQ24072RGTR C140288, BQ25887RGER C2761614, DW01A-G C61503, FS8205A C16052,
//   S2B-PH-K-S C173752, XT30PW-M C53373776, XT60PW-M C98732, ME6211C33M5G-N C82942,
//   AP2112K-3.3TRG1 C51118, BH-18650-B1BA002 C2988620 (SMD 18650 holder, 77.1 × 20.7),
//   CR2032-BS-6-1 C70377, BAT-HLD-001 C7501066 (SMD CR2032 retainer, 15.5 × 22.9 × 4.2 [TE catalogue])

import type { StdSpec } from './stdparts'

export type ChemKey = 'li-ion' | 'lipo' | 'lihv' | 'lifepo4' | 'nimh' | 'alkaline' | 'li-coin'

export interface Chemistry {
  name: string
  /** Per cell, V. */
  nominal: number
  full: number
  cutoff: number
  storage?: number
  rechargeable: boolean
  /** Specific energy of cells, Wh/kg (≈). */
  wh_kg: [number, number]
  /** °C. */
  charge_temp?: [number, number]
  discharge_temp: [number, number]
  cycles: string
  charge: string
  /** Fraction of the rated capacity to plan with (reserve for ageing, cutoff margin). */
  usable: number
  /** Light-load voltage per cell by state of charge [soc, V] (≈, typical curve shape). */
  curve: [number, number][]
  notes: string
}

export const CHEMISTRIES: Record<ChemKey, Chemistry> = {
  'li-ion': {
    name: 'Li-ion cylindrical (NMC/NCA: 18650, 21700)',
    nominal: 3.6,
    full: 4.2,
    cutoff: 3.0,
    storage: 3.8,
    rechargeable: true,
    wh_kg: [200, 265],
    charge_temp: [0, 45],
    discharge_temp: [-20, 60],
    cycles: '≈ 300-1000 to 70-80 % (high-drain cells fewer at high rates)',
    charge: 'CC/CV to 4.20 V, ≤ 0.5-1 C (datasheet standard charge), end at ≈ C/20',
    usable: 0.8,
    curve: [[1, 4.2], [0.9, 4.05], [0.8, 3.95], [0.7, 3.87], [0.6, 3.8], [0.5, 3.74], [0.4, 3.68], [0.3, 3.62], [0.2, 3.55], [0.1, 3.42], [0.05, 3.3], [0, 3.0]],
    notes: 'Bare cells have no protection: a pack needs a BMS (over/under voltage, over current, short), cells of one model and batch, spot-welded nickel (never solder to the can). Most energy per gram and per litre; high-drain cells (P28A, P42A, P45B, 30Q, 40T) give 15-45 A.',
  },
  lipo: {
    name: 'LiPo (lithium polymer pouch / RC pack)',
    nominal: 3.7,
    full: 4.2,
    cutoff: 3.3,
    storage: 3.8,
    rechargeable: true,
    wh_kg: [130, 200],
    charge_temp: [0, 45],
    discharge_temp: [-20, 60],
    cycles: '≈ 150-500 (shorter when run hot, stored full or below 3.0 V)',
    charge: 'CC/CV to 4.20 V/cell at ≤ 1 C (RC packs: balance charger on the balance lead)',
    usable: 0.8,
    curve: [[1, 4.2], [0.9, 4.05], [0.8, 3.95], [0.7, 3.87], [0.6, 3.82], [0.5, 3.78], [0.4, 3.74], [0.3, 3.7], [0.2, 3.65], [0.1, 3.55], [0.05, 3.45], [0, 3.3]],
    notes: 'Soft pouch: swells and burns when punctured, overcharged or over-discharged; no rigid can, so the mount must not press on it. RC packs have no protection circuit: low-voltage cutoff in the ESC/firmware, a fuse, and balance charging. Small 1S pouches usually carry a PCM (protection board).',
  },
  lihv: {
    name: 'LiHV (high-voltage LiPo)',
    nominal: 3.8,
    full: 4.35,
    cutoff: 3.3,
    storage: 3.85,
    rechargeable: true,
    wh_kg: [140, 210],
    charge_temp: [0, 45],
    discharge_temp: [-20, 60],
    cycles: '≈ 150-300',
    charge: 'CC/CV to 4.35 V/cell with a charger set to LiHV (a LiPo charger at 4.20 V just gives less capacity)',
    usable: 0.8,
    curve: [[1, 4.35], [0.9, 4.18], [0.8, 4.05], [0.7, 3.95], [0.6, 3.88], [0.5, 3.83], [0.4, 3.78], [0.3, 3.73], [0.2, 3.67], [0.1, 3.56], [0.05, 3.45], [0, 3.3]],
    notes: 'A few % more energy, full charge 4.35 V/cell: check every device against 4.35 × S.',
  },
  lifepo4: {
    name: 'LiFePO4 (LFP: 18650, 26650, prismatic)',
    nominal: 3.2,
    full: 3.65,
    cutoff: 2.5,
    storage: 3.3,
    rechargeable: true,
    wh_kg: [90, 160],
    charge_temp: [0, 45],
    discharge_temp: [-20, 60],
    cycles: '≈ 2000+',
    charge: 'CC/CV to 3.60-3.65 V/cell with an LFP charger (a 4.2 V Li-ion charger overcharges it)',
    usable: 0.85,
    curve: [[1, 3.45], [0.9, 3.34], [0.8, 3.32], [0.7, 3.3], [0.5, 3.28], [0.3, 3.25], [0.2, 3.2], [0.1, 3.05], [0.05, 2.9], [0, 2.5]],
    notes: 'The safest lithium chemistry (no thermal runaway under abuse like NMC), flat curve, long life, but ≈ half the energy per gram. 4S ≈ 12.8 V replaces a lead-acid battery. The flat curve makes charge state hard to read from voltage.',
  },
  nimh: {
    name: 'NiMH (AA, AAA, sub-C packs)',
    nominal: 1.2,
    full: 1.45,
    cutoff: 1.0,
    rechargeable: true,
    wh_kg: [60, 100],
    charge_temp: [0, 45],
    discharge_temp: [-20, 50],
    cycles: '≈ 500-2100 (Eneloop rated up to 2100)',
    charge: 'Constant current with -ΔV / dT/dt termination (a smart charger), or ≤ 0.1 C timed; no CV',
    usable: 0.85,
    curve: [[1, 1.4], [0.9, 1.3], [0.7, 1.25], [0.5, 1.22], [0.3, 1.19], [0.2, 1.17], [0.1, 1.12], [0.05, 1.08], [0, 1.0]],
    notes: 'Robust, no fire risk to speak of, low internal resistance (good for 4.8-6 V servo packs: 4-5 cells), self-discharge (low-self-discharge cells like Eneloop keep ≈ 70-85 % for a year).',
  },
  alkaline: {
    name: 'Alkaline (primary AA, AAA, 9 V)',
    nominal: 1.5,
    full: 1.6,
    cutoff: 1.0,
    rechargeable: false,
    wh_kg: [100, 160],
    discharge_temp: [-18, 55],
    cycles: 'primary (one use)',
    charge: 'never charge',
    usable: 0.9,
    curve: [[1, 1.58], [0.9, 1.45], [0.7, 1.35], [0.5, 1.26], [0.3, 1.18], [0.2, 1.13], [0.1, 1.06], [0.05, 1.02], [0, 0.9]],
    notes: 'Capacity falls steeply with current (≈ 2.8 Ah at 25 mA, ≈ 1-1.5 Ah at 500 mA for an AA): fine for remotes, clocks and sensors, poor for motors. Leaks when left in a device flat.',
  },
  'li-coin': {
    name: 'Lithium coin (Li-MnO2: CR2032, CR2025, CR2450)',
    nominal: 3.0,
    full: 3.2,
    cutoff: 2.0,
    rechargeable: false,
    wh_kg: [190, 230],
    discharge_temp: [-30, 60],
    cycles: 'primary (one use)',
    charge: 'never charge (UL: block any charging path with a diode and a series resistor)',
    usable: 0.85,
    curve: [[1, 3.2], [0.9, 3.0], [0.7, 2.95], [0.5, 2.9], [0.3, 2.85], [0.2, 2.8], [0.1, 2.65], [0.05, 2.5], [0, 2.0]],
    notes: 'High internal resistance (≈ 10-20 Ω fresh, more when cold): ≈ 0.2-3 mA continuous; radio bursts of 10-20 mA need a ≥ 100 µF buffer capacitor and still cost capacity. For RTC backup, BLE beacons and remotes.',
  },
}

export type CellFormat = '18650' | '21700' | '26650' | 'AA' | 'AAA' | 'CR2032' | '9V'

export interface CellData {
  maker: string
  model: string
  format: CellFormat
  chem: ChemKey
  /** mAh (rated / typical). */
  capacity: number
  /** Max continuous discharge, A. */
  cont_a: number
  /** Short pulse (≈ 10 s) where given, A. */
  pulse_a?: number
  /** DC internal resistance per cell, mΩ (≈). */
  ir_mohm: number
  /** g */
  mass: number
  /** Cylinders: diameter and length (with the positive button); boxes: x, y, z. */
  d?: number
  h: number
  box?: [number, number, number]
  /** Cells in series inside (9 V = 6). */
  internal_s?: number
  source: string
  note?: string
}

/** Cells by std_part size. Generic "18650"/"21700" are a mid-range high-drain cell (≈). */
export const CELLS: Record<string, CellData> = {
  '18650': { maker: 'generic', model: '18650 (≈ 3000 mAh, 10 A class)', format: '18650', chem: 'li-ion', capacity: 3000, cont_a: 10, ir_mohm: 30, mass: 47, d: 18.4, h: 65.2, source: '≈ typical of name-brand cells', note: 'Pick a named cell for real ratings; unbranded "9900 mAh" 18650s are fake.' },
  '18650-30Q': { maker: 'Samsung', model: 'INR18650-30Q', format: '18650', chem: 'li-ion', capacity: 3000, cont_a: 15, ir_mohm: 22, mass: 46, d: 18.4, h: 65, source: '[30Q] ≤ 48 g' },
  '18650-35E': { maker: 'Samsung', model: 'INR18650-35E', format: '18650', chem: 'li-ion', capacity: 3400, cont_a: 8, ir_mohm: 40, mass: 48, d: 18.4, h: 65.2, source: 'Samsung spec (≈ 8 A, ≈ 48-50 g)', note: 'energy cell: long runtime, low current' },
  '18650-P28A': { maker: 'Molicel', model: 'INR18650-P28A', format: '18650', chem: 'li-ion', capacity: 2800, cont_a: 35, ir_mohm: 13, mass: 46, d: 18.4, h: 65.2, source: '[P28A]' },
  '18650-VTC6': { maker: 'Murata (Sony)', model: 'US18650VTC6', format: '18650', chem: 'li-ion', capacity: 3000, cont_a: 15, ir_mohm: 20, mass: 46.6, d: 18.4, h: 65.2, source: '[VTC6]' },
  '18650-HG2': { maker: 'LG', model: 'INR18650HG2', format: '18650', chem: 'li-ion', capacity: 3000, cont_a: 20, ir_mohm: 20, mass: 47, d: 18.4, h: 65.2, source: '[HG2]' },
  '18650-NCR18650B': { maker: 'Panasonic', model: 'NCR18650B', format: '18650', chem: 'li-ion', capacity: 3350, cont_a: 4.9, ir_mohm: 50, mass: 48.5, d: 18.6, h: 65.3, source: '[NCRB] max 48.5 g; ≈ 4.9 A (2 C)', note: 'energy cell: not for motors or servos' },
  '21700': { maker: 'generic', model: '21700 (≈ 4500 mAh, 15 A class)', format: '21700', chem: 'li-ion', capacity: 4500, cont_a: 15, ir_mohm: 20, mass: 68, d: 21.2, h: 70.3, source: '≈ typical of name-brand cells' },
  '21700-40T': { maker: 'Samsung', model: 'INR21700-40T', format: '21700', chem: 'li-ion', capacity: 4000, cont_a: 35, ir_mohm: 12, mass: 67, d: 21.1, h: 70.4, source: '[40T]' },
  '21700-50E': { maker: 'Samsung', model: 'INR21700-50E', format: '21700', chem: 'li-ion', capacity: 4900, cont_a: 9.8, ir_mohm: 25, mass: 69, d: 21.2, h: 70.3, source: '[50E] (≈ 69 g)', note: 'energy cell' },
  '21700-P42A': { maker: 'Molicel', model: 'INR21700-P42A', format: '21700', chem: 'li-ion', capacity: 4200, cont_a: 45, ir_mohm: 12, mass: 70, d: 21.2, h: 70.3, source: 'Molicel spec (45 A; ≈ 70 g)' },
  '21700-P45B': { maker: 'Molicel', model: 'INR21700-P45B', format: '21700', chem: 'li-ion', capacity: 4500, cont_a: 45, ir_mohm: 10, mass: 70, d: 21.2, h: 70.3, source: '[P45B] (≈ 70 g)' },
  '21700-M50LT': { maker: 'LG', model: 'INR21700-M50LT', format: '21700', chem: 'li-ion', capacity: 4800, cont_a: 14.4, ir_mohm: 25, mass: 67.5, d: 21.2, h: 70.3, source: '[M50LT]' },
  'LiFePO4-26650': { maker: 'A123 / LithiumWerks', model: 'ANR26650m1B', format: '26650', chem: 'lifepo4', capacity: 2500, cont_a: 50, pulse_a: 120, ir_mohm: 8, mass: 76, d: 26, h: 65, source: '[A123]' },
  AA: { maker: 'Energizer', model: 'E91 alkaline AA', format: 'AA', chem: 'alkaline', capacity: 2850, cont_a: 1, ir_mohm: 150, mass: 23, d: 14.5, h: 50.5, source: '[E91] capacity at low drain; ≈ 1 A practical max', note: 'capacity falls with current (planner derates it)' },
  'AA-NiMH': { maker: 'Panasonic', model: 'Eneloop BK-3MCC AA', format: 'AA', chem: 'nimh', capacity: 2000, cont_a: 4, ir_mohm: 30, mass: 27, d: 14.35, h: 50.4, source: '[ENELOOP] (≈ 4 A practical max)' },
  AAA: { maker: 'Energizer', model: 'E92 alkaline AAA', format: 'AAA', chem: 'alkaline', capacity: 1200, cont_a: 0.5, ir_mohm: 200, mass: 11.5, d: 10.5, h: 44.5, source: '≈ Energizer E92 (low drain)' },
  'AAA-NiMH': { maker: 'Panasonic', model: 'Eneloop AAA', format: 'AAA', chem: 'nimh', capacity: 800, cont_a: 2, ir_mohm: 50, mass: 12, d: 10.5, h: 44.5, source: '≈ Eneloop AAA' },
  CR2032: { maker: 'Energizer', model: 'CR2032', format: 'CR2032', chem: 'li-coin', capacity: 235, cont_a: 0.003, pulse_a: 0.015, ir_mohm: 15000, mass: 3, d: 20, h: 3.2, source: '[CR2032] (current limits ≈)' },
  '9V': { maker: 'Energizer', model: '522 alkaline 9 V (6LR61)', format: '9V', chem: 'alkaline', capacity: 550, cont_a: 0.1, ir_mohm: 1500, mass: 45, h: 48.5, box: [26.5, 17.5, 48.5], internal_s: 6, source: '≈ Energizer 522; IEC 6LR61 48.5 × 26.5 × 17.5', note: 'poor energy for its size; smoke alarms and test gear' },
}

export interface PackData {
  kind: 'pouch' | 'rc'
  chem: ChemKey
  s: number
  capacity: number
  /** Continuous C (label) and 10 s burst C where given. Pouch cells: 1 C typical. */
  c_cont: number
  c_burst?: number
  /** g */
  mass: number
  /** Length (along the leads, X) × width (Y) × thickness (Z), mm. */
  size: [number, number, number]
  leads: string
  balance?: string
  /** A protection board (PCM) is built in. */
  protection: boolean
  /** Per cell, mΩ (≈). */
  ir_mohm: number
  source: string
}

export const PACKS: Record<string, PackData> = {
  'LiPo-1S-100': { kind: 'pouch', chem: 'lipo', s: 1, capacity: 100, c_cont: 1, mass: 3, size: [31, 11.5, 3.8], leads: 'JST-PH 2.0 (check polarity)', protection: true, ir_mohm: 500, source: '[ADA] 1570' },
  'LiPo-1S-500': { kind: 'pouch', chem: 'lipo', s: 1, capacity: 500, c_cont: 1, mass: 10.5, size: [36, 29, 4.75], leads: 'JST-PH 2.0 (check polarity)', protection: true, ir_mohm: 150, source: '[ADA] 1578 (503035)' },
  'LiPo-1S-1000': { kind: 'pouch', chem: 'lipo', s: 1, capacity: 1000, c_cont: 1, mass: 20, size: [50, 34, 5], leads: 'JST-PH 2.0 (check polarity)', protection: true, ir_mohm: 100, source: '≈ 503450 cell (5 × 34 × 50), ≈ 20 g' },
  'LiPo-1S-1200': { kind: 'pouch', chem: 'lipo', s: 1, capacity: 1200, c_cont: 1, mass: 23, size: [62, 34, 5], leads: 'JST-PH 2.0 (check polarity)', protection: true, ir_mohm: 90, source: '[ADA] 258' },
  'LiPo-1S-2000': { kind: 'pouch', chem: 'lipo', s: 1, capacity: 2000, c_cont: 1, mass: 34, size: [60, 36, 7], leads: 'JST-PH 2.0 (check polarity)', protection: true, ir_mohm: 70, source: '[ADA] 2011' },
  'LiPo-2S-1300': { kind: 'rc', chem: 'lipo', s: 2, capacity: 1300, c_cont: 20, c_burst: 30, mass: 81, size: [73, 35, 17], leads: 'XT60', balance: 'JST-XH 3-pin', protection: false, ir_mohm: 15, source: '[HK] Turnigy 1300 2S 20C' },
  'LiPo-2S-2200': { kind: 'rc', chem: 'lipo', s: 2, capacity: 2200, c_cont: 25, c_burst: 50, mass: 130, size: [104, 35, 17], leads: 'XT60', balance: 'JST-XH 3-pin', protection: false, ir_mohm: 9, source: '[HK] Turnigy 2200 2S 25C (120-134 g, 16-18 mm by batch)' },
  'LiPo-3S-2200': { kind: 'rc', chem: 'lipo', s: 3, capacity: 2200, c_cont: 25, c_burst: 35, mass: 188, size: [105, 33, 24], leads: 'XT60', balance: 'JST-XH 4-pin', protection: false, ir_mohm: 9, source: '[HK] Turnigy 2200 3S 25C (178-188 g)' },
  'LiPo-3S-5000': { kind: 'rc', chem: 'lipo', s: 3, capacity: 5000, c_cont: 25, c_burst: 30, mass: 412, size: [146, 50, 25], leads: 'XT90', balance: 'JST-XH 4-pin', protection: false, ir_mohm: 5, source: '[HK] Turnigy 5000 3S 25C' },
  'LiPo-4S-1500': { kind: 'rc', chem: 'lipo', s: 4, capacity: 1500, c_cont: 100, mass: 183, size: [73.5, 35, 34], leads: 'XT60', balance: 'JST-XH 5-pin', protection: false, ir_mohm: 6, source: '[CNHL] Black 100C (label; drone pack)' },
  'LiPo-6S-2200': { kind: 'rc', chem: 'lipo', s: 6, capacity: 2200, c_cont: 70, c_burst: 140, mass: 349, size: [109, 51, 35], leads: 'XT60', balance: 'JST-XH 7-pin', protection: false, ir_mohm: 5, source: '[CNHL6] G+Plus 2200 6S 70C (349 g bare; 396 g with leads by some sellers)' },
  'LiPo-6S-5000': { kind: 'rc', chem: 'lipo', s: 6, capacity: 5000, c_cont: 100, c_burst: 200, mass: 712, size: [146, 52, 46], leads: 'XT90', balance: 'JST-XH 7-pin', protection: false, ir_mohm: 3, source: '[HK6] Turnigy Graphene 5000 6S 100C (712 g; CNHL G+Plus 5000 6S 100C: 146 × 53 × 48, 815 g)' },
}

/** Hobby C labels are optimistic: plan peaks at this share of label × capacity (≈). */
export const C_REALISM = 0.7

export interface HolderData {
  /** Battery std_part size it takes. */
  cell: CellFormat
  n: number
  wiring: 'single' | 'series'
  /** Body L (along the cells, X) × W (Y) × H (Z), floor under the cells, cell pitch across. */
  L: number
  W: number
  H: number
  floor: number
  pitch: number
  mass: number
  mpn?: string
  lcsc?: string[]
  source: string
  note: string
}

export const HOLDERS: Record<string, HolderData> = {
  '18650x1': { cell: '18650', n: 1, wiring: 'single', L: 77.1, W: 20.7, H: 15, floor: 1, pitch: 0, mass: 8, mpn: 'MYOUNG BH-18650-B1BA002 (SMD)', lcsc: ['C2988620'], source: 'footprint 77.1 × 20.7 [LCSC]; height ≈', note: 'Keystone 1042 is the same job at 86.0 × 20.65 mm. Spring contacts: add a strap or lid so a drop does not throw the cell out.' },
  '18650x2': { cell: '18650', n: 2, wiring: 'series', L: 77, W: 41, H: 20, floor: 1, pitch: 20.5, mass: 16, source: '≈ generic 2 × 18650 wire-lead holder', note: 'Series (2S) holders: needs a 2S BMS between holder and load; cells side by side, opposite way round.' },
  '21700x1': { cell: '21700', n: 1, wiring: 'single', L: 82, W: 23.5, H: 17, floor: 1, pitch: 0, mass: 10, source: '≈ generic 21700 holder', note: 'Spring contacts: add a strap or lid.' },
  AAx2: { cell: 'AA', n: 2, wiring: 'series', L: 57.5, W: 32, H: 15, floor: 0.8, pitch: 15.5, mass: 8, source: '≈ generic 2 × AA wire-lead holder', note: '3 V (alkaline) / 2.4 V (NiMH).' },
  AAx4: { cell: 'AA', n: 4, wiring: 'series', L: 58, W: 62.5, H: 15, floor: 0.8, pitch: 15.5, mass: 15, source: '≈ generic 4 × AA flat holder (62 × 58 × 15)', note: '6 V alkaline (6.4 fresh) / 4.8 V NiMH: the classic receiver pack.' },
  CR2032: { cell: 'CR2032', n: 1, wiring: 'single', L: 22.9, W: 15.5, H: 4.2, floor: 0.6, pitch: 0, mass: 1, mpn: 'TE/Linx BAT-HLD-001 (SMD retainer)', lcsc: ['C7501066', 'C70377 (CR2032-BS-6-1, THT)'], source: '[TE catalogue] 15.5 × 22.9 × 4.2', note: 'The coin overhangs the retainer; keep 0.5 mm free around Ø20.' },
}

export interface ConnectorData {
  name: string
  pitch?: number
  /** Continuous (maker rating where there is one) and hobby burst current, A (≈). */
  rated_a: number
  burst_a: number
  use: string
  lcsc?: string
}

export const BATTERY_CONNECTORS: ConnectorData[] = [
  { name: 'JST-SH 1.0 mm', pitch: 1, rated_a: 1, burst_a: 1, use: 'tiny 1S cells (≤ 300 mAh), wearables' },
  { name: 'JST-PH 2.0 mm', pitch: 2, rated_a: 2, burst_a: 2, use: '1S pouch cells to a dev board; polarity differs between sellers: check before plugging in', lcsc: 'C173752 (S2B-PH-K-S side entry)' },
  { name: 'JST-XH 2.54 mm', pitch: 2.5, rated_a: 3, burst_a: 3, use: 'balance leads (S + 1 pins), small packs' },
  { name: 'JST-RCY / BEC', rated_a: 3, burst_a: 5, use: 'small RC packs and receiver/BEC leads (≈)' },
  { name: 'XT30', rated_a: 20, burst_a: 30, use: '2S-4S packs up to ≈ 20 A (small robots, 3"-4" drones)', lcsc: 'C53373776 (XT30PW-M PCB)' },
  { name: 'XT60', rated_a: 30, burst_a: 60, use: 'the default for 2-6S packs ≈ 30 A (hexapods, rovers, 5" drones)', lcsc: 'C98732 (XT60PW-M PCB)' },
  { name: 'XT90', rated_a: 40, burst_a: 90, use: 'big packs, ≥ 40 A (≈)' },
  { name: 'Deans / T-plug', rated_a: 40, burst_a: 60, use: 'older RC packs (≈; no maker rating, prefer XT60)' },
  { name: 'EC3', rated_a: 40, burst_a: 60, use: 'older RC packs (≈)' },
]

/** Copper wire, short runs in a chassis (≈, PVC/silicone): AWG → continuous A. */
export const WIRE_AWG: [number, number][] = [[28, 1], [26, 1.5], [24, 2.5], [22, 4], [20, 6], [18, 9], [16, 14], [14, 20], [12, 28], [10, 38]]

export interface ChargerData {
  name: string
  chem: ChemKey[]
  s: number
  max_a: number
  lcsc?: string
  note: string
}

export const CHARGERS: ChargerData[] = [
  { name: 'MCP73831 (SOT-23-5)', chem: ['li-ion', 'lipo'], s: 1, max_a: 0.5, lcsc: 'C424093', note: 'linear, 4.20 V (-2 suffix), PROG resistor sets the current; small cells' },
  { name: 'TP4056 (ESOP-8)', chem: ['li-ion', 'lipo'], s: 1, max_a: 1, lcsc: 'C16581', note: 'linear 1 A, RPROG sets the current; no power path (the load shares the charge current), gets hot at 1 A from 5 V' },
  { name: 'BQ24072 (QFN-16)', chem: ['li-ion', 'lipo'], s: 1, max_a: 1.5, lcsc: 'C140288', note: 'power path: runs the system from USB while charging, thermistor input' },
  { name: 'BQ25887 (QFN-24)', chem: ['li-ion', 'lipo'], s: 2, max_a: 2, lcsc: 'C2761614', note: '2S boost charger from USB 5 V with cell balancing (needs the mid-point tap)' },
  { name: 'DW01A + FS8205A', chem: ['li-ion', 'lipo'], s: 1, max_a: 3, lcsc: 'C61503 + C16052', note: '1S protection (over/under voltage, over current, short) for a bare cell; not a charger' },
]

/** LDO / regulator suggestions for small loads. */
export const REGULATORS = [
  { name: 'ME6211C33 (SOT-23-5)', out: 3.3, max_a: 0.5, lcsc: 'C82942', note: 'LDO, ≈ 100 mV dropout at 100 mA, 40 µA Iq' },
  { name: 'AP2112K-3.3 (SOT-25)', out: 3.3, max_a: 0.6, lcsc: 'C51118', note: 'LDO, ≈ 250 mV dropout at 600 mA' },
]

// ── Arithmetic ────────────────────────────────────────────────────────

const r = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d

export function chemistry(key: ChemKey): Chemistry {
  const c = CHEMISTRIES[key]
  if (!c) throw new Error(`unknown chemistry "${key}"; chemistries: ${Object.keys(CHEMISTRIES).join(', ')}`)
  return c
}

/** Pack voltages for S cells in series. */
export function packVoltage(chem: ChemKey, s: number): { nominal: number; full: number; cutoff: number; storage?: number } {
  const c = chemistry(chem)
  return { nominal: r(c.nominal * s), full: r(c.full * s), cutoff: r(c.cutoff * s), ...(c.storage ? { storage: r(c.storage * s) } : {}) }
}

/** Light-load cell voltage at a state of charge (0..1). */
export function cellVoltageAt(chem: ChemKey, soc: number): number {
  const cv = chemistry(chem).curve
  const s = Math.max(0, Math.min(1, soc))
  for (let i = 0; i < cv.length - 1; i++) {
    const [s0, v0] = cv[i]
    const [s1, v1] = cv[i + 1]
    if (s <= s0 && s >= s1) return v1 + ((v0 - v1) * (s - s1)) / (s0 - s1 || 1)
  }
  return cv[cv.length - 1][1]
}

/** Share of the capacity delivered before the cell (light-load curve) falls to v. */
export function fractionAbove(chem: ChemKey, v: number): number {
  const cv = chemistry(chem).curve
  if (v <= cv[cv.length - 1][1]) return 1
  if (v > cv[0][1]) return 0
  for (let i = 0; i < cv.length - 1; i++) {
    const [s0, v0] = cv[i]
    const [s1, v1] = cv[i + 1]
    if (v <= v0 && v >= v1) return 1 - (s1 + ((s0 - s1) * (v - v1)) / (v0 - v1 || 1))
  }
  return 0
}

/** Runtime, hours: usable share of the capacity over the average current. */
export function runtime(capacity_mah: number, avg_a: number, usable = 0.8): number {
  if (!(avg_a > 0)) return Infinity
  return (usable * capacity_mah) / 1000 / avg_a
}

/** Voltage drop at a current through an internal resistance (Ω). */
export function sag(current_a: number, ir_ohm: number): number {
  return current_a * ir_ohm
}

export interface PackSummary {
  s: number
  p: number
  chem: ChemKey
  capacity_mah: number
  energy_wh: number
  max_cont_a: number
  pulse_a?: number
  /** Pack resistance, Ω (cells + ≈ 5 mΩ of strip and wire). */
  ir_ohm: number
  mass_g: number
  size_mm: [number, number, number]
  voltage: ReturnType<typeof packVoltage>
}

/** A pack built from S × P cells: capacity, current, mass (+10 % for strip, wrap, BMS ≈) and a flat-brick size (≈). */
export function packFromCells(cell: CellData | string, s: number, p = 1): PackSummary {
  const c = typeof cell === 'string' ? cellData(cell) : cell
  if (!(s >= 1 && p >= 1 && Number.isInteger(s) && Number.isInteger(p))) throw new Error(`S and P must be whole numbers ≥ 1 (got ${s}S${p}P)`)
  const ss = s * (c.internal_s ?? 1)
  const n = s * p
  const v = packVoltage(c.chem, ss)
  const rows = n <= 3 ? 1 : n <= 8 ? 2 : 3
  const cols = Math.ceil(n / rows)
  const li = c.chem === 'li-ion' || c.chem === 'lifepo4'
  const size: [number, number, number] = c.box ? [c.box[0] * cols, c.box[1] * rows, c.box[2]] : [r(c.h + (li ? 2 : 0), 1), r(cols * c.d! + 1, 1), r(rows * c.d! + 1, 1)]
  return {
    s: ss,
    p,
    chem: c.chem,
    capacity_mah: c.capacity * p,
    energy_wh: r((v.nominal * c.capacity * p) / 1000, 1),
    max_cont_a: r(c.cont_a * p, 3),
    ...(c.pulse_a ? { pulse_a: r(c.pulse_a * p, 3) } : {}),
    ir_ohm: r((c.ir_mohm * s) / p / 1000 + (n > 1 ? 0.005 : 0), 4),
    mass_g: r(c.mass * n * (li && n > 1 ? 1.1 : 1), 1),
    size_mm: size,
    voltage: v,
  }
}

export function cellData(size: string): CellData {
  const key = Object.keys(CELLS).find((k) => k.toLowerCase() === size.trim().toLowerCase())
  if (!key) throw new Error(`unknown cell "${size}"`)
  return CELLS[key]
}

// ── Battery std_part specs ─────────────────────────────────────────────

/** Sizes of std_part battery (cells and packs). */
export const BATTERY_SIZES = [...Object.keys(CELLS), ...Object.keys(PACKS)]
export const HOLDER_SIZES = Object.keys(HOLDERS)

const UP: [number, number, number] = [0, 0, 1]
const DOWN: [number, number, number] = [0, 0, -1]

/** Pouch / RC pack edges: rounded by this (mm). */
export function packRound(pk: PackData): number {
  return Math.min(pk.size[2] * 0.3, pk.kind === 'rc' ? 3 : 1)
}

/**
 * Natural frames. Cylindrical cells: axis Z, negative end on z = 0, the
 * positive button up to z = h. Coin cells: the positive can on z = 0, the
 * negative cap up. 9 V: standing on z = 0, snaps on top. Pouch cells and RC
 * packs: lying flat, centered on X/Y, z = 0..thickness, the leads leaving
 * the +X end.
 */
export function batterySpec(size: string): StdSpec {
  const key = batteryKey(size)
  if (!key) throw new Error(`unknown battery "${size}"; sizes: ${BATTERY_SIZES.join(', ')} (find_std_parts kind "battery"; battery_plan picks one for a load)`)
  const info = batteryInfo(key)
  const pk = PACKS[key]
  if (pk) {
    const [L, W, T] = pk.size
    const v = packVoltage(pk.chem, pk.s)
    return {
      kind: 'battery',
      size: key,
      designation: `${pk.chem === 'lipo' ? 'LiPo' : pk.chem} ${pk.s}S ${pk.capacity} mAh ${v.nominal} V${pk.kind === 'rc' ? ` ${pk.c_cont}C ${pk.leads}` : ' pouch cell with PCM'} (${L} × ${W} × ${T} mm)`,
      dims: { L, W, T, mass: pk.mass },
      mass_g: pk.mass,
      connectors: [
        { name: 'bottom', origin: [0, 0, 0], z: DOWN, note: 'bottom face center, z out of it: fasten it onto a tray or plate (then strap it: a pack is never held by friction)' },
        { name: 'top', origin: [0, 0, T], z: UP, note: 'top face center, z out of it (where a strap or lid presses)' },
        { name: 'center', origin: [0, 0, T / 2], z: UP, note: 'pack center, z up' },
        { name: 'leads', origin: [L / 2, 0, T / 2], z: [1, 0, 0], note: `end face where the leads leave (${pk.leads}${pk.balance ? ` + ${pk.balance} balance lead` : ''}), z out of it: leave ≥ 15 mm for the plug and the bend` },
        { name: 'end_back', origin: [-L / 2, 0, T / 2], z: [-1, 0, 0], note: 'end face away from the leads' },
        { name: 'side', origin: [0, W / 2, T / 2], z: [0, 1, 0], note: 'side face +Y' },
        { name: 'side_neg', origin: [0, -W / 2, T / 2], z: [0, -1, 0], note: 'side face -Y' },
        { name: 'positive', origin: [L / 2, W / 6, T / 2], z: [1, 0, 0], note: 'red lead exit (+), approximate' },
        { name: 'negative', origin: [L / 2, -W / 6, T / 2], z: [1, 0, 0], note: 'black lead exit (-), approximate' },
      ],
      battery: info,
    }
  }
  const c = CELLS[key]
  const v = packVoltage(c.chem, c.internal_s ?? 1)
  const name = `${c.maker === 'generic' ? '' : `${c.maker} `}${c.model}`
  if (c.box) {
    const [x, y, h] = c.box
    return {
      kind: 'battery',
      size: key,
      designation: `${name} ${v.nominal} V ${c.capacity} mAh (${x} × ${y} × ${h} mm)`,
      dims: { L: x, W: y, H: h, mass: c.mass },
      mass_g: c.mass,
      connectors: [
        { name: 'bottom', origin: [0, 0, 0], z: DOWN, note: 'bottom face center' },
        { name: 'top', origin: [0, 0, h], z: UP, note: 'top (snap terminals) face center' },
        { name: 'positive', origin: [-6.35, 0, h], z: UP, note: 'positive snap (the small round stud)' },
        { name: 'negative', origin: [6.35, 0, h], z: UP, note: 'negative snap (hexagonal socket)' },
        { name: 'side', origin: [0, y / 2, h / 2], z: [0, 1, 0], note: 'wide side face +Y' },
      ],
      battery: info,
    }
  }
  const d = c.d!
  const coin = c.format === 'CR2032'
  return {
    kind: 'battery',
    size: key,
    designation: `${name} ${c.format === 'AA' || c.format === 'AAA' ? '' : `${c.format} `}${v.nominal} V ${c.capacity} mAh (Ø${d} × ${c.h})`,
    dims: { d, h: c.h, mass: c.mass },
    mass_g: c.mass,
    connectors: coin
      ? [
          { name: 'positive', origin: [0, 0, 0], z: DOWN, radius: d / 2, note: 'the positive can (flat face with the print), z out of it: fasten it onto a holder slot' },
          { name: 'bottom', origin: [0, 0, 0], z: DOWN, radius: d / 2, note: 'same as positive' },
          { name: 'negative', origin: [0, 0, c.h], z: UP, note: 'the negative cap (smaller, raised face)' },
          { name: 'axis', origin: [0, 0, c.h / 2], z: UP, radius: d / 2, note: 'coin axis at its middle, z toward the negative cap' },
        ]
      : [
          { name: 'axis', origin: [0, 0, c.h / 2], z: UP, radius: d / 2, note: 'cell axis at its middle, z toward the positive end: concentric onto a battery_holder slot' },
          { name: 'positive', origin: [0, 0, c.h], z: UP, note: 'positive button tip, z out of it' },
          { name: 'negative', origin: [0, 0, 0], z: DOWN, note: 'negative end, z out of it' },
          { name: 'top', origin: [0, 0, c.h], z: UP, note: 'same as positive' },
          { name: 'bottom', origin: [0, 0, 0], z: DOWN, note: 'same as negative' },
        ],
    battery: info,
  }
}

/** Holder natural frame: base on z = 0, cells along X, centered on X/Y; slot_i on each cell axis (coin: on the seat), z toward that cell's positive end. */
export function holderSpec(size: string): StdSpec {
  const key = holderKey(size)
  if (!key) throw new Error(`unknown battery_holder "${size}"; sizes: ${HOLDER_SIZES.join(', ')}`)
  const h = HOLDERS[key]
  const cell = CELLS[h.cell]
  const d = cell.d!
  const coin = h.cell === 'CR2032'
  const slots = Array.from({ length: h.n }, (_, i) => {
    const y = (i - (h.n - 1) / 2) * h.pitch
    if (coin) return { name: `slot_${i + 1}`, origin: [0, 0, h.floor] as [number, number, number], z: UP, radius: d / 2, note: 'the seat under the coin, z up: fasten the cell\'s "positive" here (+ down onto the retainer\'s pad, as on BAT-HLD-001)' }
    // Series holders put neighbouring cells the opposite way round.
    const dir: [number, number, number] = h.wiring === 'series' && i % 2 === 1 ? [-1, 0, 0] : [1, 0, 0]
    return { name: `slot_${i + 1}`, origin: [0, y, h.floor + d / 2] as [number, number, number], z: dir, radius: d / 2, note: `cell ${i + 1} axis at its middle, z toward where its + end goes: mate the cell "axis" concentric here` }
  })
  return {
    kind: 'battery_holder',
    size: key,
    designation: `Battery holder ${h.n} × ${h.cell}${h.n > 1 ? ` (${h.wiring})` : ''}${h.mpn ? `, ${h.mpn}` : ''} (${h.L} × ${h.W} × ${h.H} mm)`,
    dims: { L: h.L, W: h.W, H: h.H, floor: h.floor, n: h.n, pitch: h.pitch, cell_d: d, cell_h: cell.h, mass: h.mass },
    mass_g: h.mass,
    connectors: [
      { name: 'bottom', origin: [0, 0, 0], z: DOWN, note: 'underside center, z out of it: fasten onto a plate or the board (then screw or glue it; the PCB version is soldered)' },
      { name: 'top', origin: [0, 0, h.H], z: UP, note: 'top of the walls, center' },
      ...slots,
    ],
    battery: {
      takes: `${h.n} × ${h.cell}`,
      wiring: h.wiring,
      ...(h.mpn ? { mpn: h.mpn } : {}),
      ...(h.lcsc ? { lcsc: h.lcsc } : {}),
      note: h.note,
      source: h.source,
    },
  }
}

export function batteryKey(size: string): string | undefined {
  const t = size.trim().toLowerCase()
  return BATTERY_SIZES.find((k) => k.toLowerCase() === t)
}

export function holderKey(size: string): string | undefined {
  const t = size.trim().toLowerCase()
  return HOLDER_SIZES.find((k) => k.toLowerCase() === t)
}

/** Electrical summary of a battery std_part size, for find_std_parts and the planner. */
export function batteryInfo(size: string): Record<string, unknown> {
  const key = batteryKey(size)
  if (!key) throw new Error(`unknown battery "${size}"; sizes: ${BATTERY_SIZES.join(', ')}`)
  const pk = PACKS[key]
  if (pk) {
    const v = packVoltage(pk.chem, pk.s)
    return {
      chemistry: pk.chem,
      config: `${pk.s}S1P`,
      volts: v,
      capacity_mah: pk.capacity,
      energy_wh: r((v.nominal * pk.capacity) / 1000, 1),
      max_cont_a: pk.kind === 'rc' ? r((pk.c_cont * pk.capacity) / 1000, 1) : r((pk.c_cont * pk.capacity) / 1000, 2),
      ...(pk.c_burst ? { burst_a: r((pk.c_burst * pk.capacity) / 1000, 1) } : {}),
      ...(pk.kind === 'rc' ? { plan_peak_a: r((C_REALISM * pk.c_cont * pk.capacity) / 1000, 1), c_rating: `${pk.c_cont}C${pk.c_burst ? ` / ${pk.c_burst}C burst` : ''} (label)` } : {}),
      ir_mohm_per_cell: pk.ir_mohm,
      mass_g: pk.mass,
      leads: pk.leads,
      ...(pk.balance ? { balance: pk.balance } : {}),
      protection: pk.protection ? 'PCM built in' : 'none: low-voltage cutoff, fuse and balance charging are up to you',
      charge: chargeText(pk.chem, pk.s, pk.capacity, !!pk.balance),
      temps_c: temps(pk.chem),
      source: pk.source,
    }
  }
  const c = CELLS[key]
  const s = c.internal_s ?? 1
  const v = packVoltage(c.chem, s)
  return {
    chemistry: c.chem,
    maker: c.maker,
    model: c.model,
    format: c.format,
    volts: v,
    capacity_mah: c.capacity,
    energy_wh: r((v.nominal * c.capacity) / 1000, 2),
    max_cont_a: c.cont_a,
    ...(c.pulse_a ? { pulse_a: c.pulse_a } : {}),
    ir_mohm: c.ir_mohm,
    mass_g: c.mass,
    protection: chemistry(c.chem).rechargeable && c.chem !== 'nimh' ? 'none (bare cell): a BMS / protection board is required' : 'not needed',
    charge: chargeText(c.chem, 1, c.capacity, false),
    temps_c: temps(c.chem),
    source: c.source,
    ...(c.note ? { note: c.note } : {}),
  }
}

function temps(chem: ChemKey) {
  const c = chemistry(chem)
  return { ...(c.charge_temp ? { charge: c.charge_temp } : {}), discharge: c.discharge_temp, source: '[BU410] typical; the cell datasheet rules' }
}

function chargeText(chem: ChemKey, s: number, capacity: number, balanceLead: boolean): string {
  const c = chemistry(chem)
  if (!c.rechargeable) return c.charge
  const li = chem === 'li-ion' || chem === 'lipo' || chem === 'lihv' || chem === 'lifepo4'
  const amps = r(Math.min(capacity / 1000, 2) * (chem === 'lifepo4' ? 1 : 0.5), 2)
  if (!li) return `${c.charge}; ≈ ${r((capacity / 1000) * 0.5, 2)} A (0.5 C) on a smart charger`
  if (s === 1) return `${c.charge}; ≈ ${amps} A (0.5 C) — on a board: MCP73831 (≤ 0.5 A, C424093), TP4056 (≤ 1 A, C16581) or BQ24072 (power path, C140288)`
  return `${c.charge}; ${s}S must be balance-charged${balanceLead ? ' through the balance lead' : ' (BMS with balancing, or a balance lead to an external charger)'}${s === 2 ? '; on a board: BQ25887 (2S from USB, balancing, C2761614)' : ''}`
}

// ── Planner ──────────────────────────────────────────────────────────

export interface PlanDevice {
  name: string
  volts_min?: number
  volts_max?: number
  avg_a: number
  peak_a: number
  count?: number
}

export interface PlanInput {
  load?: { avg_a: number; peak_a: number; volts_min?: number; volts_max?: number }
  devices?: PlanDevice[]
  runtime_h?: number
  max_mass_g?: number
  size_limit?: [number, number, number]
  chemistry?: ChemKey[]
  rechargeable?: boolean
  limit?: number
}

type Feed = 'direct' | 'ldo' | 'buck' | 'boost' | 'buck-boost'

interface Rail {
  device: string
  feed: Feed
  out_v?: number
  /** Regulator ratings to buy: continuous ≥ 1.5 × average, peak ≥ device peak. */
  cont_a?: number
  peak_a?: number
  note: string
}

const RAILS = [1.8, 3.3, 5, 6, 7.4, 9, 12, 24]
const DROPOUT: Record<Feed, number> = { direct: 0, ldo: 0.25, buck: 0.5, boost: 0, 'buck-boost': 0 }
const EFF: Record<Feed, number> = { direct: 1, ldo: 1, buck: 0.9, boost: 0.85, 'buck-boost': 0.85 }
/** Peak output power a small boost / buck-boost handles (≈); above it add cells in series. */
const BOOST_MAX_W = 30

interface Candidate {
  label: string
  std_part?: { kind: 'battery'; size: string; count?: number }
  holder?: string
  kind: 'cells' | 'pouch' | 'rc'
  chem: ChemKey
  s: number
  p: number
  capacity: number
  /** Peak rating (pulse where the cell has one, else continuous) and continuous rating, A. */
  rating_a: number
  cont_a?: number
  rating_note: string
  ir: number
  mass: number
  size: [number, number, number]
  protection: boolean
  balanceLead?: string
  leads?: string
  cellKey?: string
}

function candidates(input: PlanInput): Candidate[] {
  const out: Candidate[] = []
  const allow = (c: ChemKey) => (!input.chemistry?.length || input.chemistry.includes(c)) && (input.rechargeable === undefined || chemistry(c).rechargeable === input.rechargeable)
  for (const [key, pk] of Object.entries(PACKS)) {
    if (!allow(pk.chem)) continue
    out.push({
      label: `${key} (${pk.kind === 'rc' ? `RC pack ${pk.c_cont}C` : 'pouch cell with PCM'})`,
      std_part: { kind: 'battery', size: key },
      kind: pk.kind,
      chem: pk.chem,
      s: pk.s,
      p: 1,
      capacity: pk.capacity,
      rating_a: pk.kind === 'rc' ? (C_REALISM * pk.c_cont * pk.capacity) / 1000 : (pk.c_cont * pk.capacity) / 1000,
      rating_note: pk.kind === 'rc' ? `${pk.c_cont}C label × ${C_REALISM} (hobby labels are optimistic)` : `${pk.c_cont}C (pouch cell, PCM trips above)`,
      ir: (pk.ir_mohm * pk.s) / 1000 + 0.003,
      mass: pk.mass,
      size: pk.size,
      protection: pk.protection,
      balanceLead: pk.balance,
      leads: pk.leads,
    })
  }
  for (const [key, c] of Object.entries(CELLS)) {
    if (!allow(c.chem) || c.maker === 'generic') continue
    const li = c.chem === 'li-ion' || c.chem === 'lifepo4'
    const sMax = c.format === '9V' ? 2 : li ? 4 : c.format === 'CR2032' ? 2 : 6
    const pMax = li ? 4 : 2
    for (let s = 1; s <= sMax; s++) {
      for (let p = 1; p <= pMax; p++) {
        const pk = packFromCells(c, s, p)
        const n = s * p
        const holder = Object.entries(HOLDERS).find(([, h]) => h.cell === c.format && h.n === n && (n === 1 || p === 1))?.[0]
        out.push({
          label: `${s}S${p}P ${c.maker} ${c.model}${c.format === '9V' ? '' : ` (${c.format})`}`,
          std_part: { kind: 'battery', size: key, count: n },
          ...(holder ? { holder } : {}),
          kind: 'cells',
          chem: c.chem,
          s: pk.s,
          p,
          capacity: pk.capacity_mah,
          rating_a: pk.pulse_a ?? pk.max_cont_a,
          cont_a: pk.max_cont_a,
          rating_note: c.pulse_a ? `${c.pulse_a} A pulse per cell × ${p} (${c.cont_a} A continuous)` : `${c.cont_a} A continuous per cell × ${p}`,
          ir: pk.ir_ohm,
          mass: pk.mass_g,
          size: pk.size_mm,
          protection: false,
          cellKey: key,
        })
      }
    }
  }
  return out
}

function pickRail(lo: number, hi: number, fits: (v: number) => boolean, prefer: 'high' | 'low'): number | undefined {
  const inside = RAILS.filter((v) => v >= lo - 1e-9 && v <= hi + 1e-9 && fits(v))
  if (inside.length) return prefer === 'high' ? inside[inside.length - 1] : inside[0]
  const mid = r((lo + hi) / 2, 1)
  return Number.isFinite(mid) && fits(mid) ? mid : undefined
}

/** Alkaline / coin capacity falls with current (≈ rule of thumb). */
function derate(chem: ChemKey, perCellA: number): number {
  if (chem === 'alkaline') return 1 / (1 + 1.5 * perCellA)
  if (chem === 'li-coin') return 1 / (1 + (perCellA * 1000) / 2.5)
  return 1
}

const SERVO = /servo/i

interface Evaluated {
  c: Candidate
  rails: Rail[]
  avg: number
  peak: number
  usable: number
  runtime: number
  sagV: number
  margin: number
  boostW: number
  rejected?: string
  warnings: string[]
}

function evaluate(c: Candidate, devices: PlanDevice[], input: PlanInput): Evaluated {
  const ch = chemistry(c.chem)
  const full = ch.full * c.s
  const nom = ch.nominal * c.s
  const low = cellVoltageAt(c.chem, 0.1) * c.s
  const rails: Rail[] = []
  const warnings: string[] = []
  let avg = 0
  let peak = 0
  let need = ch.cutoff * c.s
  let boostW = 0
  // First pass: currents assuming the device current flows straight, for the sag estimate.
  const rough = devices.reduce((s, d) => s + d.peak_a * (d.count ?? 1), 0)
  for (const d of devices) {
    const n = d.count ?? 1
    const dAvg = d.avg_a * n
    const dPeak = d.peak_a * n
    const lo = d.volts_min ?? 0
    const hi = d.volts_max ?? Infinity
    const midLoaded = cellVoltageAt(c.chem, 0.5) * c.s - rough * c.ir
    const nomLoaded = nom - dAvg * c.ir
    let feed: Feed
    let out: number | undefined
    if (full <= hi + 1e-9 && midLoaded >= lo - 1e-9) {
      feed = 'direct'
      need = Math.max(need, lo + dPeak * c.ir)
    } else if ((out = pickRail(lo, hi, (v) => nomLoaded >= v + DROPOUT.buck || (nomLoaded >= v + DROPOUT.ldo && dPeak <= 0.5), 'high')) !== undefined) {
      const ldo = dPeak <= 0.5 && (full - out) * dAvg <= 0.25 && nomLoaded >= out + DROPOUT.ldo
      feed = ldo ? 'ldo' : 'buck'
      need = Math.max(need, out + DROPOUT[feed] + dPeak * c.ir)
    } else {
      out = pickRail(lo, hi, () => true, 'low') ?? lo
      feed = full < out ? 'boost' : 'buck-boost'
      boostW += out * dPeak
    }
    const vIn = feed === 'direct' || feed === 'ldo' ? 1 : out! / EFF[feed]
    const bAvg = feed === 'direct' || feed === 'ldo' ? dAvg : (dAvg * vIn) / nom
    const bPeak = feed === 'direct' || feed === 'ldo' ? dPeak : (dPeak * vIn) / Math.max(low, 0.5)
    avg += bAvg
    peak += bPeak
    const servo = SERVO.test(d.name)
    const rail: Rail = { device: d.name, feed, note: '' }
    if (feed === 'direct') rail.note = `straight from the pack (${r(ch.cutoff * c.s, 1)}-${r(full, 2)} V fits ${lo}-${hi === Infinity ? '∞' : hi} V)`
    else {
      rail.out_v = out
      rail.cont_a = r(dAvg * 1.5, 2)
      rail.peak_a = r(dPeak, 2)
      const name = feed === 'ldo' ? 'LDO' : feed === 'buck' ? (servo || dPeak >= 2 ? 'buck (UBEC/BEC for servos)' : 'buck converter') : feed === 'boost' ? 'boost converter' : 'buck-boost converter'
      rail.note = `${name} to ${out} V, ≥ ${rail.cont_a} A continuous and ≥ ${rail.peak_a} A peak${feed === 'ldo' ? ` (e.g. ${out === 3.3 ? 'ME6211C33 C82942 / AP2112K-3.3 C51118' : 'a low-dropout regulator'}; dissipates ≈ ${r((full - out!) * dAvg * 1000, 0)} mW at full charge)` : ''}`
      if (hi < full) warnings.push(`${d.name}: max ${hi} V is below the full-charge ${r(full, 2)} V of ${c.s}S ${c.chem}: ${feed === 'ldo' || feed === 'buck' ? `needs the ${name}` : 'needs a regulator'}${servo ? ' (servos straight on the pack burn out)' : ''}`)
    }
    rails.push(rail)
  }
  const sagV = peak * c.ir
  const perCell = avg / c.p
  // need already holds each direct device's minimum (or its regulator's input) plus the sag at its peak.
  const usableCurve = fractionAbove(c.chem, need / c.s)
  const usable = Math.max(0, Math.min(ch.usable, usableCurve) * derate(c.chem, perCell))
  const rt = runtime(c.capacity, avg, usable)
  const margin = c.rating_a / Math.max(peak, 1e-9)
  const ev: Evaluated = { c, rails, avg, peak, usable, runtime: rt, sagV, margin, boostW, warnings }
  if (boostW > BOOST_MAX_W) ev.rejected = `needs a ${r(boostW, 0)} W boost to reach the device voltage: use more cells in series`
  else if (usable <= 0.05) ev.rejected = `the pack sags below what the devices need (${r(need, 2)} V) almost at once`
  else if (margin < 1) ev.rejected = `peak ${r(peak, 1)} A is over its ${r(c.rating_a, 2)} A rating (${c.rating_note})`
  else if (avg > (c.cont_a ?? c.rating_a)) ev.rejected = `average ${r(avg, 3)} A is over its ${r(c.cont_a ?? c.rating_a, 3)} A continuous rating`
  else if (input.runtime_h !== undefined && rt < input.runtime_h) ev.rejected = `runtime ${r(rt, 2)} h < ${input.runtime_h} h`
  else if (input.max_mass_g !== undefined && c.mass > input.max_mass_g) ev.rejected = `${c.mass} g > ${input.max_mass_g} g`
  else if (input.size_limit && !fitsSize(c.size, input.size_limit)) ev.rejected = `${c.size.join(' × ')} mm does not fit ${input.size_limit.join(' × ')}`
  return ev
}

function fitsSize(size: number[], lim: number[]): boolean {
  const a = [...size].sort((x, y) => x - y)
  const b = [...lim].sort((x, y) => x - y)
  return a.every((v, i) => v <= b[i] + 1e-9)
}

function wireFor(a: number): number {
  return (WIRE_AWG.find(([, amps]) => amps >= a) ?? WIRE_AWG[WIRE_AWG.length - 1])[0]
}

function connectorFor(avg: number, peak: number): ConnectorData {
  return BATTERY_CONNECTORS.find((c) => c.rated_a >= avg && c.burst_a >= peak && !c.name.startsWith('JST-SH') && !c.name.startsWith('Deans') && !c.name.startsWith('EC3') && !c.name.startsWith('JST-RCY')) ?? BATTERY_CONNECTORS.find((c) => c.name === 'XT90')!
}

const FUSES = [0.5, 1, 1.5, 2, 3, 5, 7.5, 10, 15, 20, 25, 30, 40, 50, 60, 80, 100]

function protectionFor(c: Candidate, avg: number, peak: number): string[] {
  const ch = chemistry(c.chem)
  const out: string[] = []
  const lithium = ['li-ion', 'lipo', 'lihv', 'lifepo4'].includes(c.chem)
  if (lithium && c.kind === 'cells') out.push(`${c.s}S BMS rated ≥ ${r(Math.max(peak, avg * 1.5), 1)} A (over/under voltage, over current, short${c.s > 1 ? ', balancing' : ''}); cells of one model and batch, spot-welded`)
  if (c.kind === 'rc') out.push(`no protection inside: low-voltage cutoff at ≈ ${r(3.4 * c.s, 1)} V under load in the firmware / ESC, a fuse, and storage at ${r(3.8 * c.s, 1)} V`)
  if (c.kind === 'pouch') out.push('built-in PCM; still fuse it and add reverse-polarity protection (JST-PH polarity differs between sellers)')
  if (!ch.rechargeable) out.push('primary cells: reverse-polarity protection (P-MOSFET or Schottky) if users insert cells; no charging path')
  const fuse = FUSES.find((f) => f >= Math.max(peak, avg * 1.25)) ?? FUSES[FUSES.length - 1]
  if (peak > 0.5) out.push(`fuse ≈ ${fuse} A slow-blow close to the pack (above the ${r(peak, 1)} A peak, below the wire rating)`)
  return out
}

/** Battery options for a load, ranked, with the reasons; pure (no I/O). */
export function batteryPlan(input: PlanInput): Record<string, unknown> {
  const devices: PlanDevice[] = input.devices?.length ? input.devices : input.load ? [{ name: 'load', ...input.load }] : []
  if (!devices.length) throw new Error('give load { avg_a, peak_a, volts_min?, volts_max? } or devices [{ name, volts_min, volts_max, avg_a, peak_a }]')
  for (const d of devices) {
    if (!(d.avg_a >= 0) || !(d.peak_a >= d.avg_a)) throw new Error(`${d.name}: give avg_a ≥ 0 and peak_a ≥ avg_a (A)`)
    if (d.volts_min !== undefined && d.volts_max !== undefined && d.volts_min > d.volts_max) throw new Error(`${d.name}: volts_min ${d.volts_min} > volts_max ${d.volts_max}`)
  }
  const evals = candidates(input).map((c) => evaluate(c, devices, input))
  const ok = evals.filter((e) => !e.rejected)
  // Fewer cells in series are simpler (charging, balancing, regulator input rating): penalise S above the lowest that works per chemistry family.
  const family = (c: ChemKey) => (c === 'lipo' || c === 'li-ion' || c === 'lihv' ? 'lithium' : c)
  const sMin = new Map<string, number>()
  for (const e of ok) sMin.set(family(e.c.chem), Math.min(sMin.get(family(e.c.chem)) ?? 99, e.c.s))
  const cap = input.runtime_h ?? 2
  const score = (e: Evaluated) => {
    const base = input.runtime_h !== undefined ? e.c.mass : e.c.mass / Math.min(e.runtime, cap)
    const sPen = 1 + 0.15 * (e.c.s - (sMin.get(family(e.c.chem)) ?? e.c.s))
    const conv = e.rails.some((x) => x.feed === 'boost' || x.feed === 'buck-boost') ? 1.2 : 1
    return base * sPen * conv
  }
  ok.sort((a, b) => score(a) - score(b))
  const limit = input.limit ?? 8
  // The best of each chemistry and series count first (so different kinds of answer show), then the next best.
  const groups = new Map<string, Evaluated[]>()
  for (const e of ok) {
    const g = `${e.c.chem}-${e.c.s}S`
    groups.set(g, [...(groups.get(g) ?? []), e])
  }
  const picked: Evaluated[] = []
  for (let round = 0; round < 3 && picked.length < limit; round++) {
    const layer = [...groups.values()].map((l) => l[round]).filter((e): e is Evaluated => !!e)
    layer.sort((a, b) => score(a) - score(b))
    picked.push(...layer.slice(0, limit - picked.length))
  }
  const options = picked.map((e, i) => {
    const c = e.c
    const v = packVoltage(c.chem, c.s)
    const conn = connectorFor(e.avg, e.peak)
    const reasons: string[] = [
      `${r(e.runtime, 2)} h at ${r(e.avg, 3)} A from the pack (${Math.round(e.usable * 100)} % of ${c.capacity} mAh usable)`,
      `peak ${r(e.peak, 2)} A vs ${r(c.rating_a, 2)} A (${c.rating_note}): ×${r(e.margin, 1)} margin, sags ≈ ${r(e.sagV, 2)} V`,
    ]
    const warnings = [...e.warnings]
    if (c.s >= 2 && ['li-ion', 'lipo', 'lihv', 'lifepo4'].includes(c.chem)) warnings.push(`${c.s}S lithium must be balance-charged (${c.balanceLead ?? `${c.s + 1}-pin JST-XH balance lead or a balancing BMS`})`)
    if (c.kind === 'cells' && c.chem === 'li-ion' && c.s * c.p > 1) warnings.push('Li-ion cells in a pack: a BMS is required, never cells in series without one')
    if (e.margin < 1.5) warnings.push(`thin peak margin ×${r(e.margin, 2)}: expect sag and a warm pack; one size up is safer`)
    if (e.rails.some((x) => x.feed === 'ldo') && c.chem !== 'lifepo4') warnings.push('the LDO drops out near the end of the discharge: runtime counts only the capacity above that')
    if (chemistry(c.chem).rechargeable === false && e.avg > 0.1) warnings.push('primary cells at this current deliver much less than their rated capacity (derated above)')
    return {
      rank: i + 1,
      option: c.label,
      ...(c.std_part ? { std_part: c.std_part } : {}),
      ...(c.holder ? { holder: { kind: 'battery_holder', size: c.holder } } : {}),
      chemistry: c.chem,
      config: `${c.s}S${c.p}P`,
      volts: v,
      capacity_mah: c.capacity,
      energy_wh: r((v.nominal * c.capacity) / 1000, 1),
      runtime_h: r(e.runtime, 2),
      pack_avg_a: r(e.avg, 3),
      pack_peak_a: r(e.peak, 2),
      peak_rating_a: r(c.rating_a, 2),
      peak_margin: r(e.margin, 2),
      sag_v: r(e.sagV, 2),
      mass_g: r(c.mass, 1),
      size_mm: c.size,
      rails: e.rails,
      charge: chargeText(c.chem, c.s, c.capacity, !!c.balanceLead),
      protection: protectionFor(c, e.avg, e.peak),
      connector: c.leads ?? conn.name,
      // Wire heating follows the sustained current: the average with margin, or most of a long peak.
      wire_awg: wireFor(Math.max(e.avg * 1.5, e.peak * 0.7)),
      reasons,
      ...(warnings.length ? { warnings } : {}),
    }
  })
  const rejected = new Map<string, string>()
  for (const e of evals) if (e.rejected && rejected.size < 12 && !rejected.has(`${e.c.chem}-${e.c.s}S`)) rejected.set(`${e.c.chem}-${e.c.s}S`, `${e.c.label}: ${e.rejected}`)
  const general: string[] = []
  for (const d of devices) {
    if (d.volts_max === undefined) general.push(`${d.name}: no volts_max given; check its maximum against the pack's full-charge voltage (4.2 V/cell Li-ion/LiPo, 4.35 LiHV, 3.65 LiFePO4, 1.45 NiMH, 1.6 alkaline)`)
  }
  const totalPeak = devices.reduce((s, d) => s + d.peak_a * (d.count ?? 1), 0)
  if (totalPeak > 5) general.push('high current: XT30/XT60, short thick leads, a fuse and a switch (or a MOSFET switch) rated for the peak; bulk capacitors (≥ 100 µF per servo) at the loads')
  return {
    devices: devices.map((d) => ({ ...d })),
    ...(input.runtime_h !== undefined ? { ranked_by: `lightest that runs ${input.runtime_h} h` } : { ranked_by: `grams per hour of runtime (capped at ${cap} h); give runtime_h to rank by mass at a runtime` }),
    options,
    ...(options.length ? {} : { hint: 'nothing fits: relax runtime_h, max_mass_g or size_limit, allow another chemistry, or split the load (separate packs for motors and logic)' }),
    rejected: [...rejected.values()],
    ...(general.length ? { notes: general } : {}),
    next: 'Place it: std_part kind battery (the option\'s std_part.size) on a tray, in a battery_holder or strapped down, held by something (check_assembly); handbook book "batteries" for charging, protection, wiring and mounting.',
    caveat: 'Ratings are datasheet/seller values (≈ where marked); currents are estimates. Measure the real load and test the pack hot and near empty before trusting the runtime.',
  }
}
