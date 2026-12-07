// Electronics modules as standard parts: single-board computers (sbc),
// camera modules and depth cameras (camera_module) and IMU breakouts (imu),
// with their outer envelope, mounting holes, the ports a case or a bracket
// must leave room for (as named connectors), catalogue mass and the power
// and sensor data that sizing needs. Values marked ≈ are read from photos,
// drawings without that dimension, or vary by revision: check them against
// the maker's drawing / STEP before cutting a tight opening.
//
// Natural frame: the board (or the body of a cased camera) lies flat,
// centered on X/Y, its underside on z = 0, components up to +Z. Boards: X is
// the long edge. Cameras: the optical axis is +Z (lens up), the back face on
// z = 0 (where the threaded mounts are on cased cameras).
//
// Sources (dimensions are facts; ≈ where noted):
// - Raspberry Pi 5: mechanical drawing RP-008347 (85 × 56, holes 58 × 49 at
//   3.5 from the edges, Ø2.7); port envelopes from the official 3D model as
//   tabulated by raspberry.tips/en/3d-druck/raspberry-pi-5-case-3d-print
//   (USB 22.30-54.66 / z top 16.78, Ethernet 2.25-18.15 / 13.70, USB-C
//   6.73-15.67, micro-HDMI 22.55-29.05 and 35.95-42.45); Active Cooler
//   63.5 × 42.5 × 13.7 (xemstudio.com/objects/raspberry-pi-5-active-cooler).
// - Raspberry Pi 4B: same outline and holes (Pi 4 mechanical drawing), ports ≈.
// - Raspberry Pi Zero 2 W: 65 × 30, holes 58 × 23 at 3.5 (Pi drawing,
//   xemstudio.com/objects/raspberry-pi-zero-2-w).
// - Jetson Orin Nano Developer Kit: 100 × 79 carrier, 21 mm tall with module
//   and heatsink, 175 g (NVIDIA carrier board spec SP-11324-001); hole
//   positions are only in NVIDIA's STEP (developer login), so none here.
// - ESP32-S3-DevKitC-1 v1.1: PCB 62.87 × 25.4, module overhang to 69.14, no
//   holes (Espressif DXF via xemstudio.com/objects/esp32-s3-devkitc-1).
// - Camera Module 3 / Wide: 25 × 24, 4 × Ø2.2 on 21 × 12.5, 11.5 / 12.4 mm
//   tall, 4 g (Raspberry Pi product brief and mechanical drawings).
// - Global Shutter Camera: 38 × 38 × 19.8 excluding lens, 34 g (Pi camera
//   hardware docs); holes 30 × 30 M2.5 ≈ (HQ camera pattern).
// - Arducam 12MP IMX708 USB UVC: 38 × 38 adapter, holes 34 × 34 (also
//   28 × 28), USB 2.0, 1.75 W max (Arducam B0433/B0474 datasheets, thepihut).
// - Luxonis OAK-D Lite: 91 × 28 × 17.5, 61 g, 2 × M4 75 apart on the back
//   18.5 above the bottom, 1/4-20 underneath (Luxonis datasheet,
//   xemstudio.com/objects/luxonis-oak-d-lite).
// - Intel RealSense D405: 42 × 42 × 23, 60 g, 1/4-20 + 2 × M3 (realsenseai.com);
//   M3 spacing 20 mm ≈ (bowenzhu.mit.edu/projects/rebot-b601-rs/d405).
// - Intel RealSense D435/D435i: 90 × 25 × 25, 72 g, 2 × M3 45 apart on the
//   back (D400 datasheet Table 2-3, xemstudio.com/objects/intel-realsense-d435).
// - Adafruit BNO085 (4754) 25.6 × 22.7 × 4.6, 2.5 g; ICM-20948 (4554)
//   25.7 × 17.7 × 4.6; ISM330DHCX (4502) 25.4 × 17.8 ≈ (adafruit.com product
//   pages); holes Ø2.5 at 2.54 from the corners ≈ (Adafruit house style).
// - GY-521 MPU-6050: 21.2 × 16.4 × 3.3 (protosupplies, 99tech); 2 × Ø3 holes ≈.
// - IMU chip LCSC numbers: checked with find_parts (JLCPCB library), Dec 2026.

import type { StdPartKind } from './doc'
import type { StdConnector, StdSpec } from './stdparts'

type V3 = [number, number, number]
type ModuleKind = Extract<StdPartKind, 'sbc' | 'camera_module' | 'imu'>

/** A component envelope in board-corner coordinates: x/y from the board's (0, 0) corner, z from the board underside. */
export interface ModuleBox {
  name: string
  x: [number, number]
  y: [number, number]
  z: [number, number]
  round?: boolean
}

/** A port / feature as a connector, board-corner coordinates. */
export interface ModulePort {
  name: string
  at: V3
  dir: V3
  note: string
}

export interface ModuleData {
  kind: ModuleKind
  maker: string
  model: string
  /** Board (or body) length along X, width along Y, thickness (cased cameras: the whole body). */
  L: number
  W: number
  t: number
  /** Through holes in the board (board-corner coordinates). */
  holes: { x: number; y: number; d: number; screw: string }[]
  /** Threaded mounts in a cased camera's back (z = 0) or underside (-Y). */
  mounts?: { name: string; at: V3; dir: V3; thread: string; depth: number }[]
  boxes: ModuleBox[]
  ports: ModulePort[]
  mass: number
  specs: Record<string, unknown>
  note: string
}

const UP: V3 = [0, 0, 1]
const DOWN: V3 = [0, 0, -1]
const PX: V3 = [1, 0, 0]
const NX: V3 = [-1, 0, 0]
const PY: V3 = [0, 1, 0]
const NY: V3 = [0, -1, 0]

const piHoles = (d = 2.7) => [
  { x: 3.5, y: 3.5, d, screw: 'M2.5' },
  { x: 61.5, y: 3.5, d, screw: 'M2.5' },
  { x: 3.5, y: 52.5, d, screw: 'M2.5' },
  { x: 61.5, y: 52.5, d, screw: 'M2.5' },
]

const T_PI = 1.4

const pi5Boxes = (): ModuleBox[] => [
  { name: 'usb', x: [71.4, 88.9], y: [22.3, 54.66], z: [0, T_PI + 16.78] },
  { name: 'ethernet', x: [66.5, 88], y: [2.25, 18.15], z: [0, T_PI + 13.7] },
  { name: 'usb_c', x: [6.73, 15.67], y: [-1.2, 6.3], z: [T_PI, T_PI + 3.16] },
  { name: 'hdmi0', x: [22.55, 29.05], y: [-0.55, 7], z: [T_PI, T_PI + 2.97] },
  { name: 'hdmi1', x: [35.95, 42.45], y: [-0.55, 7], z: [T_PI, T_PI + 2.97] },
  { name: 'gpio', x: [7.1, 57.9], y: [50, 55.1], z: [T_PI, T_PI + 8.5] },
]

const pi5Ports = (): ModulePort[] => [
  { name: 'usb3', at: [88.9, 29.7, T_PI + 8], dir: PX, note: 'USB 3.0 pair (blue), stacked, mouth on the short edge; 3.9 mm past the board edge' },
  { name: 'usb2', at: [88.9, 47.3, T_PI + 8], dir: PX, note: 'USB 2.0 pair, stacked, next to the GPIO side' },
  { name: 'ethernet', at: [88, 10.2, T_PI + 6.8], dir: PX, note: 'Gigabit Ethernet RJ45, 3 mm past the edge' },
  { name: 'usb_c_power', at: [11.2, -1.2, T_PI + 1.6], dir: NY, note: 'USB-C power in: 5 V 5 A (27 W PSU) for full USB current, 5 V 3 A limits USB to 600 mA' },
  { name: 'hdmi0', at: [25.8, -0.55, T_PI + 1.5], dir: NY, note: 'micro-HDMI 0' },
  { name: 'hdmi1', at: [39.2, -0.55, T_PI + 1.5], dir: NY, note: 'micro-HDMI 1' },
  { name: 'cam_disp_0', at: [58, 6, T_PI + 1.2], dir: UP, note: '≈ position: 22-pin 0.5 mm MIPI CSI/DSI FFC (Pi 5 needs a 22-to-15 cable for 15-pin cameras); the ribbon leaves upward' },
  { name: 'cam_disp_1', at: [48.5, 6, T_PI + 1.2], dir: UP, note: '≈ position: second 22-pin MIPI CSI/DSI FFC' },
  { name: 'pcie', at: [0.5, 28, T_PI + 1], dir: NX, note: '≈ position: 16-pin PCIe 2.0 ×1 FFC (M.2 HAT+) on the short edge opposite USB' },
  { name: 'fan', at: [67, 50, T_PI + 2], dir: UP, note: '≈ position: 4-pin JST-SH fan header (Active Cooler)' },
  { name: 'gpio', at: [32.5, 52.5, T_PI + 8.5], dir: UP, note: '40-pin header (2 × 20, 2.54 mm) top, centered between the holes; HATs plug here' },
  { name: 'soc', at: [32.5, 28, T_PI + 1.5], dir: UP, note: '≈ BCM2712 SoC: the hot spot; Active Cooler or a heatsink sits here' },
]

/** Catalogue (sources at the top of the file). */
export const MODULES: Record<string, ModuleData> = {
  RPi5: {
    kind: 'sbc',
    maker: 'Raspberry Pi',
    model: 'Raspberry Pi 5',
    L: 85,
    W: 56,
    t: T_PI,
    holes: piHoles(),
    boxes: pi5Boxes(),
    ports: pi5Ports(),
    mass: 46,
    specs: {
      cpu: 'BCM2712, 4 × Cortex-A76 2.4 GHz',
      power_in: '5 V 5 A USB-C (USB-PD); 5 V 3 A works with USB limited to 600 mA',
      power_w: '≈ 3 W idle, ≈ 8-12 W full load without USB loads; plan 25 W with cameras/USB',
      camera: '2 × 4-lane MIPI CSI/DSI (22-pin 0.5 mm FFC)',
      usb: '2 × USB 3.0, 2 × USB 2.0',
      thermal: 'throttles at 85 °C: needs the Active Cooler or a heatsink + airflow under sustained load',
      mass_note: '≈ 46 g bare board',
    },
    note: 'Hole pattern 58 × 49, M2.5 (same as Pi 4/3); USB/Ethernet overhang the edge by 3-3.9 mm; size the case to the connector envelope.',
  },
  'RPi5+ActiveCooler': {
    kind: 'sbc',
    maker: 'Raspberry Pi',
    model: 'Raspberry Pi 5 with Active Cooler',
    L: 85,
    W: 56,
    t: T_PI,
    holes: piHoles(),
    boxes: [...pi5Boxes(), { name: 'active_cooler', x: [3.5 + 29 - 31.75, 3.5 + 29 + 31.75], y: [28 - 21.25, 28 + 21.25], z: [T_PI, T_PI + 13.7] }],
    ports: [...pi5Ports(), { name: 'cooler_top', at: [32.5, 28, T_PI + 13.7], dir: UP, note: 'top of the Active Cooler (fan intake): leave ≥ 5 mm open above, exhaust leaves the fin sides' }],
    mass: 46 + 26,
    specs: { cooler: '63.5 × 42.5 × 13.7 mm above the board, push pins in two of the mounting area holes, 30 mm blower; ≈ 26 g', see: 'RPi5' },
    note: 'Pi 5 plus the official Active Cooler (footprint position ≈ centered on the hole pattern). HATs need 16 mm spacers over it.',
  },
  RPi4B: {
    kind: 'sbc',
    maker: 'Raspberry Pi',
    model: 'Raspberry Pi 4 Model B',
    L: 85,
    W: 56,
    t: T_PI,
    holes: piHoles(),
    boxes: [
      { name: 'usb', x: [70.5, 87.5], y: [2, 37], z: [0, T_PI + 16] },
      { name: 'ethernet', x: [66, 87.5], y: [38, 54], z: [0, T_PI + 13.5] },
      { name: 'usb_c', x: [7.2, 15.2], y: [-1.2, 6.3], z: [T_PI, T_PI + 3.2] },
      { name: 'hdmi', x: [22.5, 43], y: [-0.5, 7], z: [T_PI, T_PI + 3] },
      { name: 'gpio', x: [7.1, 57.9], y: [50, 55.1], z: [T_PI, T_PI + 8.5] },
    ],
    ports: [
      { name: 'usb3', at: [87.5, 27, T_PI + 8], dir: PX, note: '≈ USB 3.0 pair (middle)' },
      { name: 'usb2', at: [87.5, 9, T_PI + 8], dir: PX, note: '≈ USB 2.0 pair (edge)' },
      { name: 'ethernet', at: [87.5, 45.75, T_PI + 6.8], dir: PX, note: '≈ RJ45 on the GPIO side (opposite to the Pi 5)' },
      { name: 'usb_c_power', at: [11.2, -1.2, T_PI + 1.6], dir: NY, note: 'USB-C power in 5 V 3 A' },
      { name: 'hdmi0', at: [26, -0.5, T_PI + 1.5], dir: NY, note: 'micro-HDMI 0' },
      { name: 'hdmi1', at: [39.5, -0.5, T_PI + 1.5], dir: NY, note: 'micro-HDMI 1' },
      { name: 'csi', at: [45, 11.5, T_PI + 2.5], dir: UP, note: '≈ 15-pin 1 mm CSI camera FFC (between HDMI and audio)' },
      { name: 'dsi', at: [3.5, 28, T_PI + 2.5], dir: UP, note: '≈ 15-pin DSI display FFC' },
      { name: 'gpio', at: [32.5, 52.5, T_PI + 8.5], dir: UP, note: '40-pin header' },
    ],
    mass: 46,
    specs: { cpu: 'BCM2711, 4 × Cortex-A72 1.8 GHz', power_in: '5 V 3 A USB-C', power_w: '≈ 3 W idle, ≈ 6.5 W full load', camera: '1 × 2-lane CSI (15-pin 1 mm)' },
    note: 'Same outline and holes as the Pi 5, but USB and Ethernet are swapped: Pi 4 cases do not fit a Pi 5. Port positions ≈.',
  },
  RPiZero2W: {
    kind: 'sbc',
    maker: 'Raspberry Pi',
    model: 'Raspberry Pi Zero 2 W',
    L: 65,
    W: 30,
    t: 1.2,
    holes: [
      { x: 3.5, y: 3.5, d: 2.75, screw: 'M2.5' },
      { x: 61.5, y: 3.5, d: 2.75, screw: 'M2.5' },
      { x: 3.5, y: 26.5, d: 2.75, screw: 'M2.5' },
      { x: 61.5, y: 26.5, d: 2.75, screw: 'M2.5' },
    ],
    boxes: [
      { name: 'mini_hdmi', x: [8.8, 20], y: [-0.5, 7.5], z: [1.2, 4.5] },
      { name: 'usb_data', x: [37.4, 45.4], y: [-0.5, 5], z: [1.2, 4] },
      { name: 'usb_power', x: [50, 58], y: [-0.5, 5], z: [1.2, 4] },
      { name: 'csi', x: [62, 65.5], y: [9, 21], z: [1.2, 2.6] },
    ],
    ports: [
      { name: 'mini_hdmi', at: [12.4, -0.5, 2.8], dir: NY, note: 'mini-HDMI' },
      { name: 'usb_data', at: [41.4, -0.5, 2.6], dir: NY, note: 'micro-USB OTG (data)' },
      { name: 'usb_power', at: [54, -0.5, 2.6], dir: NY, note: 'micro-USB power in 5 V 2.5 A' },
      { name: 'csi', at: [65.5, 15, 1.9], dir: PX, note: '22-pin 0.5 mm CSI FFC on the short edge (Zero cable)' },
      { name: 'gpio', at: [32.5, 26.5, 1.2], dir: UP, note: '40-pin header footprint (unpopulated)' },
    ],
    mass: 10,
    specs: { cpu: 'RP3A0, 4 × Cortex-A53 1 GHz, 512 MB', power_in: '5 V 2.5 A micro-USB', power_w: '≈ 0.6 W idle, ≈ 3 W load' },
    note: 'Port positions ≈ (from the Zero drawing: mini-HDMI 12.4, USB 41.4 and 54 from the left).',
  },
  JetsonOrinNanoDevKit: {
    kind: 'sbc',
    maker: 'NVIDIA',
    model: 'Jetson Orin Nano Developer Kit',
    L: 100,
    W: 79,
    t: 1.57,
    holes: [],
    boxes: [
      { name: 'module_heatsink', x: [20, 90], y: [20, 70], z: [1.57, 21] },
      { name: 'ports', x: [0, 18], y: [5, 74], z: [1.57, 16.7] },
    ],
    ports: [
      { name: 'io_edge', at: [0, 39.5, 9], dir: NX, note: '≈ USB 3.2 ×4, DisplayPort, RJ45 and the DC jack along one edge' },
      { name: 'dc_jack', at: [0, 70, 6], dir: NX, note: '≈ 5.5 × 2.5 mm DC jack, 19 V (7-25 W modes)' },
      { name: 'csi', at: [95, 39.5, 3], dir: UP, note: '≈ 2 × 22-pin MIPI CSI FFC' },
      { name: 'fan_top', at: [55, 45, 21], dir: UP, note: 'heatsink fan, keep open' },
    ],
    mass: 175,
    specs: { compute: '≈ 40-67 TOPS (Super firmware)', power_in: '9-19 V barrel, 19 V PSU', power_w: '7 / 15 / 25 W modes', camera: '2 × MIPI CSI-2 22-pin' },
    note: 'Envelope only: hole positions are in NVIDIA\'s STEP (developer login); mount by its plastic base or measure the board. Port positions ≈.',
  },
  'ESP32-S3-DevKitC-1': {
    kind: 'sbc',
    maker: 'Espressif',
    model: 'ESP32-S3-DevKitC-1 v1.1',
    L: 62.87,
    W: 25.4,
    t: 1.6,
    holes: [],
    boxes: [
      { name: 'module', x: [43.64, 69.14], y: [3.75 - 0.05, 21.75], z: [1.6, 4.7] },
      { name: 'usb_c_left', x: [1.03, 6.3], y: [1.9, 10.1], z: [1.6, 4.8] },
      { name: 'usb_c_right', x: [1.03, 6.3], y: [15.3, 23.5], z: [1.6, 4.8] },
      { name: 'headers', x: [4.57, 60.45], y: [0, 25.4], z: [-6, 0] },
    ],
    ports: [
      { name: 'usb_uart', at: [1.03, 6, 3.2], dir: NX, note: 'USB-C (UART bridge)' },
      { name: 'usb_otg', at: [1.03, 19.4, 3.2], dir: NX, note: 'USB-C (native USB OTG)' },
      { name: 'antenna', at: [69.14, 12.7, 3], dir: PX, note: 'PCB antenna overhangs 6.27 mm: keep metal and carbon fiber ≥ 15 mm away' },
    ],
    mass: 8,
    specs: { power_in: '5 V USB, ≈ 0.1-0.5 A (Wi-Fi peaks)', io: '2 × 22 header rows, 2.54 mm' },
    note: 'No mounting holes: held by its header rows (pins 6 mm below) in a socket strip or clamp. Here X runs from the USB end to the antenna end.',
  },

  // ── Cameras (optical axis +Z) ──
  PiCam3: {
    kind: 'camera_module',
    maker: 'Raspberry Pi',
    model: 'Camera Module 3 (IMX708, autofocus)',
    L: 25,
    W: 24,
    t: 1,
    holes: [
      { x: 2, y: 9.5, d: 2.2, screw: 'M2' },
      { x: 23, y: 9.5, d: 2.2, screw: 'M2' },
      { x: 2, y: 22, d: 2.2, screw: 'M2' },
      { x: 23, y: 22, d: 2.2, screw: 'M2' },
    ],
    boxes: [
      { name: 'lens', x: [12.5 - 4.25, 12.5 + 4.25], y: [14.54 - 4.25, 14.54 + 4.25], z: [1, 9.1] },
      { name: 'ffc_socket', x: [3.5, 21.5], y: [0, 5.5], z: [-2.4, 0] },
    ],
    ports: [
      { name: 'lens', at: [12.5, 14.54, 9.1], dir: UP, note: 'lens front on the optical axis (66° HFOV); the case window clears ⌀ ≥ 7 mm plus the field cone' },
      { name: 'ffc', at: [12.5, 0, -1.2], dir: NY, note: '15-pin 1 mm FFC leaves this edge: give it a slot and a bend radius ≥ 3 mm; ≤ 0.5-1 m length' },
      { name: 'front', at: [12.5, 12, 1], dir: UP, note: 'PCB front face (screw the board from here against a frame)' },
    ],
    mass: 4,
    specs: { sensor: 'Sony IMX708 12 MP', hfov_deg: 66, interface: 'MIPI CSI-2 2-lane, 15-pin 1 mm FFC (22-pin cable for Pi 5)', power_w: '≈ 0.3 W', focus: 'autofocus 10 cm-∞' },
    note: 'Holes 21 × 12.5 Ø2.2 (M2), same as Camera Module 2. Total 11.5 mm with the socket behind the PCB. CSI ribbons do not go through slip rings and do not like flexing joints: for a wrist camera use a USB camera or route the FFC along the link with a strain relief.',
  },
  PiCam3Wide: {
    kind: 'camera_module',
    maker: 'Raspberry Pi',
    model: 'Camera Module 3 Wide (IMX708, 120° DFOV)',
    L: 25,
    W: 24,
    t: 1,
    holes: [
      { x: 2, y: 9.5, d: 2.2, screw: 'M2' },
      { x: 23, y: 9.5, d: 2.2, screw: 'M2' },
      { x: 2, y: 22, d: 2.2, screw: 'M2' },
      { x: 23, y: 22, d: 2.2, screw: 'M2' },
    ],
    boxes: [
      { name: 'lens', x: [12.5 - 4.75, 12.5 + 4.75], y: [14.54 - 4.75, 14.54 + 4.75], z: [1, 10] },
      { name: 'ffc_socket', x: [3.5, 21.5], y: [0, 5.5], z: [-2.4, 0] },
    ],
    ports: [
      { name: 'lens', at: [12.5, 14.54, 10], dir: UP, note: 'lens front (102° HFOV): the window must clear a wide cone, keep the gripper fingers out of it or accept them in view' },
      { name: 'ffc', at: [12.5, 0, -1.2], dir: NY, note: '15-pin 1 mm FFC edge' },
      { name: 'front', at: [12.5, 12, 1], dir: UP, note: 'PCB front face' },
    ],
    mass: 4,
    specs: { sensor: 'Sony IMX708 12 MP', hfov_deg: 102, interface: 'MIPI CSI-2, 15-pin FFC', focus: 'autofocus 5 cm-∞' },
    note: '12.4 mm tall in total; lens position ≈ as the standard module.',
  },
  PiGlobalShutter: {
    kind: 'camera_module',
    maker: 'Raspberry Pi',
    model: 'Global Shutter Camera (IMX296, C/CS mount)',
    L: 38,
    W: 38,
    t: 1.6,
    holes: [
      { x: 4, y: 4, d: 2.7, screw: 'M2.5' },
      { x: 34, y: 4, d: 2.7, screw: 'M2.5' },
      { x: 4, y: 34, d: 2.7, screw: 'M2.5' },
      { x: 34, y: 34, d: 2.7, screw: 'M2.5' },
    ],
    boxes: [{ name: 'lens_mount', x: [19 - 15, 19 + 15], y: [19 - 15, 19 + 15], z: [1.6, 19.8], round: true }],
    ports: [
      { name: 'lens', at: [19, 19, 19.8], dir: UP, note: 'C/CS lens mount face (lens not included: add its length; a 6 mm CS lens ≈ 30 mm)' },
      { name: 'ffc', at: [19, 0, 0.8], dir: NY, note: '≈ 15-pin CSI FFC edge' },
      { name: 'tripod', at: [19, 19, 10], dir: NY, note: '≈ 1/4-20 tripod mount on the mount ring' },
    ],
    mass: 34,
    specs: { sensor: 'Sony IMX296 1.58 MP global shutter (no motion blur / rolling-shutter skew on a moving arm)', interface: 'MIPI CSI-2 15-pin', power_w: '≈ 0.5 W' },
    note: 'Holes 30 × 30 M2.5 ≈ (HQ camera pattern). 19.8 mm without lens, 29.5 with adaptor and cap.',
  },
  'Arducam-IMX708-UVC': {
    kind: 'camera_module',
    maker: 'Arducam',
    model: '12MP IMX708 USB UVC camera (fixed focus)',
    L: 38,
    W: 38,
    t: 1.6,
    holes: [
      { x: 2, y: 2, d: 2.2, screw: 'M2' },
      { x: 36, y: 2, d: 2.2, screw: 'M2' },
      { x: 2, y: 36, d: 2.2, screw: 'M2' },
      { x: 36, y: 36, d: 2.2, screw: 'M2' },
    ],
    boxes: [
      { name: 'lens', x: [19 - 6, 19 + 6], y: [19 - 6, 19 + 6], z: [1.6, 13] },
      { name: 'usb_socket', x: [14, 24], y: [0, 6], z: [-3.5, 0] },
    ],
    ports: [
      { name: 'lens', at: [19, 19, 13], dir: UP, note: '≈ lens front (lens height varies by option)' },
      { name: 'usb', at: [19, 0, -1.8], dir: NY, note: 'USB 2.0 (UVC, driverless on Linux): one thin cable, fine through a flexing wrist with a service loop' },
    ],
    mass: 12,
    specs: { sensor: 'Sony IMX708 12 MP', interface: 'USB 2.0 UVC (MJPEG 1080p30 typical)', power_w: '1.75 W max', alt_holes: '28 × 28 also fits (inner pattern)' },
    note: 'Board 38 × 38, holes 34 × 34 (and 28 × 28); lens block and mass ≈. USB is the easy wrist camera for LeRobot (opencv / v4l2).',
  },
  'OAK-D-Lite': {
    kind: 'camera_module',
    maker: 'Luxonis',
    model: 'OAK-D Lite (stereo depth + 13 MP RGB + Myriad X)',
    L: 91,
    W: 28,
    t: 17.5,
    holes: [],
    mounts: [
      { name: 'mount_1', at: [45.5 - 37.5, 14 + 4.5, 0], dir: DOWN, thread: 'M4', depth: 6.5 },
      { name: 'mount_2', at: [45.5 + 37.5, 14 + 4.5, 0], dir: DOWN, thread: 'M4', depth: 6.5 },
      { name: 'tripod', at: [45.5, 0, 8.75], dir: NY, thread: '1/4-20 UNC', depth: 6 },
    ],
    boxes: [],
    ports: [
      { name: 'lens', at: [45.5, 14, 17.5], dir: UP, note: 'front glass center: color camera between the stereo pair, 75 mm baseline' },
      { name: 'usb_c', at: [91, 14, 8.75], dir: PX, note: '≈ USB-C (USB 3 / 2) on an end' },
    ],
    mass: 61,
    specs: { depth: 'stereo 2 × OV7251, 75 mm baseline, ≈ 0.2-19 m', rgb: 'IMX214 13 MP', ai: 'Myriad X 4 TOPS on board', power_w: '≈ 2.5-5 W (USB 5 V 0.9 A; use a powered port or Y-cable on a Pi)', interface: 'USB-C' },
    note: 'Here the front glass faces +Z and the back with 2 × M4 (VESA 75 spacing, 6.5 deep) lies on z = 0; X = 91 mm length, Y = 28 mm height. Good fixed scene camera with depth.',
  },
  D405: {
    kind: 'camera_module',
    maker: 'Intel RealSense',
    model: 'RealSense D405 (short-range stereo depth, 7-50 cm)',
    L: 42,
    W: 42,
    t: 23,
    holes: [],
    mounts: [
      { name: 'mount_1', at: [21 - 10, 21, 0], dir: DOWN, thread: 'M3', depth: 4 },
      { name: 'mount_2', at: [21 + 10, 21, 0], dir: DOWN, thread: 'M3', depth: 4 },
      { name: 'tripod', at: [21, 0, 11.5], dir: NY, thread: '1/4-20 UNC', depth: 5 },
    ],
    boxes: [],
    ports: [
      { name: 'lens', at: [21, 21, 23], dir: UP, note: 'front glass center: 18 mm stereo baseline, RGB from the left imager; ideal 7-50 cm: made for wrist cameras' },
      { name: 'usb_c', at: [21, 42, 11.5], dir: PY, note: '≈ USB-C (USB 3.1 Gen 1): use a right-angle cable with strain relief at the wrist' },
    ],
    mass: 60,
    specs: { depth: 'passive stereo, 18 mm baseline, 7-50 cm, sub-mm at close range', fov_deg: '87 × 58', interface: 'USB-C 3.1', power_w: '≈ 1.5-2 W' },
    note: 'M3 spacing 20 mm and thread depth ≈ (verify with the D400 datasheet); torque the M3 to ≈ 0.4 N·m. The standard RGB-D wrist camera.',
  },
  D435: {
    kind: 'camera_module',
    maker: 'Intel RealSense',
    model: 'RealSense D435 / D435i (stereo depth, 0.3-3 m; i = with IMU)',
    L: 90,
    W: 25,
    t: 25,
    holes: [],
    mounts: [
      { name: 'mount_1', at: [45 - 22.5, 12.5, 0], dir: DOWN, thread: 'M3', depth: 3 },
      { name: 'mount_2', at: [45 + 22.5, 12.5, 0], dir: DOWN, thread: 'M3', depth: 3 },
      { name: 'tripod', at: [45, 0, 12.5], dir: NY, thread: '1/4-20 UNC', depth: 5 },
    ],
    boxes: [],
    ports: [
      { name: 'lens', at: [45, 12.5, 25], dir: UP, note: 'front glass center; depth origin is the left imager, 17.5 mm left of center; 50 mm baseline' },
      { name: 'usb_c', at: [90, 12.5, 12.5], dir: PX, note: '≈ USB-C 3.1 Gen 1 on an end' },
    ],
    mass: 72,
    specs: { depth: 'active IR stereo, 50 mm baseline, ≈ 0.3-3 m', fov_deg: '87 × 58 depth, 69 × 42 RGB', interface: 'USB-C 3.1', power_w: '≈ 2-3.5 W', imu: 'D435i: BMI055' },
    note: 'Back M3 holes 45 mm apart, max 3 mm screw insertion. Round ends not modelled. Too long-range for a wrist; a good scene camera.',
  },

  // ── IMU breakouts (axes as printed on the silkscreen; ≈ along board X/Y) ──
  'Adafruit-BNO085': {
    kind: 'imu',
    maker: 'Adafruit (4754)',
    model: 'BNO085 9-DoF fusion breakout',
    L: 25.6,
    W: 22.7,
    t: 1.6,
    holes: [
      { x: 2.54, y: 2.54, d: 2.5, screw: 'M2.5' },
      { x: 23.06, y: 2.54, d: 2.5, screw: 'M2.5' },
      { x: 2.54, y: 20.16, d: 2.5, screw: 'M2.5' },
      { x: 23.06, y: 20.16, d: 2.5, screw: 'M2.5' },
    ],
    boxes: [
      { name: 'chip', x: [12.8 - 2.6, 12.8 + 2.6], y: [11.35 - 1.9, 11.35 + 1.9], z: [1.6, 2.7] },
      { name: 'stemma_qt', x: [0, 4], y: [8, 14.7], z: [1.6, 4.6] },
      { name: 'stemma_qt_2', x: [21.6, 25.6], y: [8, 14.7], z: [1.6, 4.6] },
    ],
    ports: [
      { name: 'sensor', at: [12.8, 11.35, 1.6], dir: UP, note: 'chip center: the sensing point; align its X/Y (silkscreen) with the body axes' },
      { name: 'stemma_qt', at: [0, 11.35, 3], dir: NX, note: 'STEMMA QT / Qwiic I2C (JST-SH 4-pin)' },
    ],
    mass: 2.5,
    specs: { chip: 'CEVA/Hillcrest BNO085 (on-chip fusion: quaternions, game rotation vector)', lcsc_chip: 'C5189642', bus: 'I2C (SHTP, clock stretching: Pi I2C may need 100-400 kHz tuning), SPI, UART-RVC', volts: '3-5 V (regulator on board)', rate_hz: 'up to 400 (rotation vector)' },
    note: 'Holes ≈ (4 × Ø2.5 at 2.54 from the corners, Adafruit style; check the fab print). The easy IMU: fusion done on chip.',
  },
  'Adafruit-ICM-20948': {
    kind: 'imu',
    maker: 'Adafruit (4554)',
    model: 'ICM-20948 9-DoF breakout',
    L: 25.7,
    W: 17.7,
    t: 1.6,
    holes: [
      { x: 2.54, y: 2.54, d: 2.5, screw: 'M2.5' },
      { x: 23.16, y: 2.54, d: 2.5, screw: 'M2.5' },
      { x: 2.54, y: 15.16, d: 2.5, screw: 'M2.5' },
      { x: 23.16, y: 15.16, d: 2.5, screw: 'M2.5' },
    ],
    boxes: [
      { name: 'chip', x: [12.85 - 1.5, 12.85 + 1.5], y: [8.85 - 1.5, 8.85 + 1.5], z: [1.6, 2.6] },
      { name: 'stemma_qt', x: [0, 4], y: [5.5, 12.2], z: [1.6, 4.6] },
    ],
    ports: [
      { name: 'sensor', at: [12.85, 8.85, 1.6], dir: UP, note: 'chip center' },
      { name: 'stemma_qt', at: [0, 8.85, 3], dir: NX, note: 'STEMMA QT I2C' },
    ],
    mass: 2,
    specs: { chip: 'TDK ICM-20948 (accel, gyro, AK09916 magnetometer, DMP)', lcsc_chip: 'C726001', bus: 'I2C 400 kHz / SPI 7 MHz', volts: '3-5 V' },
    note: 'Holes ≈ (Adafruit style); mass ≈.',
  },
  'Adafruit-ISM330DHCX': {
    kind: 'imu',
    maker: 'Adafruit (4502)',
    model: 'ISM330DHCX 6-DoF industrial IMU breakout',
    L: 25.4,
    W: 17.8,
    t: 1.6,
    holes: [
      { x: 2.54, y: 2.54, d: 2.5, screw: 'M2.5' },
      { x: 22.86, y: 2.54, d: 2.5, screw: 'M2.5' },
      { x: 2.54, y: 15.26, d: 2.5, screw: 'M2.5' },
      { x: 22.86, y: 15.26, d: 2.5, screw: 'M2.5' },
    ],
    boxes: [
      { name: 'chip', x: [12.7 - 1.5, 12.7 + 1.5], y: [8.9 - 1.25, 8.9 + 1.25], z: [1.6, 2.5] },
      { name: 'stemma_qt', x: [0, 4], y: [5.55, 12.25], z: [1.6, 4.6] },
    ],
    ports: [
      { name: 'sensor', at: [12.7, 8.9, 1.6], dir: UP, note: 'chip center' },
      { name: 'stemma_qt', at: [0, 8.9, 3], dir: NX, note: 'STEMMA QT I2C' },
    ],
    mass: 2,
    specs: { chip: 'ST ISM330DHCX (low-noise gyro, -40..105 °C, machine-learning core)', lcsc_chip: 'C2655101', bus: 'I2C / SPI 10 MHz', volts: '3-5 V' },
    note: 'Size and holes ≈ (Adafruit 1.0 × 0.7 in board).',
  },
  'GY-521': {
    kind: 'imu',
    maker: 'generic',
    model: 'GY-521 MPU-6050 6-DoF module',
    L: 21.2,
    W: 16.4,
    t: 1.6,
    holes: [
      { x: 3, y: 13.4, d: 3, screw: 'M2.5' },
      { x: 18.2, y: 13.4, d: 3, screw: 'M2.5' },
    ],
    boxes: [
      { name: 'chip', x: [10.6 - 2, 10.6 + 2], y: [8 - 2, 8 + 2], z: [1.6, 2.5] },
      { name: 'header_pads', x: [0.5, 20.7], y: [0.5, 3], z: [1.6, 1.7] },
    ],
    ports: [
      { name: 'sensor', at: [10.6, 8, 1.6], dir: UP, note: 'chip center' },
      { name: 'header', at: [10.6, 0, 1.6], dir: NY, note: '8-pin 2.54 mm header edge (VCC GND SCL SDA XDA XCL AD0 INT)' },
    ],
    mass: 2,
    specs: { chip: 'TDK MPU-6050 (often clones)', lcsc_chip: 'C24112', bus: 'I2C 400 kHz', volts: '3.3-5 V (LDO on board)' },
    note: 'Cheap and noisy, end of life, many counterfeits; holes ≈ (two Ø3 holes on the edge opposite the header).',
  },
}

/** IMU chips for a custom PCB (LCSC numbers checked with find_parts). */
export const IMU_CHIPS: Record<string, { lcsc: string; package: string; note: string }> = {
  'ICM-42688-P': { lcsc: 'C1850418', package: 'LGA-14 3 × 2.5', note: 'low-noise 6-axis, SPI 24 MHz, the usual flight-controller / robot IMU' },
  BMI088: { lcsc: 'C194919', package: 'LGA-16 4.5 × 3', note: 'vibration-robust 6-axis (drones, legged robots); check stock' },
  BNO085: { lcsc: 'C5189642', package: 'LGA-28 5.2 × 3.8', note: '9-axis with on-chip fusion' },
  'ICM-20948': { lcsc: 'C726001', package: 'QFN-24 3 × 3', note: '9-axis with magnetometer' },
  ISM330DHCXTR: { lcsc: 'C2655101', package: 'LGA-14 2.5 × 3', note: 'industrial 6-axis' },
  LSM6DSOXTR: { lcsc: 'C481766', package: 'LGA-14 2.5 × 3', note: '6-axis with ML core' },
  'MPU-6050': { lcsc: 'C24112', package: 'QFN-24 4 × 4', note: 'legacy, not for new designs' },
}

export const MODULE_KINDS: ModuleKind[] = ['sbc', 'camera_module', 'imu']

export function moduleSizes(kind: ModuleKind): string[] {
  return Object.keys(MODULES).filter((k) => MODULES[k].kind === kind)
}

export function moduleKey(kind: ModuleKind, size: string): string | undefined {
  const t = size.trim().toLowerCase()
  return moduleSizes(kind).find((k) => k.toLowerCase() === t)
}

/** The resolved module in its natural frame (centered board, underside on z = 0). */
export function moduleSpec(kind: ModuleKind, size: string): StdSpec {
  const key = moduleKey(kind, size)
  if (!key) throw new Error(`unknown ${kind} "${size}"; sizes: ${moduleSizes(kind).join(', ')} (find_std_parts kind "${kind}")`)
  const m = MODULES[key]
  const cx = m.L / 2
  const cy = m.W / 2
  const at = (p: V3): V3 => [r3(p[0] - cx), r3(p[1] - cy), r3(p[2])]
  const connectors: StdConnector[] = [
    { name: 'bottom', origin: [0, 0, 0], z: DOWN, note: kind === 'camera_module' && m.mounts ? 'back face center, z out of it: fasten it onto a bracket' : 'underside center, z out of it' },
    { name: 'top', origin: [0, 0, m.t], z: UP, note: kind === 'camera_module' && m.mounts ? 'front face center (lens side)' : 'board top face center' },
    ...m.holes.map((h, i) => ({ name: `hole_${i + 1}`, origin: at([h.x, h.y, 0]), z: DOWN, radius: h.d / 2, note: `mounting hole Ø${h.d} (${h.screw}) at the underside, z down: fasten it onto a standoff "top" (concentric) or put a hole stack through it` })),
    ...(m.mounts ?? []).map((h) => ({ name: h.name, origin: at(h.at), z: h.dir, radius: threadR(h.thread), note: `${h.thread} threaded mount, ${h.depth} mm deep (screw engagement ≤ ${h.depth} mm), z out of the face` })),
    ...m.ports.map((p) => ({ name: p.name, origin: at(p.at), z: p.dir, note: p.note })),
  ]
  const H = Math.max(m.t, ...m.boxes.map((b) => b.z[1]))
  const lo = Math.min(0, ...m.boxes.map((b) => b.z[0]))
  return {
    kind,
    size: key,
    designation: `${m.maker} ${m.model} (${m.L} × ${m.W}${m.mounts ? ` × ${m.t}` : ''} mm)`,
    dims: { L: m.L, W: m.W, t: m.t, H: r3(H - lo), holes: m.holes.length, mass: m.mass },
    mass_g: m.mass,
    connectors,
    module: { maker: m.maker, model: m.model, ...m.specs, holes: m.holes.map((h) => `${h.screw} Ø${h.d} at [${r3(h.x - cx)}, ${r3(h.y - cy)}]`), ...(m.mounts ? { mounts: m.mounts.map((h) => `${h.name}: ${h.thread} × ${h.depth}`) } : {}), note: m.note },
  }
}

function threadR(t: string): number {
  if (t.startsWith('1/4')) return 3.175
  const d = Number(t.replace(/^M/, ''))
  return d > 0 ? d / 2 : 1.5
}

function r3(x: number): number {
  return Math.round(x * 1000) / 1000
}
