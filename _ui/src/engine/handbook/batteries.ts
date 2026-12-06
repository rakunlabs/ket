// Batteries handbook: choosing, sizing, protecting, charging, wiring and
// mounting batteries in robots, handhelds and IoT devices. Served by the
// handbook query (book "batteries"); numbers marked ≈ are approximate,
// [n] point to the references topic. The data tables are in batteries.ts.

export const BATTERIES: Record<string, { title: string; text: string }> = {
  rules: {
    title: 'The rules to apply first',
    text: `## Rules

1. **Every device against the full-charge voltage, not the nominal.** 2S
   Li-ion/LiPo is "7.4 V" but 8.4 V off the charger; LiHV 8.7 V. A 6 V servo,
   a 5 V module or a 3.6 V radio on the pack directly dies. Check volts_max
   of every consumer ≥ full × S, else a regulator.
2. **Size for the peak, then the runtime.** Peak current (stall, motor start,
   radio burst) sets the cell type and P; average current × hours sets the
   capacity. Runtime ≈ 0.8 × Ah / A_avg.
3. **Lithium cells are never bare in a product.** 1S: a protection board
   (PCM: DW01A + FS8205A) or a protected cell. 2S+: a BMS with balancing, or
   an RC pack with a balance lead charged on a balance charger, plus a
   low-voltage cutoff in firmware/ESC.
4. **Fuse at the pack, switch rated for the peak, reverse-polarity
   protection** wherever someone can plug the battery in the wrong way.
5. **The battery is held.** A tray, a holder, a strap or a lid: never loose,
   never pressed by a screw or sharp edge, away from motors, regulators and
   the sun, and reachable for charging or swapping.
6. **Charge it as its chemistry needs.** Li-ion/LiPo CC/CV 4.20 V/cell
   (LiHV 4.35, LiFePO4 3.65), between 0 and 45 °C; NiMH by -ΔV; primary cells
   never.
7. **Say what CAD cannot check**: real cell quality (fakes), the real load
   current, heat in the enclosure, and transport rules (UN38.3).

Commands: battery_plan picks options for a load; std_part kind battery /
battery_holder places them with their catalogue mass; check_assembly makes
sure the battery is held; get_problems and run_drc on the board side.`,
  },
  chemistries: {
    title: 'Chemistries: voltages, energy, temperatures, life',
    text: `## Chemistries (per cell)

| chemistry | nominal | full | cutoff | storage | Wh/kg (≈) | cycles (≈) |
|---|---|---|---|---|---|---|
| Li-ion NMC/NCA (18650, 21700) | 3.6-3.7 | 4.20 | 2.5-3.0 (plan 3.0-3.3) | 3.8 | 200-265 | 300-1000 |
| LiPo pouch / RC | 3.7 | 4.20 | 3.0-3.3 (plan 3.3-3.5 loaded) | 3.8 | 130-200 | 150-500 |
| LiHV | 3.8 | 4.35 | 3.3 | 3.85 | 140-210 | 150-300 |
| LiFePO4 (LFP) | 3.2-3.3 | 3.65 | 2.5 | 3.3 | 90-160 | 2000+ |
| NiMH | 1.2 | ≈ 1.45 (charging) | 1.0 | any (self-discharges) | 60-100 | 500-2100 |
| Alkaline (primary) | 1.5 | 1.6 fresh | 0.9-1.0 | - | 100-160 | 1 |
| Li coin CR2032 (primary) | 3.0 | 3.2 fresh | 2.0 | - | ≈ 200 | 1 |

Pack = cells × S in series (voltage) × P in parallel (capacity, current).
2S Li-ion: 7.2 nominal, 8.4 full, 6.0 cutoff. 3S: 10.8 / 12.6 / 9.0. 4S:
14.4 / 16.8 / 12.0. 4S LiFePO4: 12.8 / 14.6 / 10.0 (replaces lead-acid).
4 × NiMH: 4.8 V; 4 × alkaline: 6.0 V (6.4 fresh) — the classic servo
receiver packs.

**Temperatures** [1]: Li-ion/LiPo charge 0-45 °C (never below 0 °C: lithium
plating), discharge -20-60 °C. At 45 °C charge acceptance falls; high
temperature and full charge age cells fastest (a year at 40 °C and 100 %
keeps ≈ 65 %, at 40 % charge ≈ 85 %) [2]. Cold halves the usable capacity
and doubles the internal resistance (≈).

**Choosing**:
- Highest energy per gram: 21700 / 18650 Li-ion (energy cells like 50E,
  M50LT, 35E, NCR18650B) or LiPo pouches for thin spaces.
- High current from cells: 18650 P28A (35 A), HG2 (20 A), 30Q/VTC6 (15 A);
  21700 P42A/P45B (45 A), 40T (35 A).
- High current from a pack: RC LiPo (C label × Ah, ≈ 70 % of it real).
- Safest / longest life: LiFePO4 (A123 26650: 50 A continuous).
- Simple, user-replaceable, no charger: AA/AAA alkaline (low drain), NiMH
  Eneloop (rechargeable, 4 A class).
- Years on a coin: CR2032 at µA average with short ≤ 10-15 mA bursts.`,
  },
  sizing: {
    title: 'Sizing: runtime, C-rate, internal resistance and sag',
    text: `## Sizing

**Runtime** ≈ usable × capacity (Ah) / average current (A). Usable ≈ 0.8 for
lithium (reserve for ageing, cutoff and sag), 0.85 NiMH/LiFePO4; less when a
regulator drops out before the cell is empty (an LDO from 1S to 3.3 V stops
at ≈ 3.5 V cell, ≈ 85-90 % of the charge). Regulated loads draw more from the
pack as it falls: I_pack = P_out / (η × V_pack).

**C-rate**: 1 C = the capacity in one hour (2200 mAh → 2.2 A). Continuous C
is what the pack can give until empty without overheating; burst C (≈ 10 s)
is for spikes. Hobby labels are optimistic: plan peaks at ≈ 70 % of label ×
Ah. Cells are rated in amps (P28A: 35 A continuous): a pack's current =
cell rating × P.

**Internal resistance (IR)** sags the voltage: ΔV = I × R_pack, R_pack = S ×
R_cell / P + wiring. A 2S 2200 25C pack (≈ 9 mΩ/cell) at 20 A sags ≈ 0.4 V;
a 2S1P of 35E (≈ 40 mΩ) would sag 1.6 V and overheat — that is why energy
cells are for low current. Coin cells have 10-20 Ω: 15 mA sags 0.2-0.3 V,
so a BLE radio needs a ≥ 100 µF reservoir capacitor.

**Peak budget examples**:
- 18 × MG996R hexapod: avg ≈ 5-9 A walking, peaks ≈ 20-25 A → 2S LiPo
  ≥ 2200 mAh 25C (or 2S2P high-drain 21700/18650 with a 30 A+ BMS), 2-3
  UBECs at 6 V (MG996R max 6-7.2 V; 8.4 V full kills them), XT60, 14 AWG.
- ESP32 sensor, deep sleep + Wi-Fi bursts: avg 1-20 mA, peaks ≈ 350-500 mA →
  1S LiPo/Li-ion + LDO with low dropout (ME6211, AP2112) or 3 × AA/NiMH +
  LDO, or 2 × AA + a boost. CR2032 cannot feed Wi-Fi.
- Small rover with 2 × N20 motors: avg ≈ 0.3-0.6 A, stall ≈ 1.5 A each →
  2S 18650 (or 1S + boost for 5 V motors), 2-5 A BMS.
- Handheld with a display: 1S 1000-2000 mAh pouch, charger with power path.

battery_plan does this arithmetic for a list of devices and ranks cells and
packs by mass per hour of runtime, with the regulators each device needs.`,
  },
  safety: {
    title: 'Protection, BMS, balancing, fusing, storage, shipping',
    text: `## Protection and safety

- **Protection board / BMS**: cuts off at over-voltage (≈ 4.25-4.3 V/cell),
  under-voltage (≈ 2.5-3.0 V), over-current and short. 1S: DW01A (C61503)
  driving a dual MOSFET FS8205A (C16052). 2S+: a BMS for that S with a
  current rating ≥ the peak, and balancing (passive bleed at the top of
  charge). Size its MOSFETs for the continuous current: a "20 A" BMS often
  means less without a heatsink.
- **RC LiPo packs have no protection**: firmware or ESC low-voltage cutoff
  (≈ 3.4-3.5 V/cell under load, never below 3.0 V resting), a fuse, and a
  balance charger. Read the cell voltage with a divider to an ADC.
- **Cells in series must match**: same model, batch and charge; never mix
  old and new. Spot-weld nickel strip; soldering heats the cell.
- **Fuse** close to the positive terminal, above the peak, below the wire
  rating (a blade or SMD fuse; a polyfuse for small 1S devices).
- **Mechanical**: no puncture, crush or bending of pouches; no sharp edges or
  screw tips near the pack; no heat sources (motors, regulators, LEDs) next
  to it. Pouches swell ≈ 5-10 % over life: leave ≈ 0.5-1 mm room in
  thickness, do not clamp them hard.
- **Swollen, punctured, hot or smelling packs**: stop using them. Never charge
  unattended or on a flammable surface; a LiPo bag for RC packs.
- **Storage**: lithium at ≈ 3.8 V/cell (40-60 %), cool. Not full, not empty.
  Remove alkalines from devices stored long (leaks).
- **Shipping**: lithium cells/packs fall under UN38.3 testing and IATA rules
  (packed with or in equipment: UN3481; alone: UN3480; ≤ 100 Wh per pack for
  normal passenger/courier handling, ≈). Buy tested packs from known sellers;
  a self-built pack is not UN38.3 tested. This is guidance, not a
  certification: a human checks the current rules for the route.`,
  },
  charging: {
    title: 'Charging: CC/CV, chargers, power path, balance',
    text: `## Charging

**Li-ion / LiPo**: constant current (≤ 0.5-1 C; the datasheet's standard
charge) up to 4.20 V/cell, then constant voltage until the current falls to
≈ C/20. ±50 mV accuracy matters: 4.3 V is overcharge. LiHV 4.35 V; LiFePO4
3.6-3.65 V (needs its own charger); NiMH: constant current with -ΔV/dT
termination (smart charger), no CV; primary cells: never.

**1S on the board** (USB 5 V in), LCSC numbers checked:
- MCP73831T-2ACI/OT (C424093): linear, ≤ 500 mA, PROG resistor
  (R = 1000 / I_mA kΩ), tiny. For ≤ 1000 mAh cells.
- TP4056-42-ESOP8 (C16581): linear, ≤ 1 A (RPROG 1.2 kΩ ≈ 1 A), cheap; it
  burns (5 - 3.7) × I in heat, and has no power path: the load shares the
  charge current, which can confuse termination. Add DW01A + FS8205A for
  protection.
- BQ24072RGTR (C140288): 1.5 A with power path (the system runs from USB
  while the cell charges), thermistor input, safety timer. The choice for a
  handheld that is used while charging.
- Charge current ≤ 0.5 C of the smallest cell (500 mAh → ≤ 250 mA).
- Add an NTC on the cell (10 k, against the cell body) where the charger has
  a TS pin: no charging below 0 °C or above 45 °C.

**2S on the board**: BQ25887RGER (C2761614) boosts USB 5 V to charge 2S with
cell balancing through the mid-point tap. Otherwise bring out a balance lead
(JST-XH 3-pin for 2S) and charge on an external balance charger.

**RC packs (2S+)**: the main lead and the JST-XH balance lead (S + 1 pins)
go to a hobby balance charger; set the chemistry and cell count; 1 C.
Design the enclosure so both leads can reach outside, or so the pack comes
out (a door, a strap).

**Power path**: the load should not hang on the cell during charging
without one (the charger sees the load as a cell that never fills). Use a
charger with a power path, or a P-MOSFET + Schottky load sharing circuit.`,
  },
  wiring: {
    title: 'Connectors and wire gauge',
    text: `## Connectors and wires

| connector | current (≈) | use |
|---|---|---|
| JST-SH 1.0 | ≈ 1 A | tiny 1S cells |
| JST-PH 2.0 | ≈ 2 A | 1S pouches to boards (S2B-PH-K-S side entry C173752). Polarity differs between sellers: check before plugging in |
| JST-XH 2.54 | ≈ 3 A | balance leads (2S: 3 pins, 3S: 4, 4S: 5) |
| XT30 | 20 A rated (AMASS, 16 AWG) [5], ≈ 30 A burst | 2-4S, small robots (XT30PW-M PCB C53373776) |
| XT60 | ≈ 30 A, 60 A burst | 2-6S, hexapods, rovers (XT60PW-M PCB C98732) |
| XT90 | ≈ 40 A+, 90 A burst | big packs |
| Deans/T, EC3 | ≈ 40 A | older RC packs; prefer XT60 |

Wire (copper, short runs in a chassis, ≈): 26 AWG 1.5 A, 24 AWG 2.5 A, 22 AWG
4 A, 20 AWG 6 A, 18 AWG 9 A, 16 AWG 14 A, 14 AWG 20 A, 12 AWG 28 A. Keep the
drop from pack to load under ≈ 0.2-0.3 V at peak; silicone wire for
flexing. Keep battery leads short; twist + and -.

Switches: a slide switch is rated ≈ 0.3-0.5 A; above that switch a MOSFET
(or a soft-latch / load switch IC) with the slide switch on its gate, or use
an XT plug as the switch (unplug the pack).`,
  },
  mounting: {
    title: 'Mechanical mounting',
    text: `## Mounting the battery

- **Cylindrical cells**: a holder (std_part battery_holder: 18650x1, 18650x2,
  21700x1, AAx2, AAx4, CR2032) on a plate or the board, with a strap or lid
  over it (spring contacts let a cell jump out on a drop), or a welded pack
  in a printed sleeve. Holder slots are std_part connectors: mate the cell's
  axis concentric on slot_1.
- **RC packs**: a tray with side walls ≈ 1 mm larger than the pack, a hook
  and loop strap through slots (≥ 20 mm wide), a rubber or foam pad under it.
  The leads need ≈ 15-20 mm free at the lead end; do not route them over sharp
  edges. Packs are not mated by friction: check_assembly flags a pack that
  rests on a plate with nothing holding it.
- **Pouch cells**: in a pocket ≈ 0.5-1 mm larger in every direction (swelling),
  held with foam tape or a light clip, away from screw bosses and PCB
  component legs; never press the flat face with a hard point.
- **Placement**: low and central in a robot (centre of mass), away from motors,
  regulators, the sun and exhausts; on the opposite side of the board from
  a radio antenna where possible.
- **Service**: removable for charging and replacement (a door, a sled, a strap
  through the body), or a charge port and a balance lead reachable outside.
  User-replaceable AA/coin cells: a door with a screw if children may use it.
- **Venting**: a sealed enclosure with a lithium pack should have a path for
  gas to escape (a weak panel or vent), and no flammable fill around the pack.
- **Thermal**: high-current packs warm up; leave air around them.
- In Ket: std_part battery places the real size and mass (mass_properties
  counts the catalogue mass); add a tray/strap and run check_assembly,
  no_overlap against the shells and min_distance from hot parts.`,
  },
  pcb: {
    title: 'PCB notes: polarity, fuse, power path, charger layout, balance',
    text: `## Battery circuits on the PCB

- **Reverse polarity**: a P-MOSFET in the + line (gate to ground through a
  resistor, a Zener to clamp Vgs above ≈ 10 V packs) or an ideal-diode
  controller; a Schottky for small currents (costs ≈ 0.3 V). Polarised
  connectors with the polarity printed on the silkscreen.
- **Fuse** right after the connector; TVS diode across the input for motor
  loads and hot-plugging (inrush sparks on XT60 at 3S+: an anti-spark plug or
  a precharge).
- **Bulk capacitance** at the input: ≈ 100-470 µF low-ESR for motors/servos
  (≥ 100 µF per servo near the headers), 10-22 µF ceramic at regulators.
- **Battery voltage sense**: divider to an ADC (e.g. 100 k/33 k for 2S into
  3.3 V), high resistance so it drains µA, or switched by a MOSFET for
  coin/AA designs; a 100 nF across the lower resistor.
- **Charger IC layout**: the input and battery capacitors close to the pins,
  the exposed pad soldered to a copper pour with vias (TP4056 and BQ24072
  dissipate up to ≈ 1 W), PROG/ISET resistor close, NTC trace away from
  switching nodes. Status LEDs on the CHRG/STAT pins.
- **Balance connector** (2S+): JST-XH S + 1 pins; the balance traces carry
  only balancing current (thin is fine) but need the pack's voltage spacing;
  a fuse or resistor in each tap.
- **Current paths**: battery-to-load tracks sized with set_net_class current
  (run_drc checks IPC-2221 width), pours for high-current rails, star ground
  to the battery negative.
- **Coin cells**: holder on the board (BAT-HLD-001 SMD C7501066, or
  CR2032-BS-6-1 THT C70377), no charging path (UL: a series diode and a
  resistor when another source is present), a reservoir capacitor for radio
  bursts.`,
  },
  references: {
    title: 'References',
    text: `## References

1. Battery University BU-410, charging at high and low temperatures — https://www.batteryuniversity.com/article/bu-410-charging-at-high-and-low-temperatures/
2. Battery University BU-808, how to prolong lithium-based batteries — https://www.batteryuniversity.com/article/bu-808-how-to-prolong-lithium-based-batteries/
3. Cell datasheets: Molicel P45B https://www.molicel.com/inr-21700-p45b/ ; LG M50LT https://www.aboutenergy.io/voltt-battery-library/lg-m50lt ; LG HG2 https://lygte-info.dk/review/batteries2012/LG%2018650%20HG2%203000mAh%20(Brown)%20UK.html ; Panasonic NCR18650B https://www.batteryspace.com/prod-specs/ncr18650b.pdf ; A123 ANR26650m1B https://lithiumwerks.com/products/lithium-ion-26650-cells/ ; Energizer CR2032 http://data.energizer.com/pdfs/cr2032_eu.pdf
4. Pack data: HobbyKing Turnigy 1300 2S, 2200 2S/3S, 5000 3S product pages; CNHL Black Series 4S 1500; Adafruit LiPo 1570/1578/258/2011 product pages
5. AMASS connector catalogue (XT30U 20 A rated) — https://s-line.ru/2_File/Catalogs/AMASS-X-2023.pdf
6. TE / Linx battery holder catalogue (BAT-HLD-001 15.5 × 22.9 × 4.2) — https://www.te.com/content/dam/te-com/documents/consumer-devices/global/te-connectivity-battery-holder-catalogue.pdf
7. Robotics handbook §5 (power for servo robots): handbook book robotics topic sizing`,
  },
}
