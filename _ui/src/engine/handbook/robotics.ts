// Robotics handbook: research notes for designing hobby and maker robots
// (legged, wheeled, arms, grippers) with printed parts and off-the-shelf
// actuators. Served by the handbook query; numbers marked ≈ are approximate,
// [n] point to the references topic.

export const ROBOTICS: Record<string, { title: string; text: string }> = {
  rules: {
    title: 'The ten rules an expert applies first',
    text: `## 0. The ten rules an expert applies first

1. **Torque budget from the worst static pose, then ×2.** Compute joint torque
   for the worst stance (fewest feet down, legs most stretched), multiply by
   a dynamic factor of 1.5–2, and keep the result ≤ 30–50 % of the servo's
   *stall* torque. Stall is a short limit, not an operating point [5][16].
2. **Never hang a load on the servo spline alone.** A bearing or an idler
   pivot on the axis on the other side of the servo carries the bending
   load. The servo should carry only torque.
3. **Short levers win.** Torque scales with horizontal distance from joint
   to foot (or payload). Keep feet under the knees, keep the body low, put
   heavy parts (battery, motors) close to the body centre and the base.
4. **The power system is a structural part.** Most "the robot doesn't
   work" faults on servo robots are brownouts: undersized BEC, thin wires,
   no bulk capacitance, logic on the servo rail.
5. **Center of mass inside the support polygon with margin**, for every
   phase of a static gait. Check it, don't assume it.
6. **Parameters first, everything derived.** Link lengths, servo class,
   clearances, body size, battery: one source of truth, so a servo swap
   regenerates brackets.
7. **Print for the load path.** Layer lines along the length of a link, pivot
   holes along Z, 4–6 perimeters, heat-set inserts for anything assembled
   more than once.
8. **Hard stops and joint limits** in the mechanism, not just in software:
   a servo commanded past a printed stop stalls and burns.
9. **Check collisions over the whole motion** (leg–leg, leg–body, link–cable)
   at the extreme gait poses, not only at the rest pose.
10. **Buy genuine, test each servo.** Clones of MG996R/SG90 often deliver
    less torque, more backlash and shorter range than the datasheet [16].`,
  },
  morphologies: {
    title: 'Morphologies and when to use them',
    text: `## 1. Morphologies and when to use them

### 1.1 Wheeled
| Type | Use when | Notes |
|---|---|---|
| Differential drive (2 driven + caster, or 4WD skid) | Default for indoor/outdoor mobile bases | Simplest odometry and control. Caster dominates bumps; skid-steer 4WD wastes power turning and scrubs tyres. Wheel base ≈ track width for a turnable robot. |
| Mecanum (4 wheels) | Holonomic on flat hard floors (strafe) | Needs 4 independently driven motors + encoders. Rollers at 45°; seen from above, the rollers in contact with the floor form an "O"/the top rollers an "X" (verify by a strafe test). Poor on carpet/slopes; loses ~30 % efficiency vs normal wheels (≈). |
| Omni (3 at 120° "kiwi", or 4 at 90°) | Holonomic, smaller robots, soccer bots | Vibration from roller gaps; double-row omni wheels are smoother. |
| Ackermann (car) | Fast outdoor, need efficiency | Can't turn on the spot; servo steering. |
| Balancing (2 wheels inverted pendulum) | Compact, show-off, tall robots | Needs IMU + fast loop (≥ 200 Hz) + motors with encoders, low backlash. |

### 1.2 Tracked
Rough terrain, stairs, sand; skid-steer turning (high friction, high current
spikes when turning: size motors for ≥ 2× straight-line torque ≈). Needs a
tensioner (sprung or slotted idler), one driven sprocket per side, road
wheels/bogies so the track does not lift off between wheels. Printed tracks:
PETG/nylon links with 1.75 mm filament or steel pins as hinge pins, TPU pads.

### 1.3 Legged
| Type | DOF/leg | Total | Stability | Use when |
|---|---|---|---|---|
| Biped | 5–6 (hip yaw, hip roll, hip pitch, knee, ankle pitch, ankle roll) | 10–12 + arms | Dynamic (ZMP); hobby bipeds walk quasi-statically with big feet | Humanoid look; hardest; small (Robotis Mini/OP class) |
| Quadruped | 3 (hip ab/ad, hip pitch, knee) | 12 | Static crawl (3 feet down) or dynamic trot | Robot dogs: Pupper, SpotMicro, Petoi, Mini Cheetah |
| Quadruped 2-DOF | 2 (hip pitch, knee) — Petoi Bittle, Stanford Doggo | 8 | Dynamic | Cheaper; no sideways stepping |
| Hexapod | 3 (coxa yaw, femur pitch, tibia pitch) | 18 | Statically stable tripod (3 feet always down) | First legged robot; robust, forgiving; slow |
| Hexapod 2-DOF | 2 (yaw + lift) | 12 | Static | Toy/cheap; feet drag |
| Octopod (spider) | 2–3 | 16–24 | Very stable | Looks; costs more servos for little gain |
| Linkage walker (Jansen, Klann, TrotBot) | 0 (one crank drives many legs) | 1–2 motors | Static by leg count | Mechanical art, cheap locomotion, no IK |

Rules of thumb:
- Statically stable walking needs ≥ 3 feet on the ground at all times: hexapod
  (tripod gait) and quadruped (crawl gait, one leg up at a time) [21].
- Hexapods are the best "first walking robot": the tripod gait is
  stable at any speed, no balance control needed, IK is per leg.
- Quadrupeds with hobby servos (Pupper, SpotMicro) trot quasi-dynamically;
  the servo's own position loop is soft and slow, so keep the body low and
  steps short. Real dynamic quadrupeds use QDD BLDC actuators (Mini Cheetah,
  Solo, Doggo) [8][9][10].

### 1.4 Leg geometry (typical numbers)
- **Hexapod (coxa/femur/tibia):** coxa short (25–55 mm), femur:tibia ≈ 1:1.3
  to 1:2 (tibia longer). Example builds: 51/80/128 mm (MG996R-class) [26];
  SG90-class ≈ 25–30/40–55/60–80 mm (≈). Coxa only needs to clear the femur
  servo body; a long coxa adds torque on the coxa joint without benefit.
- **Hexapod body:** hexagonal/rectangular plate; coxa mounts on a circle or
  a 3×2 rectangle. Middle legs often stand a bit farther out (wider stance)
  so front/back/middle feet don't collide. Leg angular spacing ≈ 45–60°
  front/back legs to the side axis (≈).
- **Quadruped (ab/ad, upper, lower):** upper ≈ lower (ratio 0.9–1.1).
  Stanford Pupper: config \`LEG_L1 = 0.1235\`, \`LEG_L2 = 0.115\` (≈ upper
  123.5 mm, lower 115 mm; check which is which in its Kinematics.py), abduction offset 30 mm, body 276 × 100 mm, hip spacing
  200 × 80 mm, stand height 160 mm, mass ≈ 1–2 kg [7].
  SpotMicro: hip link 55 mm, upper 107.5 mm, lower 130 mm, shoulder spacing
  186 × 78 mm, stand height 155 mm [11]. MIT Mini Cheetah: ≈ 209 mm upper,
  ≈ 190–200 mm lower, 9 kg [8]. Solo-12: 160 mm segments, ≈ 2.2–2.5 kg [9].
- **Stand height** ≈ 0.6–0.8 × (upper + lower): knees bent ~60–100° so the
  leg can both extend (stride) and lift (step height) without hitting
  singular full stretch.
- Knee direction on quadrupeds: "elbows back, knees back" (all knees pointing
  rearward) or mammal-like (front knees back, hind knees forward). Pick one,
  write it in parameters, IK must use the same elbow branch.

### 1.5 Body size vs actuator class (rough)
| Servo class | Typical robot | Mass (total) | Body length |
|---|---|---|---|
| SG90 / MG90S (1.8–2.2 kg·cm) | mini hexapod, tiny quad, small arm | 0.3–0.7 kg | 100–150 mm |
| Petoi P1S (≈3 kg·cm @ 8.4 V) | Bittle-class 8–9 DOF dog | 0.29 kg [13] | 200 mm |
| MG996R / DS3218 (10–21 kg·cm) | SpotMicro, 18-servo hexapods, desk arms | 1.5–2.5 kg | 200–300 mm |
| CLS6336HV / 35 kg class | SpotMicro upgrade, Pupper (CLS6336HV) | 1.5–3 kg | 250–350 mm |
| STS3215 / LX-16A / XL430 (bus) | hexapods, SO-100 arms, small humanoids | 1–3 kg | 200–350 mm |
| QDD BLDC 2.5–17 N·m | dynamic quadrupeds | 2.5–12 kg | 300–500 mm |

Servos are typically 35–50 % of a servo robot's mass: 18 × MG996R = 990 g of
servos alone; 18 × SG90 = 162 g.

### 1.6 Arms
| Type | Strengths | Hobby notes |
|---|---|---|
| Articulated 4–6 DOF (yaw-pitch-pitch-[roll]-pitch-roll) | General reach, orientation | Shoulder torque dominates; use belts/cycloidal or parallelogram linkage to put motors at the base. Thor: 6 DOF yaw-roll-roll-yaw-roll-yaw, 625 mm, 750 g payload [17]. AR4: 629 mm reach, 1.9 kg payload, 0.25 mm repeatability, 12.25 kg arm [18]. |
| Palletizing/parallelogram (MeArm, uArm, Dobot style) | Shoulder and elbow motors at the base, tool stays level | Cheapest strong design for servo arms (3–4 DOF). |
| SCARA | Fast, stiff in Z, planar pick-and-place | Z axis on a lead screw; two arms in the horizontal plane, belts to the elbow. |
| Delta (3 parallel arms) | Very fast, light moving mass, small workspace | Needs accurate parallelograms with ball joints (magnetic or M3 rod ends). |
| Cartesian (gantry) | Precise, simple IK, large rectangular workspace | GT2 belts / lead screws, like a 3D printer. |

### 1.7 Grippers
Parallel jaw (rack and pinion or four-bar parallelogram), angular jaw
(simplest: horn-driven), fin-ray compliant fingers (TPU), underactuated
tendon fingers, vacuum (pump + suction cup, best for flat parts). See §7.`,
  },
  actuators: {
    title: 'Actuators',
    text: `## 2. Actuators

### 2.1 Classes compared
| | Hobby PWM servo | Serial bus servo | BLDC quasi-direct-drive (QDD) | Stepper (+ belt/gearbox) |
|---|---|---|---|---|
| Control | 50–333 Hz pulse 500–2500 µs, internal position loop | Half-duplex UART (TTL) or RS485 packets; set position/speed/torque limit | FOC driver (ODrive, moteus, CAN) torque/position | Step/dir driver, open or closed loop |
| Feedback to host | None | Position, speed, load, voltage, temperature | Encoder, current (≈torque) | None (unless closed-loop) |
| Gear ratio | ≈ 200–350:1, spur | 190–350:1 | 3–10:1 planetary/belt | 1–50:1 added |
| Backdrivable | No | No (weak) | Yes, transparent | No |
| Backlash | 0.5–2° (clones worse) | ≤ 0.5° (STS3215 datasheet) [3] | low (planetary ≈ 0.1–0.5°) | belt ≈ 0, printed gears 0.5–1° |
| Cost/joint | 2–20 € | 15–60 € | 80–400 € (motor+driver) | 15–60 € |
| Use for | Small legged/arm robots, grippers | Better legged/arm robots, anything needing feedback | Dynamic legged robots, jumping, torque control | Arms, gantries, SCARA, slow precise joints |

### 2.2 Servo spec table (verified datasheet values unless ≈)
| Servo | Voltage | Stall torque | Speed (s/60°) | Stall current | Mass | Body (mm) | Spline | Notes |
|---|---|---|---|---|---|---|---|---|
| **SG90** (TowerPro) | 4.8–6 V | 1.8 kg·cm (0.18 N·m) @4.8 V; ≈2.2 @6 V | 0.10 @4.8 V | ≈ 0.36–0.8 A (measurements vary) [14] | 9 g | 22.2 × 11.8 × 31 | 21T on most units (some batches 20T), Ø≈4.7–4.9 [15] | Nylon gears; strips under shock. M2 self-tapping horn screw, tabs ≈27.5–28 mm apart |
| **MG90S** | 4.8–6 V | 1.8 @4.8 V, 2.2 @6 V | 0.10 / 0.08 | 0.75 A @4.8 V, 0.86 A @6 V (tinytronics sheet) | 13.4 g | 22.8 × 12.2 × 28.5 | 20T reported (Adafruit), batches differ: measure | Metal gears; same footprint as SG90 |
| **MG996R** | 4.8–7.2 V | 9.4 @4.8 V, 11 @6 V (0.92 / 1.08 N·m) | 0.17 / 0.14 | ≈ 2.5 A @6 V (≈1.4–2.5 by source) | 55 g | 40.7 × 19.7 × 42.9 | 25T | Tabs 53.6 overall, holes ≈ 49.5 × 10 mm [4][27]. Many clones are weaker [16] |
| **DS3218** (DSServo/Miuzei) | 4.8–6.8 V | 18 @5 V, 21.5 @6.8 V | 0.16 / 0.14 | 1.8 A @5 V, 2.2 A @6.8 V | ≈60 g | 40 × 20 × 40.5 (≈) | 25T | 270° version common; IP66 [24] |
| **CLS6336HV** (JX) | 6–7.4(8.4) V | 27.8 @6 V, 35.6 @7.4 V | 0.14 / 0.11 | ≈ 3–4 A (≈, not published) | 63 g | 40.5 × 20.2 × 40 | 25T | Used by Stanford Pupper; 1520 µs centre, up to 330 Hz [7][28] |
| **Petoi P1S** | 6–8.4 V | ≈3 kg·cm | 0.07 | 1.5 A | 14 g | micro | custom | Bittle/Nybble [13] |
| **STS3215 7.4 V (C001)** | 6–7.4 V | 19.5 kg·cm @7.4 V (16.5 @6 V); rated 6.5 @6 V | 0.192 @7.4 V | 2.0 A @6 V, 2.5 A @7.4 V | 55 g | 45.2 × 24.7 × 35 | 25T, M3×6 horn screw | 12-bit magnetic encoder (4096/rev), 360°, backlash ≤ 0.5°, TTL bus 1 Mbps default, ID 0–253 [2][3][29] |
| **STS3215 12 V (C018)** | 12 V | 30 kg·cm; rated 10 kg·cm | 0.222 @12 V | 2.7 A | 55 g | 45.2 × 24.7 × 35 | 25T | Same body, 345:1 [2] |
| **Hiwonder LX-16A** | 6–8.4 V | 17 @6 V, ≈19.5–20 @7.4 V | 0.19 @7.4 V | ≈1.1–1.9 A (≈) | 54 g | 45.2 × 24.7 × 36.3 | 25T (≈) | 240°, pot feedback, 115200 baud bus [30] |
| **Dynamixel XL430-W250-T** | 6.5–12 V (11.1 rec.) | 1.0 N·m @9 V/1.0 A; 1.4 @11.1 V/1.3 A; 1.5 @12 V/1.4 A | 47 / 57 / 61 rpm no-load | 1.0–1.4 A | 57.2 g | 28.5 × 46.5 × 34 | Robotis horn (screw pattern) | 258.5:1, 4096 pulse/rev, 9600 bps–4.5 Mbps, TTL multidrop, Protocol 2.0, plastic gears [1] |
| **Dynamixel XL330-M288-T** | 3.7–6 V (5 rec.) | 0.42 @3.7 V, 0.52 @5 V, 0.60 @6 V N·m | 103 rpm @5 V | 1.47 A @5 V | 18 g | 20 × 34 × 26 | Robotis horn | Grippers, hands, small arms [31] |

Read any servo spec like this:
- **Stall torque** is at locked rotor, short duration. Continuous design value
  ≈ 1/4 – 1/3 of stall for cheap PWM servos; bus servos publish a *rated* torque
  (STS3215: 6.5 of 19.5 kg·cm = 1/3) — use that [3][16].
- Torque at the voltage you actually supply under load (battery sag!). A
  6 V-rated servo on a sagging 5 V BEC loses ~20 %.
- **Stall current** sizes the supply. Use it for peak budget, not average.
- **Speed** (s/60°) is no-load. Under load speed drops roughly linearly to 0
  at stall (DC-motor line). A gait needing 60° in 0.2 s at 50 % load needs
  a servo rated ≈ 0.1 s/60°.

### 2.3 Spline and horn conventions
- **25T** is the de-facto "standard size" spline (MG995/MG996R, DS3218,
  CLS6336HV, STS3215, most 20–35 kg servos); Futaba-style 25T ≈ Ø5.9 mm
  (≈). Hitec standard servos are 24T, Savox/others 23T or 25T: never assume,
  ask for the spline count when adding a servo part.
- **Micro servos (SG90/MG90S):** 20T or 21T, Ø≈4.7–4.9 mm, inconsistent
  between batches; horns are not always interchangeable [15].
- Printing a spline directly into a part does not hold torque on hobby
  servos (plastic teeth shear). Instead: bolt the part to the supplied
  metal/plastic horn (disc or cross horn) with 2–4 M2/M2.5/M3 screws on the
  horn's hole circle, or use an aluminium 25T horn/coupler and bolt to it.
- Horn screw on the axis: M3 (25T servos, STS3215 M3×6), M2/M2.5 self-tapper
  (micro). Use threadlocker on metal horns.
- **Dynamixel/Feetech bus servos** come with a driven horn and an idler horn
  on the opposite side (dual-axis). Brackets bolt to both: free bending
  support built in.

### 2.4 PWM servo control
- Frame 20 ms (50 Hz). Pulse 1500 µs = centre; 1000–2000 µs nominal ±45–60°;
  most servos accept 500–2500 µs for 180° (270° versions map the same range
  to 270°). Calibrate per servo: end points vary ±5–10° between units.
- Digital servos accept faster frames (CLS6336HV up to 330 Hz, Pupper runs
  250 Hz); analog servos may overheat above 50–60 Hz.
- Deadband 1–10 µs; resolution worth ≈ 0.1–0.5°.
- No feedback: you can't detect stalls. Add current sensing per leg/rail if
  you want collision/stall detection.
- Holding torque is active: a loaded servo draws current all the time,
  standing still too (a hexapod standing draws 1–4 A on MG996R ≈).

### 2.5 Bus servo control
- Half-duplex single-wire UART (TTL 5 V or 3.3 V tolerant on newer units) or
  RS485 (differential, longer runs, noisier robots). Packets carry ID,
  instruction, parameters, checksum.
- **Feetech STS/SCS:** default 1 Mbps, 8N1, ID 1 from factory; range
  38400 bps–1 Mbps; SMS (RS485) default 115200 [29]. FE-URT-1 adapter.
- **Dynamixel X:** Protocol 2.0; default 57600 bps, ID 1 (≈ check model);
  U2D2 adapter; TTL connector JST EH 3-pin (GND, VDD, DATA) (≈).
- **Hiwonder LX:** 115200 bps, own protocol, position 0–1000 over 240° [30].
- Every servo needs a unique ID set *before* daisy-chaining (connect one at a
  time). Write IDs on the servo with a label.
- MCU half-duplex: ESP32/RP2040 UART TX + RX through a tri-state buffer
  (74HC126/74LVC2G241) or a single-wire mode; or a ready "bus servo driver
  board". Sync-write commands update all servos in one packet (needed for
  smooth gaits at 50–100 Hz with 12–18 servos).
- Use the feedback: torque limit (protects gears), temperature, voltage
  (detect sag), load (detect foot contact!).

### 2.6 BLDC quasi-direct-drive
- QDD = high-torque-density outrunner (pancake, 80–110 mm) + low ratio
  (3–10:1) single-stage planetary or belt. Backdrivable, current ≈ torque,
  survives impacts. MIT Mini Cheetah actuator: 6:1 planetary, 17 N·m peak,
  6.9 N·m continuous, 40 rad/s @24 V, 480 g, Ø96 × 40 mm [8].
- ODRI Solo: T-Motor Antigravity 4004 300 kV + 9:1 two-stage AT3 timing belt,
  ≈ 2.5 N·m @12 A, 150 g module, 160 mm segments [9].
- Stanford Doggo: T-Motor MN5212 + 3:1 GT2 belt (6 mm, 3D printed pulleys),
  coaxial five-bar legs, 8 DOF, 4.8 kg, ODrive [10].
- DIY: 8308/8108 class motors (≈ 90 kV) + printed 6–10:1 planetary or
  cycloidal; drivers ODrive S1, moteus, MIT-style CAN drivers. Needs an
  absolute encoder (AS5047P, AS5600 for slow) and a current-limited supply.
- Torque density benchmark: Mini Cheetah ≈ 35 N·m/kg peak; MG996R
  ≈ 1.08 N·m / 0.055 kg ≈ 20 N·m/kg *stall* (but ≈ 5 N·m/kg usable).

### 2.7 Steppers (arms, SCARA, gantries)
- NEMA 17: ≈ 0.4–0.6 N·m holding (40–48 mm long), 1.5–2 A/phase. NEMA 23:
  ≈ 1–3 N·m. Available torque falls with speed; at 50 % of holding torque
  for margin; missed steps = lost position (closed-loop drivers or homing
  switches fix it). Moveo uses NEMA 17/23 + a 5:1 planetary + belts [19].
- Reductions: GT2 belts 3–5:1 per stage, planetary 5–10:1, cycloidal or
  strain-wave 10–50:1 for wrists/shoulders (AR4 uses steppers with
  gearboxes, 0.25 mm repeatability [18]).
- Drivers: TMC2209 (quiet, ≤ 2 A), DM332T/DM542 for NEMA 23.`,
  },
  mechanical: {
    title: 'Mechanical design rules',
    text: `## 3. Mechanical design rules

### 3.1 Servo mounting, horns and load bearing
- **Dual support on every loaded joint.** The output spline on one side,
  a coaxial pivot on the other: a bolt/shoulder bolt through a bearing
  (623 = 3×10×4, 624, 625, or 6800 = 10×19×5) in the U-bracket arm,
  sitting in a printed cup or boss on the servo's back on the same axis.
  Without it the cantilever bends the servo case and wears the output
  bushing; joints wobble within weeks.
- **U-bracket (C-bracket)**: the moving link wraps around the servo, one arm
  bolted to the horn, the other on the rear pivot. Inner width = servo body
  width + 2 × 0.3–0.5 mm (+ horn thickness on that side). Check: the horn
  side arm must clear the servo case by ≥ 1 mm over the whole range.
- Bolt servo tabs with machine screws and nuts or inserts (MG996R: M3, holes
  ≈ 49.5 × 10 mm; SG90: M2, ≈ 27.5–28 mm) rather than the supplied
  self-tappers in plastic. Rubber grommets (RC practice) add compliance:
  leave them out on robots.
- Clamp the servo body on 2–3 faces; the tabs alone crack under torque
  reaction on printed parts.
- Leave the cable exit side open; servo leads exit at the bottom of the case
  side near the tabs.
- **Avoid axial (thrust) load on servo shafts**: a foot impact along the
  shaft axis goes to the case through a thrust face or the bracket, not the
  spline.
- Mount the servo so the load torque pushes the case against the bracket,
  not out of it.

### 3.2 Joints, stops and compliance
- Mechanical hard stops (printed shoulders) 3–5° beyond the software limits.
  Software limits per joint from the mechanism, stored as parameters.
- Pin joints for passive links (linkages, knees on four-bar legs): shoulder
  bolts (ISO 7379; M3–M5 shoulder Ø4–6 mm) or plain bolts through a
  bearing pair; brass/PTFE bushings or printed bushings with 0.2–0.3 mm
  clearance for slow joints. Never let a thread act as a bearing surface.
- Bearing spacing: two bearings ≥ 1× shaft-diameter apart, preferably
  ≥ 2×, to resist tilt. A single thin bearing does not hold a moment.
- Series compliance (TPU foot, spring in the link) absorbs impacts that
  would strip non-backdrivable servo gears. Petoi Bittle has spring-loaded
  thighs [13].
- Cable routing: through the joint axis (hollow pivot) or with a service
  loop of ≥ (range° / 360) × 2π × r plus 20 mm. Servo cables should not
  cross a pinch point between links in any pose; check in the motion sweep.
  Silicone wire for leads that flex.

### 3.3 Feet
- Round (spherical) feet: contact point independent of tibia angle, makes IK
  exact. Ø10–25 mm by robot size; Pupper models FOOT_RADIUS 10 mm [7].
- TPU 85–95A or silicone/rubber caps for grip (μ ≈ 0.8–1.2 on wood vs
  ≈ 0.3 for PLA ≈). Slipping feet ruin trots.
- Optional foot contact switch / FSR in the foot for terrain adaptation.

### 3.4 Body
- **Two-plate sandwich**: top and bottom plates (printed 3–4 mm, or
  1.5–3 mm carbon/G10) with the coxa/hip servos clamped between them and
  standoffs. Very stiff for the mass, servos become structure. Pupper uses
  1.5 mm CF plates, 2–3 mm CF legs [7].
- Battery low and central; electronics on top with access; a power switch
  and a fuse reachable without disassembly.
- Spread hip/coxa mounts wide enough that adjacent legs can't touch at the
  extremes of their yaw range (hexapod: ± 25–35° coxa swing ≈).

### 3.5 Fasteners and inserts
- Servos and small robots: M2 (micro servo), M2.5 (electronics: Raspberry Pi
  mounting holes are M2.5), M3 (structure, standard servos), M4/M5 (arm
  bases, QDD).
- Heat-set inserts (CNC Kitchen / ruthex): M2 hole Ø3.2, M2.5 Ø4.0,
  M3 Ø4.0 (insert Ø4.6 × 5.7) with depth ≥ insert + 1 mm and ≥ 1.6 mm wall
  around it [25]. Printed holes print undersize: calibrate with a coupon.
- Nut traps for M3: hex 5.5 mm across flats + 0.2–0.3 mm.
- Clearance holes for printing: M2 2.3–2.4, M2.5 2.8–2.9, M3 3.3–3.4
  (≈, printer dependent).
- ≥ 2 mm material (≥ 3 perimeters) around any screw hole; ≥ 1.5 × hole Ø
  edge distance in the load direction. Screw holes at bracket corners are
  the #1 crack site.

### 3.6 Bearings (common, d × D × B mm)
623 3×10×4 · 624 4×13×5 · 625 5×16×5 · 626 6×19×6 · 608 8×22×7 ·
6800 10×19×5 · 6801 12×21×5 · 6802 15×24×5 · 6803 17×26×5 · 6804 20×32×7 ·
6805 25×37×7 · 6806 30×42×7 · 6807 35×47×7 · 61808 40×52×7.
MR-series (MR63 3×6×2.5, MR85 5×8×2.5, MR105 5×10×4) for tiny joints.
Lazy-susan / slewing ring for arm bases (takes the tipping moment).
Printed press-fit pocket: nominal +0.05–0.15 mm, tuned with a test print;
add a lip or a clamping cap so the bearing can't walk out.

### 3.7 Printing robot parts
- **Orientation**: Z (across layers) strength is ≈ 50–90 % of XY for unfilled
  filaments, ≈ 25–55 % for fibre-filled; worse in impact [20]. Lay links flat
  so bending stress runs along the extrusion; put pivot hole axes on Z (round
  holes, bearing pockets true). U-brackets print on their side or as two
  halves so the arms are not layer-cleaved at their root.
- **Walls over infill**: 4–6 perimeters (1.6–2.4 mm with 0.4 nozzle),
  4–6 top/bottom layers, 25–50 % gyroid/cubic infill. Stress lives in the
  skin. For small high-load parts (horn adapters, gears) 100 % infill.
- Fillets (≥ 1–2 mm) at inside corners of brackets; ribs rather than thick
  blocks.
- **Materials**:
  | Material | E (GPa ≈) | Notes for robots |
  |---|---|---|
  | PLA/PLA+ | 3–3.5 | Stiff, accurate, easy; brittle in impact; creeps under constant load; softens ≈ 55–60 °C — servos run warm, motors run hot. OK for prototypes and small robots. |
  | PETG | ≈ 2 | Tougher, less stiff, ≈ 75 °C; good default for legs/brackets. |
  | ASA/ABS | ≈ 2 | Heat resistant (≈ 95 °C), needs enclosure. |
  | PA (nylon) / PA-CF / PA-GF | 2–8 (dry, CF high) | Best toughness/stiffness, fatigue, gears; must be dried; CF wears brass nozzles. |
  | PC / PC-CF | 2–5 | Strong, hot, hard to print. |
  | TPU 85–95A | — | Feet, bumpers, fin-ray fingers, flexsplines, dampers. |
- Gears in PETG, nylon or POM-like filaments; PLA gears wear and melt at
  speed.

### 3.8 Printed transmissions
- **Spur/helical gears**: module ≥ 1 for load (0.8 min for printing),
  20° pressure angle, ≥ 15–17 teeth to avoid undercut (fewer with profile
  shift), face width 8–15 mm (≈ 8–12 × module), herringbone for printed
  gears (self-aligning, quieter). Backlash 0.1–0.2 mm.
- **Planetary**: ring = sun + 2 × planet teeth; ratio (carrier out, ring
  fixed) = 1 + ring/sun; equal planet spacing needs (ring + sun)/n_planets
  integer. Single stage 3–10:1 (QDD 6:1 typical, e.g. sun 8 / planets 16 /
  ring 40 [32]).
- **Cycloidal**: N ring pins, disc with N − 1 lobes, ratio (N − 1):1 [22].
  Start with eccentricity e ≈ R/(2N) (R = pin-circle radius), keep e below the
  roller radius and check the profile has no cusps/undercut; two discs 180°
  out of phase balance the drive; output pin holes Ø = output pin Ø + 2e.
  Printed cycloidals 10–30:1 with low backlash (play comes from the output
  pins and eccentric bearing, not the lobes). High contact stress: use
  rollers (bearings or steel pins in sleeves) rather than plastic pins.
- **Strain-wave (harmonic)**: flexspline has 2 fewer teeth than the circular
  spline; ratio = N_flex / (N_circ − N_flex) (e.g. 70/72 → 35:1, 100/102 →
  50:1). Printed flexsplines work in TPU 95A or thin PETG (≈ 1.2 mm wall);
  wave generator = elliptical cam with bearings [33]. Lower torque than a
  cycloidal of the same size when printed; zero backlash.
- **Belts**: GT2 2 mm pitch (6 mm wide hobby, 9–10 mm for load), HTD 3M/5M
  for real torque (round teeth, deeper). Minimum pulley 12 teeth for 2GT/3M,
  14 for 5M; keep ≥ 6 teeth in mesh on the small pulley; 3–5:1 per stage,
  two stages for 9–25:1 [34]. Tensioner or slotted motor mount. Belts give
  near-zero backlash and let you move motors to the body/base (Doggo,
  Solo, Thor, SCARA elbows).
- **Leadscrews / ball screws**: linear actuators for legs (high force, slow),
  Z axes; T8 lead 2–8 mm; non-backdrivable at low lead.
- **Worm**: self-locking, holds arm joints unpowered; efficiency 30–60 %.

### 3.9 Linkage legs (single crank, no IK)
See §4.6 for Jansen and Klann. Practical: links in separate layers, pins as
M3/M4 shoulder bolts or 3–5 mm steel rod, links ≥ 3 mm thick printed flat,
leg sets phased 120° (3 legs per crank) or 180° (pairs), crank driven by one
geared DC motor per side for skid steering.`,
  },
  kinematics: {
    title: 'Kinematics and gaits',
    text: `## 4. Kinematics and gaits

### 4.1 Frames
Body frame: x forward, y left, z up. Each leg has a mount pose (position on
the body + yaw angle). Foot targets are planned in the body/world frame, then
transformed into each leg's frame for IK. Store mount poses as parameters
derived from body size.

### 4.2 3-DOF leg IK (hexapod coxa–femur–tibia; closed form)
Leg frame: origin on the coxa (yaw) axis at the femur joint height, x along
the leg's neutral direction, z up. Lengths L1 coxa (yaw axis → femur axis),
L2 femur, L3 tibia (knee → foot centre). Foot target (x, y, z):
\`\`\`
θ1 = atan2(y, x)                         # coxa yaw
r  = sqrt(x² + y²) − L1                  # horizontal distance femur axis → foot
d  = sqrt(r² + z²)                       # femur axis → foot
reachable if |L2 − L3| ≤ d ≤ L2 + L3 (use 0.95·(L2+L3) as a working limit)
γ  = acos((L2² + L3² − d²) / (2·L2·L3))  # interior knee angle
θ3 = γ − π                               # tibia relative to femur line (knee down)
θ2 = atan2(z, r) + acos((L2² + d² − L3²) / (2·L2·d))   # femur pitch, knee up
\`\`\`
Signs and zero offsets depend on how the servo horn is mounted: keep a
per-joint (offset, direction) table, and always verify with forward
kinematics (FK(IK(p)) == p) as a test. Clamp \`acos\` arguments to [−1, 1].

### 4.3 Quadruped leg IK (ab/ad + hip + knee)
Frame at the hip ab/ad axis (along body x), lateral offset h from that axis
to the leg plane (Pupper ABDUCTION_OFFSET 30 mm [7], SpotMicro hip link
55 mm [11]). Foot (x, y, z):
\`\`\`
D   = sqrt(y² + z²);  require D > h
l'  = sqrt(D² − h²)                       # foot depth inside the leg plane
θab = atan2(z, y) + atan2(l', h)·s        # s = ±1 by side; check by FK
# planar 2-link in the leg plane with target (x, −l'):
d   = sqrt(x² + l'²)
θknee = π − acos((L1² + L2² − d²)/(2·L1·L2))   (sign by knee direction)
θhip  = atan2(−x, l') ± acos((L1² + d² − L2²)/(2·L1·d))
\`\`\`
Same caveats: one elbow branch per leg, chosen by a parameter, FK test.
Pupper drives the knee through a parallelogram (servo horn, rod, upper link),
so the knee servo sits at the hip and the joint angle maps 1:1 to the
coupling — keep the parallelogram a true parallelogram [6].

### 4.4 Workspace
- Annulus of radius |L2 − L3| … L2 + L3 around the femur/hip axis in the leg
  plane, swept by the coxa/ab-ad range. Usable workspace: stay ≥ 5–10 %
  away from full stretch (singular, torque-hungry) and full fold.
- Plan the neutral foot position in the middle of the reachable footprint
  at stand height, so the stride ± half-step fits both ways.
- Typical: stride (stance travel) 30–50 % of (L2 + L3); step height
  15–35 % of leg length; Pupper z_clearance 70 mm with ≈ 240 mm legs [7];
  SpotMicro 50 mm with ≈ 240 mm legs [11].

### 4.5 Gaits
Duty factor β = stance time / cycle time.

**Hexapod**
| Gait | Legs swinging at once | β | Feet down | Speed | Notes |
|---|---|---|---|---|---|
| Tripod | 3 (L1, R2, L3 vs R1, L2, R3) | 0.5 | 3 | fastest | Always a triangle; standard gait |
| Ripple | 2 (one per side, offset) | ≈ 2/3 | 4 | medium | Smoother, better on rough ground |
| Wave (metachronal) | 1 | 5/6 | 5 | slowest | Most stable; carry loads, slopes |
| Tetrapod | 2 | 2/3 | 4 | medium | |

Stability margin: wave/ripple > tripod [21]. **Tripod load sharing is uneven**:
with L1, L3, R2 down and a centred CoM, R2 carries ≈ ½ of the weight and
L1, L3 ≈ ¼ each (moment balance about the body x axis). Size the femur
servo for m·g/2, not m·g/3.

**Quadruped**
| Gait | Pattern | β | Stability |
|---|---|---|---|
| Crawl / static walk | one leg at a time, LH→LF→RH→RF | ≥ 0.75 | Static: shift body over the support triangle before lifting (SpotMicro 8-phase gait shifts the body ≈ 35 mm fwd, 15 mm sideways [11]) |
| Trot | diagonal pairs | 0.5–0.65 | Dynamic (2-point support line); quasi-static with 4-foot overlap (Pupper: overlap 0.10 s, swing 0.15 s [7]) |
| Pace | lateral pairs | ≈ 0.5 | Dynamic, rolls |
| Bound / gallop | front pair / rear pair | < 0.5 | Dynamic, needs QDD |
| Pronk | all four | < 0.5 | Jumping |

Optimal-stability wave gaits for quadrupeds need β ≥ 3/4 [21].

**Swing trajectory**: lift with a smooth profile (cycloid, Bezier or
polynomial), zero vertical velocity at touchdown, touchdown slightly before
the nominal stance start. Body velocity v = stride / (β·T).

**Foot placement / balance (Raibert heuristic)**: touchdown point relative to
the hip x_f = v·T_stance/2 + k·(v − v_des), with k ≈ sqrt(h/g) (h = hip
height) [23]. Used by Pupper/Cheetah-style trotting controllers.

### 4.6 Stability checks
- **Support polygon**: convex hull of the stance feet. **Static stability
  margin (SSM)**: shortest distance from the CoM ground projection to the
  polygon edges. Must be > 0 for static gaits; design for ≥ 15–25 mm on a
  1–2 kg robot, or ≥ 10–20 % of the polygon's inscribed radius (≈).
- **Longitudinal stability margin**: distance along the direction of travel
  from CoM projection to front/rear polygon boundary [21].
- On slopes and with acceleration: project the CoM along (g − a), not straight
  down. Higher CoM → smaller effective margin.
- **NESM** (energy margin) for rough terrain: energy needed to tip about an
  edge; prefer low bodies.

### 4.7 Linkage walkers
**Jansen (Strandbeest) — "holy numbers"** (units arbitrary, scale all) [12]:
a = 38, b = 41.5, c = 39.3, d = 40.1, e = 55.8, f = 39.4, g = 36.7, h = 65.7,
i = 49, j = 50, k = 61.9, l = 7.8, m = 15 (crank).
Ground: crank axle O at origin, fixed pivot Y at (−a, −l) = (−38, −7.8).
Links: crank O–Z m; Z–X j; Y–X b; Z–W k; Y–W c; Y–V d; X–V e (Y-X-V rigid
triangle b, d, e); V–U f; W–U g; U–T h; W–T i (W-U-T rigid triangle g, i, h; T =
foot). Each joint = intersection of two circles. Result: foot on the ground
≈ 31/72 of the crank turn (≈ 155°), step ≈ 56 (3.7 × m), lift ≈ 22, foot slip
≈ 2.9 over the step [12]. Three legs per crank 120° apart keep one foot down
per crank set; walkers use ≥ 2 sets per side (6–12 legs) for static
stability. Note: one source has g = 39.7 (typo); 36.7 is Jansen's.

**Klann (US 6,260,862)** — 6 bars: frame, crank, two rockers, connecting
member (C, E, K), bent leg (H, K, F). From patent Table 1 [35] (reference
units, crank OC = 0.268; scale every number by r/0.268):
A (upper rocker pivot) (1.366, 1.366), B (lower rocker pivot) (1.009, 0.574),
O (crank axle) (1.599, 0.750), C (crank pin) (1.331, 0.750), E (elbow)
(0.741, 0.750), K (knee) (0.232, 0.866), H (hip) (0.866, 1.500), F (foot)
(0, 0). Derived link lengths in crank units (crank = 1): CE 2.20, EK 1.95,
CK 4.12, BE 1.20, AH 1.93, HK 3.35, KF 3.35, HF 6.46; frame OA 2.46, OB 2.30,
AB 3.24. A 20 mm crank gives a foot path ≈ 75 mm long and ≈ 39 mm high
[35]. Klann takes ≈ half the crank turn in stance; foot speed varies a lot
(stops at path corners) [36]; legs paired 180° apart, 2 pairs per side
("mechanical spider"). Mr. What's optimised Klann (mm): AC = 17.5,
B = (−38.8, −12.5), D = (−14.6, 41.9), BH 23.7, CF 73.4, CH 38.8, DE 34.1,
EF 57.7, EG 111.7, FG 59, FH 35.2 [37].

**Four-bar rules**: Grashof: s + l ≤ p + q (s shortest, l longest) → at least
one link fully rotates; crank-rocker when the shortest link is the crank,
adjacent to the ground. Transmission angle (coupler–rocker) within
40°–140° over the cycle, ideally 45°–135°; below 40° force transfer drops
(sin 40° = 0.64) and the linkage binds near toggle [38]. Check the min/max
transmission angle over a full crank turn, not at one pose.`,
  },
  sizing: {
    title: 'Sizing calculations',
    text: `## 5. Sizing calculations

### 5.1 Leg joint torque (static)
Joint torque = foot force × horizontal distance from the joint axis to the
foot (for pitch joints with a vertical foot force). For the femur/hip:
lever = horizontal distance femur axis → foot; for the tibia/knee: knee →
foot. The coxa (yaw) carries nearly no gravity torque on flat ground but
takes turning and slip loads.

Foot force per leg F:
- Hexapod tripod: worst leg F = m·g/2 (see §4.5), average m·g/3.
- Hexapod wave: F ≈ m·g/5.
- Quadruped trot: F = m·g/2 per diagonal leg. Crawl (3 down): F up to ≈ m·g/2
  for the leg nearest the CoM.
- Quadruped standing: m·g/4; standing up from a crouch: same force at
  the largest lever (worst case for the knee!).
- Biped single support: m·g.

Required servo: τ_stall ≥ F × lever × dynamic factor (1.5–2) / utilisation
(0.3–0.5). I.e. **τ_stall ≥ 3–6 × static torque**.

### 5.2 Worked examples
**SG90 mini hexapod**, m = 0.5 kg, femur 45 mm, tibia 70 mm, feet 50 mm
out from the femur axis:
- F_worst = 0.5 × 9.81 / 2 = 2.45 N → τ = 2.45 × 0.050 = 0.123 N·m = 1.25 kg·cm
  = 69 % of SG90 stall 1.8 kg·cm → **too high**. Fixes: 35 mm lever
  (0.87 kg·cm, 48 %), lighter (0.35 kg), MG90S at 6 V (2.2 kg·cm), or wave
  gait (m·g/5 → 0.5 kg·cm). Realistic SG90 hexapods: 0.3–0.6 kg, feet close
  to the body, short steps; plastic gears strip on falls.
**MG996R hexapod**, m = 2.0 kg, lever 70 mm:
- F_worst = 9.81 N → τ = 0.69 N·m = 7.0 kg·cm = 64 % of 11 kg·cm @6 V →
  marginal; jitter and heat. At 1.5 kg and 60 mm: 4.5 kg·cm (41 %) OK.
  2.5–3 kg MG996R hexapods (≈ 18 × 55 g servos + 2S LiPo + Pi + body) need
  DS3218 (21.5 kg·cm @6.8 V) or 35 kg-class servos on the femur/tibia.
**Quadruped, Pupper-class**, m = 2.0 kg, trot, knee lever at stand 60 mm,
crouch-to-stand lever 110 mm:
- trot: F = 9.81 N → 0.59 N·m (6 kg·cm); stand-up: (m·g/4) × 0.11 =
  0.54 N·m, but dynamic → 1.0–1.2 N·m. CLS6336HV (35.6 kg·cm = 3.5 N·m @7.4 V):
  utilisation ≈ 20–35 % — why Pupper picked them (target peak force/weight
  ≥ 4 when standing on two feet [6]); MG996R on SpotMicro (≈ 2–2.5 kg) is
  known to fall/sag and builders upgrade to CLS6336HV [11].
**Petoi Bittle**: 0.29 kg, 3 kg·cm servos: (0.29 × 9.81 / 2) × 0.04 m ≈
0.06 N·m ≈ 0.6 kg·cm = 20 % of stall: healthy.

### 5.3 Arm torque
Shoulder holding torque, arm horizontal (worst):
τ_sh = g·[ m_payload·L_tot + m_gripper·L_tot + m_wristservos·L_w + m_elbowmotor·L1
+ m_link1·L1/2 + m_link2·(L1 + L2/2) ]. Elbow: same with distances from the
elbow. Add acceleration: τ_dyn = I·α (I ≈ Σ m·r²).
Example, MG996R 4-DOF arm, L1 = L2 = 100 mm, payload+gripper 200 g at
200 mm, elbow servo 55 g at 100 mm, links 30 g each:
0.2·0.2 + 0.055·0.1 + 0.03·0.05 + 0.03·0.15 = 0.0515 kg·m = 5.2 kg·cm =
47 % of MG996R stall → marginal; halve the payload, shorten, or counterbalance.
Rule: **reach doubles → shoulder torque roughly quadruples** (payload lever
and heavier links).
Counterbalancing: counterweight behind the shoulder, gas/extension spring
from base to upper arm (zero-length spring approximation balances at all
angles), or parallelogram drive with motors at the base so the elbow motor
mass isn't lifted.

### 5.4 Power budget
- **Peak current**: n_servos_moving × stall current is the theoretical peak;
  practical design peak ≈ 50–70 % of that for a legged robot (a falling or
  stuck robot reaches it). 18 × MG996R → theoretical 45 A; size the supply
  path for ≈ 20–25 A peaks (owner reports: a Freenove-class 20-servo hexapod
  "can easily pull 15 A") [39].
- **Average current** walking: ≈ 0.2–0.5 A per standard servo under load
  (≈), 0.05–0.15 A per micro servo. 18 MG996R walking ≈ 5–9 A; standing
  ≈ 1–4 A.
- **Runtime** ≈ 0.8 × capacity (Ah) / average current. 2S 2200 mAh at 6 A
  → ≈ 18 min.
- **Battery**: 2S LiPo/Li-ion (7.4 V nom, 8.4 V full, 6.0–6.4 V cutoff).
  HV servos (CLS6336HV, DS3218 up to 6.8 V, STS3215 7.4 V, LX-16A, P1S)
  can run straight off 2S (check the max: 8.4 V full charge vs "7.4 V"
  ratings — many "7.4 V" servos tolerate 8.4 V, verify). 6 V servos (MG996R,
  SG90 ≤ 6 V) need a regulator. 3S (11.1 V) for XL430 / 12 V STS3215.
  C-rating: I_peak ≤ C × Ah (2200 mAh 25C = 55 A burst). Li-ion 18650 cells
  (Freenove uses 2× 18650) give ≈ 5–10 A continuous per cell (≈): enough
  for micro/mid servos, marginal for 18 × MG996R.
- **Regulators** (BEC/UBEC/buck): continuous rating ≥ average × 1.5 and
  peak rating ≥ expected peak. 18 × MG996R: 2–3 × 10 A UBECs, each feeding a
  group of 6 servos (one per side/tripod) — not paralleled on one rail
  unless designed for it. Micro servo hexapod: one 5 A buck is typical,
  3 A is too small (the classic SG90 brownout) [40].
- **Logic supply separate**: MCU/Pi from its own regulator (Pi needs a solid
  5.1 V 3 A). Common ground, single point.

### 5.5 Wire gauge (copper, short runs in a robot, ≈ chassis wiring)
| AWG | mm² | continuous (≈) | use |
|---|---|---|---|
| 26 | 0.13 | 1–2 A | signal, single micro servo |
| 22 | 0.33 | 3–5 A | servo leads (standard servo leads are ≈ 22–26 AWG) |
| 20 | 0.5 | 5–7 A | branch to 4–6 standard servos |
| 18 | 0.82 | 8–10 A | branch to a leg group |
| 16 | 1.3 | 13–15 A | main bus small robot |
| 14 | 2.1 | 18–20 A | battery to distribution, 18 × MG996R |
| 12 | 3.3 | 25–30 A | big robots, QDD |
Drop budget: keep total drop battery → servo < 0.2–0.3 V at peak. XT30
(≈ 15–30 A) / XT60 (≈ 30–60 A) battery connectors.

### 5.6 Brownout causes (in order of frequency)
1. Regulator too small or current-limited → voltage collapses when many
   servos start at once → MCU resets / servos twitch.
2. Thin or long power wires, especially through the PCA9685's screw terminal
   and thin PCB traces (the Adafruit board is not designed for 18 × MG996R:
   feed servo power to the servo rows by thick wires/bus bars).
3. Logic and servos on one rail without isolation.
4. No bulk capacitance near servos.
5. Battery sag under load, weak/old cells, cheap "high mAh" 18650s.
6. All servos commanded to move at the same instant at power-up (stagger
   enabling: power servos, then send poses leg by leg).`,
  },
  electronics: {
    title: 'Electronics',
    text: `## 6. Electronics

### 6.1 Controllers
| Controller | For | Servo outputs |
|---|---|---|
| ESP32 (S3/C3) | Wi-Fi/BLE robots, most hobby robots | LEDC: 16 hardware PWM channels on ESP32 (fewer on S3/C3 ≈ 8/6) at 50 Hz with ≥ 14-bit resolution; 2–3 UARTs for bus servos; I2C for PCA9685 |
| RP2040 / RP2350 (Pico) | Cheap, deterministic, PIO | 16 PWM slices (8 × 2 channels); PIO can generate 30 servo pulses or a half-duplex bus |
| Arduino Uno/Nano (ATmega328) | Simple robots | Servo lib ≤ 12 servos, disables PWM on 9/10; slow for IK of 18 servos |
| Arduino Mega | Moveo-era arms, RAMPS | 48 servos via lib, steppers via RAMPS |
| Teensy 4.x | AR4 (Teensy 4.1), fast IK | many PWM pins, fast |
| Raspberry Pi / Jetson | Vision, ROS 2, high-level | No hardware-timed PWM for many servos → PCA9685 or pigpio DMA (Pupper uses pigpio) or an MCU co-processor |

Common architecture: Pi/Jetson (planning, vision, ROS) ↔ USB/UART ↔ MCU
(gait/IK at 50–200 Hz, servo timing, safety).

### 6.2 PCA9685
- 16 channels, 12-bit (4096 steps per period), I2C up to 1 MHz (Fm+),
  internal 25 MHz oscillator (± a few %: calibrate with \`setOscillatorFrequency\`)
  [41][42].
- Prescale = round(25 MHz / (4096 × f)) − 1 → 121 for 50 Hz; one count
  ≈ 4.88 µs at 50 Hz; 500–2500 µs = ≈ 410 counts ≈ 0.44° per count on a 180°
  servo. Higher frame rate (e.g. 200–330 Hz for digital servos) increases
  resolution per µs too.
- Address 0x40 default, 6 address pins → 0x40–0x7F (62 boards; avoid 0x70
  all-call). Two boards (0x40, 0x41) for 18–32 servos.
- OE: active low, pulled low by default; drive high to disable all outputs
  (use it as a soft e-stop / limp mode, and keep outputs off until the first
  pose is written at boot).
- VCC = logic (3–5 V), V+ = servo power (5–6 V; up to 12 V possible but
  don't mix up with VCC) [41]. Outputs have 220 Ω series resistors.
- All channels share one frequency.
- Bulk capacitor on V+: Adafruit: n × 100 µF (n = servos), e.g. ≥ 470 µF for
  5 servos [43]; 1000–2200 µF low-ESR for 12–18 servos, voltage rating ≥ 2×
  the rail (16 V for 6 V/8.4 V).
- Breakout V+ traces/terminal are the bottleneck above ≈ 5–8 A total (≈):
  inject power per row or use a custom PCB.

### 6.3 Connectors and wiring
- Hobby servo: 3-pin 2.54 mm (0.1") female, JR/Futaba order **GND – V+ –
  signal**, V+ in the middle (a reversed plug doesn't swap V+ and GND).
  Colours: brown/black = GND, red = V+, orange/yellow/white = signal.
- Headers on a PCB: 3 × n male header rows "S V G" (check the silk order
  matches the GND-at-edge convention of your servo plugs).
- Bus servos: Feetech/Hiwonder 3-pin 2.54 mm or JST-type daisy-chain (two
  ports per servo), Dynamixel X: JST EH 3-pin TTL, JST 4-pin RS485 (≈).
  Daisy-chain length: power current through each servo's internal jumper is
  limited (≈ 2–3 A for small connectors): feed power at both ends or in
  star segments per leg.
- Extensions through joints: 26 AWG silicone servo cable; service loops;
  zip-tie anchors on each link.

### 6.4 Sensors
- IMU: MPU-6050 (cheap, 6-axis, do your own fusion, noisy, often counterfeit),
  ICM-42688-P (6-axis, low noise, own fusion), BNO055 (9-axis on-chip fusion,
  older), BNO085/BNO086 (9-axis, on-chip fusion, quaternions; best plug-and-
  play choice) [44]. Mount near the body CoM on a stiff plate, foam-damped
  only if vibration is bad; orientation axes aligned with body axes.
- Current sensing: INA219/INA226/INA228 (I2C shunt monitors) on the main
  servo rail; per-leg sensing (INA3221, 3 channels) detects stalls and
  foot contact on PWM-servo robots.
- Foot contact: microswitches, FSRs, or bus-servo load readings.
- Battery voltage divider to an ADC; low-voltage cutoff ≥ 3.3–3.5 V/cell
  under load.
- Distance: ToF (VL53L0X/L1X), ultrasonic HC-SR04 (5 V), LiDAR for SLAM.

### 6.5 Power switching and protection
- Main switch rated for peak current (a toggle rated 3 A will weld on an
  MG996R hexapod): use a MOSFET load switch / ideal-diode controller or an
  XT60 loop key. Fuse (blade fuse/PTC) per rail: main 1.25–1.5 × expected
  peak, branch fuses per leg group.
- Reverse-polarity protection (P-MOSFET or ideal diode) on battery input.
- TVS on the servo rail (servo motors back-drive and spike the rail when
  the robot is pushed or falls).
- E-stop that cuts servo power (or OE high on PCA9685) without cutting the
  MCU, so logging survives.

### 6.6 PCB layout for servo power
- Servo rail as a pour or ≥ 3–5 mm traces on 2 oz copper; IPC-2221 external
  trace ≈ 1 mm per ≈ 2.5–3 A on 1 oz at 10 °C rise (≈; use a calculator) —
  or route the high current by wire/bus bar and keep the PCB for logic.
- Bulk electrolytic per servo group (≥ 470–1000 µF) placed at the group's
  headers + 100 nF ceramic per header bank.
- Star/single-point ground: servo return current must not flow through the
  MCU/IMU/I2C ground path. Ground pours both layers, stitched.
- Separate buck for logic, LC or ferrite filter from the battery, decoupled
  at each IC.
- I2C pull-ups 2.2–4.7 kΩ to logic voltage; keep I2C short, away from servo
  power; add a level shift if PCA9685 VCC ≠ MCU logic.
- Signal lines to servos: series 100–330 Ω near the MCU, keep them away
  from the motor power path; long runs → twisted with GND.
- Thermal: regulators and FETs on copper with vias; servo connectors at the
  board edge grouped per leg.`,
  },
  sensing: {
    title: 'Sensing for arms: cameras, calibration, force, IMU, compute',
    text: `## Sensing for arms (learning setups such as LeRobot)

Parts: std_part kinds camera_module (PiCam3, PiCam3Wide, PiGlobalShutter,
Arducam-IMX708-UVC, OAK-D-Lite, D405, D435), sbc (RPi5, RPi5+ActiveCooler,
RPi4B, RPiZero2W, JetsonOrinNanoDevKit, ESP32-S3-DevKitC-1) and imu
(Adafruit-BNO085, Adafruit-ICM-20948, Adafruit-ISM330DHCX, GY-521) with
holes, ports as connectors and catalogue mass.

**Cameras: wrist + scene.** The standard imitation-learning setup (LeRobot
SO-100/SO-101, Koch, ALOHA) records a *wrist camera* on the gripper and one
or two *fixed scene cameras* (front / top) [LeRobot docs:
https://huggingface.co/docs/lerobot ; ALOHA: https://tonyzhaozh.github.io/aloha].
- Wrist camera: sees the fingers and the object at 5-30 cm. Mount it on
  the gripper's fixed jaw / palm, behind and above the fingertips, tilted
  so both fingertips are in the lower part of the image and the grasp
  point is near the centre. Wide FOV (≥ 90°) or short range depth (D405,
  7-50 cm). Mass matters: every gram at the wrist costs torque at the
  shoulder (D405 60 g; a bare USB or Pi camera board 4-12 g).
- Scene camera: rigid, never moves relative to the arm base (bolt it to
  the same plate or a stiff arm/pole, not a clamp on a wobbly table). It
  should see the whole workspace and the gripper at every pose; depth
  (D435, OAK-D Lite) helps 3D policies, plain RGB is enough for ACT /
  diffusion policies.
- Keep the cameras where they were during data collection: a policy
  trained with one camera pose degrades when the camera moves a few cm or
  degrees. Make the mounts positive (pins, keyed brackets), not friction.
- Interfaces: USB UVC cameras are the simplest with LeRobot (opencv);
  RealSense via pyrealsense2. MIPI CSI ribbons (Pi cameras) are fragile in
  a moving wrist: route the FFC along the link with a strain relief and a
  gentle service loop at each joint, or use a USB camera. CSI never goes
  through a slip ring. USB 3 cables are stiff: a right-angle plug and a
  loop at the wrist joint; USB 2 is enough for 640×480 at 30 fps.
- Use the same frame rate on all cameras (30 fps typical) and hardware or
  host timestamps; dataset sync errors show up as bad policies.
- Lighting: fixed, diffuse; avoid windows. Global-shutter cameras
  (PiGlobalShutter) avoid rolling-shutter skew on fast wrist motion.

**Hand-eye calibration.** For anything beyond end-to-end policies (grasp
from depth, visual servoing) you need the camera pose: eye-in-hand (wrist
camera → flange, AX = XB) or eye-to-hand (scene camera → base). Move the
arm to 15-30 poses with a ChArUco / AprilTag board in view, then solve
(OpenCV calibrateHandEye, Tsai or Park method; easy_handeye / MoveIt
calibration). Calibrate intrinsics first. Design for it: a repeatable
mount, a known tag mounting point on the base plate, joints with absolute
encoders (no homing drift). Re-calibrate after any knock.
[https://docs.opencv.org/4.x/d9/d0c/group__calib3d.html]

**Force and contact sensing.** A fixed arm rarely needs a force/torque
sensor to start:
- Bus servos and QDD BLDC actuators report current; joint torque ≈
  Kt × gear ratio × current (Dynamixel XM430: ≈ 1.78 N·m/A at the output;
  STS3215 reports load as % only, coarse). Subtract the gravity torque of
  the pose (joint_torques) and friction to estimate external force; good
  enough for contact detection and gentle grasps, not for precise force
  control. Low-ratio QDD actuators (≤ 10:1) are backdrivable and give
  much cleaner force estimates than 300:1 servos.
- Gripper: current limit on the gripper motor = grip force limit (set the
  servo's current/torque limit, e.g. Dynamixel Goal Current).
- For measured force: a 6-axis F/T sensor at the wrist (expensive), load
  cells in the fingers, or FSR / tactile pads (cheap, qualitative).

**IMU.** A fixed-base arm does not need one: joint encoders give the pose.
Use an IMU on a mobile base or a hand-held teleop device, to check the base
is level, or to detect bumps. Mount it rigid (no foam unless vibration
isolation is the goal), axes aligned with the base frame, near the frame
origin; I2C for ≤ 400 Hz (BNO085 fuses on-chip), SPI for ≥ 1 kHz
(ICM-42688-P, BMI088 on a custom PCB). Never on a flexing plate.

**Compute and power.**
- Raspberry Pi 5: runs teleop, recording and small policies (ACT on CPU is
  slow; ≈ 1-5 Hz); 5 V 5 A for full USB current with cameras; it throttles
  at 85 °C, so the Active Cooler is needed. Jetson Orin Nano: on-board
  inference of ACT / diffusion policies at control rate; 7-25 W from 9-19 V.
  Training happens on a desktop GPU.
- Separate supplies: servos / actuators from their own PSU (12 V for
  XM430 / STS3215-12V, 5-7.4 V for STS3215), compute from a clean 5 V; common
  ground at one point. A stalled arm can pull several A per joint: fuse it.
- Keep the SBC off the moving links (base or a separate box); only
  cameras and the gripper motor ride on the arm.

**In Ket.** Place the camera with mate (its bottom / mount_1 fastened on a
bracket face), the SBC on standoffs (hole_1.. concentric on standoff top),
then: render from the camera (lens connector) to check the view,
no_overlap and sweep_motion so the wrist camera and cable never hit the
links, mass_properties with catalogue masses, joint_torques with the
camera on the wrist.`,
  },
  arms: {
    title: 'Arms and grippers',
    text: `## 7. Arms and grippers

### 7.1 Arm design rules
- Choose reach from the task, then payload, then compute shoulder and elbow
  torque (§5.3) with a 2× margin on continuous ratings.
- Put mass at the base: base motor + shoulder motor on the turntable;
  elbow motor driven by belt/linkage from the shoulder (SCARA, Thor's
  belts, parallelogram arms). Every gram at the wrist costs at the shoulder.
- J1 (base yaw) bearing: slewing ring/lazy-susan or a large thin-section
  bearing (6806/61808) taking the tipping moment; never the servo spline.
- Wrists: small light actuators (MG90S/XL330, NEMA 14/11 + belt).
- Repeatability limits: servo backlash ≈ 0.5–2° × reach (100 mm at 1° =
  1.7 mm at the tool). Steppers with belts/cycloidal → 0.1–0.5 mm (AR4
  0.25 mm [18]).
- Typical hobby arms: SO-100/SO-101 (6 × STS3215, LeRobot), MeArm (4 × SG90),
  xArm (Hiwonder LX servos), uArm/Dobot (parallelogram, steppers), Thor
  (6 DOF, steppers + printed gears + GT2, 625 mm, 750 g [17]), Moveo
  (5 DOF + gripper, NEMA 17/23, Arduino Mega + RAMPS [19]), AR4
  (6 DOF, steppers, Teensy 4.1, 629 mm, 1.9 kg [18]).
- Reductions for arms: cycloidal (10–30:1, robust, low backlash) and
  strain-wave (30–100:1, zero backlash, lower printed torque) at shoulder/
  elbow; GT2/HTD belts to move motors to the base; worm for self-holding.
- 6-DOF with spherical wrist (last 3 axes intersecting) → closed-form IK;
  otherwise numerical IK. 4-DOF (yaw + 3 pitch) arms: planar 3-link IK with
  a chosen tool pitch.

### 7.2 Grippers
- **Parallel jaw, rack and pinion**: servo pinion between two racks, jaws on
  linear guides (printed dovetail or MGN7/MGN9 rails). Grip force per jaw
  F = τ / r_pinion (MG90S 2.2 kg·cm @6 V with 8 mm pitch radius → ≈ 27 N
  stall, design ≈ 8–10 N).
- **Parallel jaw, four-bar**: parallelogram fingers driven by meshed gears
  on the servo; jaws stay parallel, follow an arc.
- **Angular jaw**: one fixed, one on the horn; simplest.
- **Lead-screw gripper**: N20 motor + M3/T5 screw; self-locking, high force,
  slow.
- Required grip: two-finger friction grip holds m if 2·μ·F ≥ m·g·SF
  (SF 2–3, include acceleration): F ≥ m·g·SF / (2μ). μ ≈ 0.3 PLA–metal,
  ≈ 0.8–1.0 with TPU/rubber pads.
- **Fin-ray (compliant)**: TPU 85–95A finger, two converging walls joined by
  ribs; wraps around objects. Starting point: finger 30–60 mm wide, ribs ≈
  1 mm thick, ≈ 10 mm apart, angled ≈ −15° (towards the base), 7 ribs on a
  ≈ 30–100 mm finger [45]; textured contact face (0.5–1 mm ribs
  perpendicular to slip).
- **Tendon/cable-driven**: fishing line/Dyneema (0.5–1 mm) through PTFE
  tubes, return springs or antagonistic tendons; motors in the palm/forearm.
- **Vacuum**: mini diaphragm pump + solenoid release valve + Ø10–30 mm
  bellows cup; flat smooth objects; F ≈ ΔP × A (−50 kPa × Ø20 mm ≈ 15 N).
- Servo for grippers: stall-holding a grip burns hobby servos; command a
  position slightly past contact, or use a bus servo with torque limit /
  current-based grip (XL330 current mode).

### 7.3 QDD BLDC arms (torque-controlled, backdrivable)
- Size first with arm_plan (reach or links, payload, TCP speed/accel, bus
  volts): it picks actuators from the wrist to the base, because every
  distal actuator is load for the joints nearer the base. Then model the
  arm with actuator std_parts and revolute mates and check arm_torques.
- Layouts: 6 DOF = base yaw, shoulder pitch, elbow pitch, wrist roll,
  wrist pitch, wrist roll (spherical wrist → closed-form IK); 7 DOF adds
  an upper-arm roll (redundant, avoids obstacles and singularities); 5 DOF
  drops one wrist roll (cheaper, cannot reach every orientation).
- Link ratio: upper arm ≈ forearm (1:1 to 1.2:1); tool 60–120 mm. Reach
  0.5–0.7 m with 0.5–1.5 kg payload is the DIY QDD sweet spot.
- Torque budget (stretched horizontal): τ_shoulder = g·(m_payload+gripper)·L
  + g·Σ m_i·x_i over links and outboard actuators. Wrist actuators of
  0.4 kg at 0.6 m cost ≈ 2.4 N·m at the shoulder each.
- Put mass near the base: elbow actuator coaxial at the shoulder driving the
  elbow by a timing belt (HTD 5M/GT3 9–15 mm, 1–2:1 extra ratio) or a
  parallel link; wrist motors on the forearm root with belts or cables;
  carbon/aluminium tubes (Ø25–40 × 1.5–2) clamped into printed or machined
  joints instead of solid printed links.
- Ratios: single-stage 6–10:1 QDD for wrist and elbow (backdrivable,
  current ≈ torque, collision detection by current); the shoulder often
  needs 20–40:1 (RMD-X8-P20, AK80-64, a cycloidal or belt stage after a
  QDD) or a counterbalance — higher ratios hold better but hide collisions
  and are not hand-guidable.
- Counterbalance: a gas spring or extension spring (with a cam / zero-length
  linkage) on the shoulder taking 50–70 % of the gravity torque lets a
  smaller actuator do and saves holding current; recheck the arm folded.
- Brakes: a BLDC arm falls when power drops or a driver faults. Use a
  spring-applied (power-to-release) brake on the shoulder and elbow
  (Steadywin / MyActuator offer brake options), or at least a counterbalance
  and a parking routine before power-off.
- Bearings: crossed-roller or a thin-section pair on the base yaw (tipping
  moment = arm weight × its COM radius); never hang the arm on the actuator
  output bearing alone beyond its rated moment (check the datasheet axial /
  radial loads, e.g. GIM8108-8: 225 N axial, 900 N radial).
- Cables: route CAN + power through hollow shafts or along the links with
  service loops at each joint (≥ 1.5 × the joint travel); a slip ring for
  unlimited base yaw; XT30 daisy-chain and twisted CAN pairs.
- Control: MIT mode (p, v, kp, kd, τ_ff) at 500 Hz–1 kHz per joint;
  gravity compensation in τ_ff so kp stays low (compliant, safe);
  impedance control for contact; joint torque from current (Kt) ±10–20 %
  (friction of the gearbox).
- CAN layout: 1 Mbps classic CAN fits ≈ 4–6 actuators per bus at 1 kHz
  (one request + one reply ≈ 0.25 ms each); two buses for 6–7 joints
  (base+shoulder+elbow / wrist) or CAN-FD 5 Mbps (moteus); terminate both
  ends with 120 Ω; USB-CAN (candleLight, CANable) or a Raspberry Pi CAN HAT.
- Power: 24 V (6S LiPo or a 24 V supply ≥ the peak) or 48 V for faster
  joints; precharge / antispark on connect; regen when the arm drops fast
  can push the bus over voltage on a supply (a battery absorbs it; a supply
  needs a brake resistor or a TVS clamp); fuse near the source.
- Safety for working near people (collaborative): current / torque limits
  per joint, velocity limits, collision detection from current residuals,
  a hardware e-stop that cuts motor power (and lets brakes fall in), soft
  start, joint limits in software and hard stops in metal.
- Drivers if the actuator has none: moteus r4.11 (10–44 V, 100 A peak,
  CAN-FD 5 Mbps, 14 g), moteus n1 (10–54 V, 2 kW), ODrive S1 (12–48 V,
  40 A continuous with heat spreader, CAN, brake-resistor output).
- Open designs to learn from: Dummy robot (peng-zhihui, 6 DOF, steppers +
  harmonic, CAN), OpenArm (7 DOF, QDD Damiao actuators, CAN-FD), Berkeley
  Blue (low-cost QDD 7 DOF, belts to move mass to the shoulder), BCN3D
  Moveo / AR4 / Thor (stepper arms, §7.1), SO-100/101 and Koch (bus-servo
  arms for LeRobot imitation learning).

References (arms): Dummy — github.com/peng-zhihui/Dummy-Robot ; OpenArm —
github.com/enactic/openarm ; Berkeley Blue — D. Gealy et al., "Quasi-Direct
Drive for Low-Cost Compliant Robotic Manipulation", ICRA 2019,
arxiv.org/abs/1904.03815 ; SO-100 — github.com/TheRobotStudio/SO-ARM100 ;
Koch — github.com/AlexanderKoch-Koch/low_cost_robot ; moteus —
github.com/mjbots/moteus ; ODrive S1 — docs.odriverobotics.com ; actuator
datasheets: see actuators.ts sources (find_std_parts kind "actuator").`,
  },
  failures: {
    title: 'Failure modes and the checks that catch them',
    text: `## 8. Failure modes and the checks that catch them

| Failure | Cause | Check / prevention |
|---|---|---|
| Stripped servo gears | Overload, shock (falls), commanding into a hard stop, plastic gears (SG90) | Torque utilisation ≤ 30–50 % stall; metal gears on loaded joints; series compliance; software limits inside hard stops |
| Servo burnout / overheating | Continuous holding near stall; fighting another servo; analog servo at high frame rate | Holding-torque check in the stand pose; temperature from bus servos; sleep/limp mode |
| Brownouts, resets, random twitches | §5.6 | Supply/regulator rating vs peak; bulk caps; separate logic rail; scope the rail during a gait |
| Jitter at rest | Noisy PWM/ground, deadband hunting under load, PCA9685 oscillator drift, poor supply | Short signal wires, common ground, caps; lower load; digital servos |
| Joint wobble | Backlash + no opposite-side bearing, loose horn screw, printed spline | Dual support; metal horns with threadlock; check play at the foot (backlash° × lever) |
| Cracked bracket at screw holes | Thin wall around holes, layer split, over-tightened self-tappers | ≥ 2 mm/3 perimeters around holes, inserts, fillets, orientation; FEA of the bracket at worst torque |
| Layer delamination | Bending across layers | Orientation (§3.7), higher temp/slower cooling for PETG/PA |
| Creep / sag over time | PLA under constant load, warm servos | PETG/PA/ASA for loaded parts; metal pivots |
| Leg collisions | Coxa yaw range too large, legs too close, extreme gait poses | Collision sweep over the gait cycle (all phase pairs), coxa clearance parameter |
| Leg hits body / cables pinched | Femur/tibia fold range | Sweep joint ranges; cable routing check |
| Feet slipping | PLA feet, too long a stride, low body weight on the leg | TPU/rubber feet; stride ≤ 40 % of leg; friction cone check (horizontal/vertical foot force < μ) |
| Tipping over | CoM outside support polygon, high CoM, fast body shift | SSM ≥ margin in every phase; low battery placement; slow transitions |
| Robot can't stand up | Stand-up from crouch is the max-lever pose | Torque check at the crouch pose, not the walk pose |
| Drift / dog-legging | Unequal leg calibration, servo end-point spread | Per-servo calibration table (offset µs, µs/rad, direction) — Pupper/SpotMicro store these [7][11] |
| Linkage binding | Transmission angle near 0/180°, non-Grashof crank | Transmission angle 40–140° over the whole cycle; Grashof check |
| Belts skipping | Too few teeth in mesh, low tension, small pulley | ≥ 6 teeth in mesh, ≥ 12–16 T pulleys, tensioner |
| Bus errors | ID clash, baud mismatch, no termination/long RS485, voltage sag | Unique IDs, read-back, checksum errors counted |
| Weak clone servos | Fake MG996R/SG90 | Bench-test torque with a lever + scale; reject outliers |`,
  },
  workflows: {
    title: 'Agent workflows (CAD tool, Ket)',
    text: `## 9. Agent workflows (CAD tool, Ket)

### 9.1 Common start
1. \`set_description\`: robot type, size class, payload, terrain, budget,
   controller, battery, printer and material.
2. **Parameters first** (all mm/deg/g):
   - Actuator class → body sizes of the chosen servo (from standard parts:
     body L/W/H, tab spacing, spline axis offset, horn diameter, mass,
     stall torque, rated torque, stall current).
   - Link lengths, body length/width/height, mount radius/angles, stand
     height, step height, stride, joint ranges, clearances (0.3–0.5 mm
     around servo bodies, 1 mm between moving parts), wall (≥ 2.4 mm loaded
     brackets), bearing sizes, screw sizes.
   - Mass budget parameters: servo count × mass + battery + electronics +
     estimated printed mass; keep a running total.
3. **Checks before geometry**: joint torque utilisation ≤ 0.5 (worst pose,
   ×1.5 dynamic), static stability margin ≥ X mm in every phase,
   no_overlap between all leg bodies over the gait sweep, min_wall ≥ 1.6–2 mm
   on brackets, every servo \`inside\` its bracket with clearance, reach check
   (foot targets within 0.95 × (L2+L3)), current budget vs regulator.
4. Place actuators (standard servo parts) at joint frames; define joints/mates
   from servo output axes; then model links around them (brackets derived
   from servo parameters), then body plates, then feet.
5. Sweep the motion (gait or joint ranges): collisions, cable pinch, stability.
6. FEA the most loaded bracket (femur/knee) at the worst joint torque; look
   at the screw-hole regions.
7. Render iso + side; section through a joint to see the bearing support.
8. Summarise: mass, worst torque utilisation per joint, SSM, current peak,
   battery runtime estimate, what needs a physical test (servo quality,
   friction, real stall current).

### 9.2 Hexapod (18 DOF)
Checklist:
- [ ] Mass target and servo class from §1.5 / §5.2 (torque for m·g/2 on the
      tripod's lone leg).
- [ ] Coxa 25–55 mm, femur:tibia ≈ 1:1.3–1:2, tibia ending in a round TPU foot.
- [ ] Body: two plates sandwiching 6 coxa servos; mount layout (hexagonal or
      rectangular), front/back legs angled ≈ ±45–60° (≈), middle legs out.
- [ ] Neutral foot positions on a circle/ellipse giving ± stride/2 without
      coxa ranges > ± 30–35°.
- [ ] Each femur and tibia joint: servo + opposite-side bearing pivot.
- [ ] Gaits: tripod (β 0.5), ripple (≈ 2/3), wave (5/6); SSM in each phase.
- [ ] Collision sweep: adjacent legs at their closest yaw, tibia vs body at
      full fold, stepping over 20–40 mm obstacles.
- [ ] Electronics: 18 PWM (2 × PCA9685 or ESP32 + PCA9685) or bus servos on
      2–3 chains (one per side/tripod); 2S battery; 2–3 UBECs (MG996R) or one
      5 A buck (micro), bulk caps, fuse, switch.
- [ ] Worst-case torque check at stand-up from belly (body on ground, feet
      out) — often the true worst case.

### 9.3 Quadruped (12 DOF)
Checklist:
- [ ] Upper ≈ lower leg (0.9–1.1), abduction offset clears the upper leg
      servo; knee drive direct or via a parallelogram rod from a hip-mounted
      servo (keeps leg inertia low; Pupper style).
- [ ] Body: hip spacing ≈ 0.7 × body length; ab/ad servos in the body
      sandwich.
- [ ] Gaits: crawl (β ≥ 0.75, body shift before each lift; SSM), trot (diagonal
      support line; four-foot overlap for servo robots).
- [ ] Torque: trot m·g/2 per leg at the walking lever; stand-up from
      crouch at the max lever; servo class (CLS6336HV/DS3218 for 2 kg).
- [ ] IMU at body centre; battery low between the hips.
- [ ] Sweep: ab/ad range ± 20–30° (≈) without leg/body collision; knee fold
      for sitting.

### 9.4 Arm (4–6 DOF)
Checklist:
- [ ] Reach and payload → shoulder/elbow torque (§5.3) incl. gripper and
      wrist actuators, ×2 for acceleration.
- [ ] Base: turntable bearing takes the moment; J1 actuator only torques.
- [ ] Motors toward the base (belts, parallelogram); counterbalance spring
      if shoulder utilisation > 40 %.
- [ ] Joint ranges and hard stops; cable path through the base/joints.
- [ ] Workspace sweep: no self-collision, table clearance, reach envelope.
- [ ] Gripper: grip force ≥ m·g·SF/(2μ); TPU pads or fin-ray.
- [ ] Base footprint/weight or clamp: tipping moment payload × reach <
      base weight × half base width (with 2× margin).
- [ ] Repeatability estimate: backlash × lever per joint, summed.

### 9.5 Linkage walker
- [ ] Choose Jansen (smooth, flat stride, 11 links/leg) or Klann (fewer
      links, higher step, jerky foot speed).
- [ ] Scale factor parameter → all link lengths and ground pivots.
- [ ] 3 legs per crank at 120° (Jansen) or 2 at 180° (Klann); mirrored sets
      for the other side; separate layers for crossing links.
- [ ] Check every 4-bar loop's transmission angle and that the mechanism
      doesn't lock over a full crank turn (motion sweep).
- [ ] Stability: ≥ 3 feet down at every crank angle across the walker.
- [ ] Drive: one geared motor per side (skid steer), crank torque ≈
      (weight share × foot lever × 2) — measure with the motion solver.

### 9.6 Things the agent should say it cannot verify
Real servo torque and backlash (clones), true stall current, print strength
(Z-direction, process), friction on the real floor, battery health, dynamic
gait stability on hobby servos (needs a physical test or a simulator with
servo models), whether "7.4 V" servos tolerate a full 8.4 V 2S pack.`,
  },
  assembly: {
    title: 'Making parts hold together (fastening, mounting, service access)',
    text: `## Making parts hold together

Every part in a robot is held by something, and the agent must be able to name
what. A hole is half of a joint: it exists because a screw, pin, insert or
standoff goes through it into something else. Sources: SolidWorks Hole Series
and Onshape hole merge scope (one hole axis through several parts),
bd_warehouse/build123d (ClearanceHole/TapHole/InsertHole store the axis and the
fastener goes on it), DFA's "every part fully constrained" rule, Orinovate and
CNC Kitchen insert/boss tables, hexapod build notes (R. Meisner 2026, MakeYourPet,
Freenove) [assembly refs below].

### The joint stack (one axis through every part)
- Top part (the one the screw head bears on): clearance hole, counterbore or
  countersink. M3 clearance 3.4–3.6 mm on FDM; socket head M3 needs Ø6 × 3.2 mm
  counterbore.
- Middle parts: clearance holes on the same axis.
- Last part, choose one: heat-set insert (M3: Ø4.0 hole, 5.7 long, depth
  insert + 1 mm, boss OD ≥ 8 mm, ≥ 3–4 perimeters), captive nut (M3 pocket
  5.7–5.8 across flats, 2.6 deep), tapped/self-tap (0.9·d hole, engagement
  ≥ 2·d, for rarely opened joints), or a through-bolt with washer + nyloc.
- Screw length = stack thickness − 0.5…1 mm short of the blind end (insert),
  or stack + nut height + 1 mm (through-bolt); round to a stocked length
  (M3: 6, 8, 10, 12, 16, 20, 25, 30).
- Same hole pattern in both parts comes from ONE source: in Ket, hole on the
  first part, hole from: on the next ones, fasteners on the stack. Never draw
  holes on one side only.
- Torque M3 in plastic 0.3–0.5 N·m, always with a washer (halves bearing
  pressure); inserts go on the side the screw pulls toward.

### What holds what in a servo robot
- Servo case: its 4 tab screws (MG996R M3 on 49.5 × 10 mm; SG90 M2 on 27.7)
  into inserts/nuts in the bracket or plate it sits in, or clamped between
  two plates with a pocket for the case. The plate that clamps it has those
  tab holes; the bracket bolted to it has the horn's bolt circle.
- Horn → link: 2–4 screws on the horn's hole circle (25T round horn:
  M3/M2.5 on ≈ Ø14–20, check the actual horn) plus the centre screw into the
  spline. Opposite side: a bearing (623/625/6800) on a shoulder bolt coaxial
  with the output (U-bracket idler).
- Body: two plates (3–4 mm printed, or 2 mm CF/G10) joined by ≥ 4 standoffs or
  printed pillars near the leg mounts; coxa servos clamped between them with
  tab screws through the top plate.
- Foot: screws through the tibia web into inserts in the foot (or a foot
  slid on and pinned); the TPU pad pressed on a spigot with a barb or glued.
- Electronics: the board on M2.5/M3 standoffs (≥ 5–6 mm, room for solder
  joints and airflow) over its mounting holes, screwed to a plate that is
  itself screwed to the body. Raspberry Pi: M2.5 on 58 × 49 mm. A custom PCB:
  put 3.2 mm (M3) or 2.7 mm (M2.5) mounting holes ≥ 3 mm from the edge,
  usually 4 corners, and match them to standoffs/bosses on the plate.
- Battery: a tray with a strap (velcro through slots) or a clip; never loose.
  Reachable to unplug without opening the body.
- Cables: tie points (slots for zip ties) on every link; service loop at
  each joint.

### Layout and service access
- Electronics on a removable plate (controller can come out without
  unplugging all servo leads; Meisner moved the Pi to the roof plate for this).
- Connectors face an opening; the main switch and fuse reachable from outside.
- Print one complete leg and test fit before printing six.
- A stand that lifts the body for bench tests.

### Checks before calling a mechanical design done
- Every body touches the part that holds it (nothing floats); the agent can
  name the fastener or mate for each contact.
- Every hole continues into a matching hole of the next part or holds a
  fastener/standoff/pin; holes that face air are deleted.
- Screw heads and nuts are reachable with a hex key (tool access ≥ head Ø +
  2 mm clear above the head).
- Screws do not cross other screws, cables or moving parts over the motion.
- In Ket: check_assembly (floating parts, open holes, unfastened contacts,
  board mounting), get_bom (fasteners counted), sweep_motion, render a section
  through one joint.

### Assembly references
- SolidWorks Hole Series: help.solidworks.com/2025/english/SolidWorks/sldworks/c_Hole_Series_Overview.htm
- Onshape Tech Tip, holes through multiple parts: onshape.com/en/resource-center/tech-tips/tech-tip-creating-holes-through-multiple-parts
- bd_warehouse fastener (ClearanceHole, TapHole, InsertHole, HeatSetNut): bd-warehouse.readthedocs.io/en/stable/fastener.html
- Fastening 3D-printed parts (self-tap, insert, nut, through-bolt tables): design.orinovate.com/en/library/learn/fastening-3d-printed-parts
- Heat-set insert bosses: insertguide.com/guides/guides-how-to-design-bosses-for-heat-set-inserts
- Hexapod build, service access and one-leg-first: catchit.pl/blog/hexapod-build-guide-tools-hardware-and-3d-printed-parts`,
  },
  references: {
    title: 'References',
    text: `## 10. References

1. ROBOTIS e-Manual, XL430-W250-T specifications — https://emanual.robotis.com/docs/en/dxl/x/xl430-w250/
2. Feetech STS3215 C018 12 V (30 kg·cm, 2.7 A) — https://shop.babsco.com/feetech-sts3215-30kg-12v-high-torque-servo-c018 ; https://torquemicro.com/products/feetech-sts3215-servo-motor
3. FEETECH Wiki, ST-3215-C001 spec (25T spline, backlash ≤ 0.5°, 12-bit encoder, rated 6.5 kg·cm) — https://ftservo.github.io/ftservo-wiki/en/products/models/st-3215-c001/main
4. TowerPro MG996R datasheet — https://mm.digikey.com/Volume0/opasdata/d220001/medias/docus/204/MG996R.pdf ; https://towerpro.com.tw/product/mg996r
5. ROBOTIS note on stall vs continuous torque (in [1]).
6. Mangdang / Stanford Pupper design notes (peak force/weight ≥ 4) — https://mangdang.store/blogs/news/the-journey-of-build-the-quadruped-robotstanford-pupper ; assembly — https://pupper.readthedocs.io/en/latest/guide/assembly.html
7. StanfordQuadruped \`pupper/Config.py\` (leg lengths, masses, gait timing) — https://github.com/stanfordroboticsclub/StanfordQuadruped/blob/master/pupper/Config.py ; Pupper servos CLS6336HV — https://stanfordstudentrobotics.org/pupper
8. MIT Mini Cheetah actuator (17 N·m, 6.9 N·m, 480 g, 6:1) — https://dspace.mit.edu/bitstream/handle/1721.1/118671/1057343368-MIT.pdf ; robot 9 kg — https://arxiv.org/pdf/2110.02799
9. ODRI Solo (9:1 belt, 2.2 kg quadruped) — http://arxiv.org/pdf/1910.00093 ; https://github.com/open-dynamic-robot-initiative/open_robot_actuator_hardware
10. Stanford Doggo (MN5212, 3:1 GT2 belt, 4.8 kg) — https://github.com/YoussefMo7amed/StanfordDoggoProject ; https://discourse.odriverobotics.com/t/stanford-doggo-project-an-odrive-powered-quadruped-robot/1674
11. SpotMicro (mike4192) config — https://github.com/mike4192/spotMicro (spot_micro_motion_cmd.yaml); MG996R vs CLS6336HV issue — https://github.com/mike4192/spotMicro/issues/66
12. Jansen holy numbers and simulation — https://planex2d.org/docs/examples/jansen-linkage.html ; https://diglib.tugraz.at/download.php?id=6144a3cb86c92&location=browse ; MIT 6.849 slides
13. Petoi Bittle / P1S servo — https://petoi.com/en-cn/pages/bittle-robot-dog-specifications ; https://www.petoi.com/products/quadruped-robot-dog-bittle-servo-set
14. SG90 datasheet — https://www.friendlywire.com/projects/ne555-servo-safe/SG90-datasheet.pdf ; current measurements — https://industrialmonitordirect.com/blogs/knowledgebase/calculating-servo-current-requirements-sg90-specs-measurement
15. Micro servo splines (20T/21T, batch variation) — https://newscrewdriver.com/2020/12/27/notes-on-micro-servo-output-shaft ; https://forums.adafruit.com/viewtopic.php?t=95879 ; https://github.com/mezger/customizable-servo-arm
16. Clone servos / continuous ≈ ¼–⅓ of stall — https://robotbaseline.com/en/hardware/sg90-mg996r ; https://solderhub.com/actuators/mg996r
17. Thor arm (AngelLM) — https://github.com/AngelLM/Thor
18. Annin AR4 — https://anninrobotics.com/desktop-robot-arm ; https://anninrobotics.com/docs/what-are-the-dimensions-and-key-specifications-of-the-ar4-robot
19. BCN3D Moveo — https://github.com/BCN3D/BCN3D-Moveo ; https://dreamingofrobots.com/diy/moveo
20. FDM anisotropy (Z 50–90 % of XY unfilled) — https://kapycad.com/en/learn/3dprint/layer-adhesion ; https://pmc.ncbi.nlm.nih.gov/articles/PMC9828590/
21. Hexapod gait stability (tripod/wave/ripple, longitudinal stability margin) — https://cdn.intechopen.com/pdfs/10075/InTech-Locomotion_analysis_of_hexapod_robot.pdf ; https://www.uotechnology.edu.iq/ijcccse_journal/volume%2014%202014/no.3.2014/researches/2-Firas_Hind.pdf ; wave gait duty factors — https://sciencedirect.com/science/article/pii/002555649390045C
22. Cycloidal drive design — https://cycloidaldrive.org ; https://howtomechatronics.com/how-it-works/what-is-cycloidal-driver-designing-3d-printing-and-testing/ ; https://research.utwente.nl/files/459833656/Experimental_comparison_of_pinwheel_and_non-pinwheel_designs_of_3D-printed_cycloidal_gearing_for_robotics.pdf
23. Raibert heuristic — https://pages.github.berkeley.edu/EECS-106/sp22-site/assets/scribe_notes/scribe_lec_14A.pdf ; https://arxiv.org/html/2109.05135v1
24. DS3218 datasheet — https://dsservo.com/d_file/DS3218%20datasheet.pdf
25. Heat-set insert holes — https://www.cnckitchen.com/blog/threaded-inserts-for-3d-prints-cheap-vs-expensive ; https://machinistcentral.com/tools/heat-set-insert-hole-size.html ; https://xemstudio.com/objects/heat-set-inserts-ruthex
26. Example hexapod leg (51/80/128 mm) — https://github.com/Krishnanshu06/hexapud ; leg-ratio discussion — https://community.robotshop.com/forum/t/hexapod-leg-segment-ratios/79834
27. Servo mount dimensions — https://kapycad.com/en/academy/standards/motor-mounts
28. JX CLS6336HV — http://jx-servo.com/en/Product/EC/480.html
29. Feetech bus protocol / baud defaults — https://ftservo.github.io/ftservo-wiki/en/reference/parameter/memory-sts ; https://ftservo.github.io/ftservo-wiki/en/reference/protocol
30. Hiwonder LX-16A — https://www.hiwonder.com/products/lx-16a ; https://wiki.openelab.io/robotics/hiwonder/hiwonder-lx-16a-guide
31. Dynamixel XL330-M288-T — https://robotis.us/products/dynamixel-xl330-m288-t
32. QDD planetary examples — https://huang.engineer/projects/mechatronics/actuators/quasi-direct-drive-actuator ; https://github.com/JeongSeoJin/quasi-direct-drive-actuator ; OpenQDD https://www.aaedmusa.com/projects/openqdd
33. Printed strain-wave gears — https://hackaday.io/project/187309-3d-printable-strain-wave-gearbox-harmonic-drive/details ; https://fictiv.com/blog/posts/finding-flexibility
34. Belt minimum pulleys / teeth in mesh — https://kapycad.com/en/academy/machines/timing-belt-and-pulley ; https://blog.robo2u.com/posts/belts-pulleys-chain-drives-ultimate-guide
35. Klann patent Table 1 coordinates — https://www.firgelliauto.com/blogs/mechanisms/klann-linkage ; US6260862 https://patents.google.com/patent/US6260862B1/en
36. Klann linkage plans and foot speed — https://diywalkers.com/klanns-linkage-plans.html
37. Mr. What optimised Klann — https://boim.com/Walkin8r/Klann.html
38. Four-bar Grashof / transmission angle — https://en.wikipedia.org/wiki/Four-bar_linkage ; https://mechcodex.com/learn/dynamics-vibration/four-bar-linkage
39. Freenove Big Hexapod (≈ 2 kg, 18650 ×2, "can easily pull 15 A") — https://amazon.com/dp/B08M5DXS2P
40. Hexapod servo power discussions — https://electronics.stackexchange.com/questions/353265/running-18-servo-motors-on-a-hexapod ; https://forum.arduino.cc/t/buck-converter-drops-voltage-when-powering-hexapod-servos/527490/2
41. Adafruit PCA9685 pinouts (0x40, OE, V+ vs VCC, 220 Ω) — https://learn.adafruit.com/16-channel-pwm-servo-driver/pinouts
42. NXP PCA9685 datasheet — https://cdn-shop.adafruit.com/datasheets/PCA9685.pdf
43. Adafruit capacitor guidance (n × 100 µF) — https://learn.adafruit.com/16-channel-pwm-servo-driver/hooking-it-up
44. IMU choice — https://monocorelabs.com/blog/choosing-an-imu ; https://robotforge.org/tutorials/embedded/imus-and-sensors
45. Fin-ray finger parameters — https://arxiv.org/html/2606.03798 ; https://kapycad.com/en/learn/joints/fin-ray-gripper`,
  },
}
