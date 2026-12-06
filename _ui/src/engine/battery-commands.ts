// The battery_plan query: ranked battery options for a load or a list of
// devices (math and data in batteries.ts).

import { z } from 'zod'

import { type ChemKey, CHEMISTRIES, batteryPlan } from './batteries'
import { define } from './registry'

const chem = z.enum(Object.keys(CHEMISTRIES) as [ChemKey, ...ChemKey[]])

const device = z.object({
  name: z.string().describe('What it is, e.g. "servos", "esp32", "motor driver"; a name with "servo" gets UBEC/BEC advice'),
  volts_min: z.number().positive().optional().describe('Lowest supply it runs on, V'),
  volts_max: z.number().positive().optional().describe('Highest supply it survives, V (checked against the full-charge pack voltage)'),
  avg_a: z.number().min(0).describe('Average current, A (all of them together, or per unit with count)'),
  peak_a: z.number().min(0).describe('Peak current, A (stall, radio burst, motor start)'),
  count: z.number().int().positive().optional().describe('How many of this device (currents are multiplied)'),
})

define({
  name: 'battery_plan',
  group: 'query',
  kind: 'query',
  description:
    'Pick a battery for a design: give the load (avg_a, peak_a, volts_min/max) or devices (each with its own voltage window and currents: servos, logic, motors, radio) and get ranked options: cells (18650/21700 Li-ion, LiFePO4 26650, AA/AAA alkaline and NiMH, CR2032, 9 V) in S×P configurations and ready packs (1S LiPo pouch cells, 2S-4S RC LiPo), each with runtime (usable share of the capacity above the voltage the devices need, sag included), peak current margin (RC C labels × 0.7), sag, mass, size, how each device is fed (direct, LDO, buck/UBEC, boost) with regulator ratings, charging (charger ICs with LCSC numbers, balance charging), protection (BMS, fuse, low-voltage cutoff), connector and wire gauge, and warnings (a device max below the full-charge voltage, thin margins, cells in series without a BMS). runtime_h, max_mass_g, size_limit and chemistry filter. The std_part / holder of an option places it. Estimates from datasheet values: measure the real load.',
  args: z.object({
    load: z
      .object({
        avg_a: z.number().min(0).describe('Average current, A'),
        peak_a: z.number().min(0).describe('Peak current, A'),
        volts_min: z.number().positive().optional().describe('Lowest supply, V'),
        volts_max: z.number().positive().optional().describe('Highest supply, V'),
      })
      .optional()
      .describe('One load (use devices for several with different voltages)'),
    devices: z.array(device).min(1).optional().describe('Every consumer with its voltage window; each gets a direct feed or a regulator'),
    runtime_h: z.number().positive().optional().describe('Required runtime, hours; options are then the lightest that reach it'),
    max_mass_g: z.number().positive().optional().describe('Heaviest battery allowed, g'),
    size_limit: z.array(z.number().positive()).length(3).optional().describe('Space for the battery [x, y, z] mm, any orientation'),
    chemistry: z.array(chem).min(1).optional().describe('Only these chemistries'),
    rechargeable: z.boolean().optional().describe('true: only rechargeable; false: only primary cells'),
    limit: z.number().int().positive().max(30).optional().describe('Options to return (default 8)'),
  }),
  examples: [
    { devices: [{ name: 'MG996R servos', volts_min: 4.8, volts_max: 6.8, avg_a: 6, peak_a: 20 }, { name: 'Pi + logic', volts_min: 4.75, volts_max: 5.25, avg_a: 0.8, peak_a: 1.5 }] },
    { load: { avg_a: 0.02, peak_a: 0.25, volts_min: 3.0, volts_max: 3.6 }, runtime_h: 48 },
  ],
  run(_ctx, a) {
    if (!a.load && !a.devices) throw new Error('give load { avg_a, peak_a, volts_min, volts_max } or devices [{ name, volts_min, volts_max, avg_a, peak_a }]')
    return batteryPlan({ ...a, size_limit: a.size_limit as [number, number, number] | undefined })
  },
})
