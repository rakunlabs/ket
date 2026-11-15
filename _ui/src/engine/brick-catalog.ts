// Common LDraw parts by category, for find_bricks. Any official LDraw part
// number works in add_brick; these are the ones worth knowing first.

export interface CatalogPart {
  part: string
  title: string
  category: string
}

const RAW: Record<string, [string, string][]> = {
  brick: [
    ['3005', 'Brick 1 x 1'],
    ['3004', 'Brick 1 x 2'],
    ['3622', 'Brick 1 x 3'],
    ['3010', 'Brick 1 x 4'],
    ['3009', 'Brick 1 x 6'],
    ['3008', 'Brick 1 x 8'],
    ['3003', 'Brick 2 x 2'],
    ['3002', 'Brick 2 x 3'],
    ['3001', 'Brick 2 x 4'],
    ['3007', 'Brick 2 x 8'],
    ['3006', 'Brick 2 x 10'],
    ['3062b', 'Brick 1 x 1 Round with Hollow Stud'],
    ['87087', 'Brick 1 x 1 with Stud on 1 Side'],
    ['3040b', 'Slope Brick 45 2 x 1'],
    ['3039', 'Slope Brick 45 2 x 2'],
    ['3665a', 'Slope Brick 45 2 x 1 Inverted'],
    ['4286', 'Slope Brick 33 3 x 1'],
    ['3298', 'Slope Brick 33 3 x 2'],
    ['30413', 'Panel 1 x 4 x 1 with Rounded Corners'],
  ],
  plate: [
    ['3024', 'Plate 1 x 1'],
    ['6141', 'Plate 1 x 1 Round'],
    ['3023b', 'Plate 1 x 2'],
    ['3623', 'Plate 1 x 3'],
    ['3710', 'Plate 1 x 4'],
    ['3666', 'Plate 1 x 6'],
    ['3460', 'Plate 1 x 8'],
    ['3022', 'Plate 2 x 2'],
    ['3021', 'Plate 2 x 3'],
    ['3020', 'Plate 2 x 4'],
    ['3795', 'Plate 2 x 6'],
    ['3034', 'Plate 2 x 8'],
    ['3832', 'Plate 2 x 10'],
    ['3031', 'Plate 4 x 4'],
    ['3032', 'Plate 4 x 6'],
    ['3958', 'Plate 6 x 6'],
  ],
  tile: [
    ['3070b', 'Tile 1 x 1 with Groove'],
    ['3069b', 'Tile 1 x 2 with Groove'],
    ['2412b', 'Tile 1 x 2 Grille with Groove'],
    ['3068b', 'Tile 2 x 2 with Groove'],
    ['87079', 'Tile 2 x 4 with Groove'],
  ],
  technic_brick: [
    ['6541', 'Technic Brick 1 x 1 with Hole'],
    ['3700', 'Technic Brick 1 x 2 with Hole'],
    ['32064b', 'Technic Brick 1 x 2 with Reduced Axlehole'],
    ['3701', 'Technic Brick 1 x 4 with Holes'],
    ['3894', 'Technic Brick 1 x 6 with Holes'],
    ['3702', 'Technic Brick 1 x 8 with Holes'],
    ['3703', 'Technic Brick 1 x 16 with Holes'],
    ['32555', 'Technic Brick 5 x 5 Corner with Holes'],
  ],
  beam: [
    ['43857', 'Technic Beam 2'],
    ['60483', 'Technic Beam 2 Liftarm (axle hole and pin hole)'],
    ['32523', 'Technic Beam 3'],
    ['32316', 'Technic Beam 5'],
    ['32524', 'Technic Beam 7'],
    ['40490', 'Technic Beam 9'],
    ['32525', 'Technic Beam 11'],
    ['41239', 'Technic Beam 13'],
    ['32278', 'Technic Beam 15'],
    ['6632', 'Technic Beam 3 x 0.5 Liftarm (thin)'],
    ['32063', 'Technic Beam 6 x 0.5 (thin)'],
    ['32140', 'Technic Beam 2 x 4 Liftarm Bent 90 (L)'],
    ['32526', 'Technic Beam 3 x 5 Bent 90 (L)'],
    ['32271', 'Technic Beam 3 x 7 Liftarm Bent 53.13'],
    ['32348', 'Technic Beam 4 x 4 Liftarm Bent 53.13'],
    ['32056', 'Technic Beam 3 x 3 x 0.5 Liftarm Bent 90 (thin L)'],
    ['2905', 'Technic Beam 5 x 3 x 0.5 Liftarm Triangle'],
    ['99773', 'Technic Beam 5 x 3 x 0.5 Liftarm Triangle Type 2'],
    ['32009', 'Technic Beam 3 x 3.8 x 7 Liftarm Bent 45 Double'],
  ],
  pin: [
    ['3673', 'Technic Pin (no friction: turns freely)'],
    ['2780', 'Technic Pin with Friction (holds)'],
    ['6558', 'Technic Pin Long (3L) with Friction'],
    ['32054', 'Technic Pin Long with Stop Bush'],
    ['4274', 'Technic Pin 1/2'],
    ['32002', 'Technic Pin 3/4'],
    ['3749', 'Technic Axle Pin (axle one end, pin the other)'],
    ['43093', 'Technic Axle Pin with Friction'],
    ['18651', 'Technic Axle Pin Long with Friction with 2L Axle'],
  ],
  axle: [
    ['3704', 'Technic Axle 2'],
    ['32062', 'Technic Axle 2 Notched'],
    ['4519', 'Technic Axle 3'],
    ['3705', 'Technic Axle 4'],
    ['32073', 'Technic Axle 5'],
    ['3706', 'Technic Axle 6'],
    ['3707', 'Technic Axle 8'],
    ['55013', 'Technic Axle 8 with Stop'],
    ['3737', 'Technic Axle 10'],
    ['3708', 'Technic Axle 12'],
    ['3713', 'Technic Bush (holds an axle in place)'],
    ['32123a', 'Technic Bush 1/2 Smooth'],
  ],
  connector: [
    ['6536', 'Technic Cross Block 1 x 2 (Axle/Pin)'],
    ['32184', 'Technic Cross Block 1 x 3 (Axle/Pin/Axle)'],
    ['42003', 'Technic Cross Block 1 x 3 (Axle/Pin/Pin)'],
    ['32291', 'Technic Cross Block 2 x 2 (Axle/Twin Pin)'],
    ['41678', 'Technic Cross Block 2 x 2 Split (Axle/Twin Pin)'],
    ['32039', 'Technic Connector (Axle/Bush)'],
    ['32013', 'Technic Angle Connector #1'],
    ['32034', 'Technic Angle Connector #2 (180 degree)'],
    ['32014', 'Technic Angle Connector #6 (90 degree)'],
  ],
  wheel: [
    ['3482c01', 'Wheel 17.5 mm with axle hole and tyre (small)'],
    ['56145c01', 'Wheel 30 mm with 6 spokes and balloon tyre 43.2 x 26'],
    ['41896c01', 'Wheel 43 mm with 6 spokes, 3 pin holes and street tyre'],
    ['56908c01', 'Wheel 43 mm with 6 spokes, 6 pin holes and off-road tyre'],
    ['4185a', 'Technic Wedge Belt Wheel (pulley)'],
    ['2815', 'Technic Wedge Belt Wheel Tyre'],
  ],
  gear: [
    ['3647', 'Technic Gear 8 Tooth'],
    ['32270', 'Technic Gear 12 Tooth Double Bevel'],
    ['6589', 'Technic Gear 12 Tooth Bevel'],
    ['4019', 'Technic Gear 16 Tooth'],
    ['32269', 'Technic Gear 20 Tooth Double Bevel'],
    ['3648b', 'Technic Gear 24 Tooth'],
    ['3649', 'Technic Gear 40 Tooth'],
    ['4716', 'Technic Worm Gear'],
    ['3743', 'Technic Gear Rack 1 x 4'],
    ['6573', 'Technic Differential'],
  ],
  tread: [
    ['57519', 'Technic Sprocket Wheel 40.4 (tank drive wheel)'],
    ['32007', 'Technic Tread Sprocket Wheel'],
    ['57518', 'Technic Chain Tread 5 Wide (one link)'],
    ['3873', 'Technic Chain Tread 2.5 Wide (one link)'],
  ],
  steering: [
    ['32293', 'Technic Steering Link 9L'],
    ['6572', 'Technic Suspension Arm 2 x 4.8 with Towball'],
  ],
}

export const BRICK_CATALOG: CatalogPart[] = Object.entries(RAW).flatMap(([category, list]) => list.map(([part, title]) => ({ part, title, category })))

export const BRICK_CATEGORIES = Object.keys(RAW)

/** Parts whose title or category has every word of the query ("beam 7", "wheel", "axle pin"). */
export function searchCatalog(query: string, category?: string): CatalogPart[] {
  const words = query
    .toLowerCase()
    .split(/[\s,x×]+/)
    .filter(Boolean)
  return BRICK_CATALOG.filter((p) => (!category || p.category === category) && words.every((w) => p.part === w || `${p.title} ${p.category}`.toLowerCase().replace(/_/g, ' ').split(/[\s(),/]+/).some((t) => t === w || (w.length > 2 && t.startsWith(w)))))
}
