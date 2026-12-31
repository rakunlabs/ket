/** The classic dart from one A4 sheet, nose toward +Y, as commands: the example design and the origami tests use it. */
export const PAPER_PLANE: [string, unknown][] = [
  ['set_description', { description: 'Paper plane: the classic dart, folded from one A4 sheet. Press Tour to watch it fold step by step.' }],
  ['set_parameters', { parameters: [
    { name: 'paper_w', expr: 210, description: 'A4 width' },
    { name: 'paper_h', expr: 297, description: 'A4 height' },
    { name: 'keel', expr: 22, description: 'Depth of the body under the wings' },
  ] }],
  ['origami', {
    name: 'plane',
    paper: { w: 'paper_w', h: 'paper_h' },
    thickness: 0.3,
    color: '#e8503a',
    back: '#f4f1ea',
    folds: [
      { caption: 'Fold the sheet in half', line: [[0, 0], [0, 100]], flap: [50, 0] },
      { caption: 'Open it: the crease marks the middle', unfold: 1 },
      { caption: 'Fold both top corners to the middle', bring: [['paper_w/2', 'paper_h/2'], [0, 'paper_h/2 - paper_w/2']] },
      { bring: [['-paper_w/2', 'paper_h/2'], [0, 'paper_h/2 - paper_w/2']], with_previous: true },
      { caption: 'Fold the slanted edges to the middle', line: [[0, 'paper_h/2'], ['paper_h*tan(22.5)', '-paper_h/2']], flap: [60, 60] },
      { line: [[0, 'paper_h/2'], ['-paper_h*tan(22.5)', '-paper_h/2']], flap: [-60, 60], with_previous: true },
      { caption: 'Fold it in half, away from you', line: [[0, 0], [0, 100]], flap: [10, 0], direction: 'mountain' },
      { caption: 'Fold the first wing over', line: [['-keel', 0], ['-keel', 100]], flap: ['-keel - 10', -100], layers: 'top' },
      { caption: 'Fold the other wing behind', line: [['-keel', 0], ['-keel', 100]], flap: ['-keel - 10', -100], layers: 'bottom', direction: 'mountain' },
      { caption: 'Open both wings', unfold: 8, angle: 90 },
      { unfold: 9, angle: 90, with_previous: true },
      { caption: 'Turn it upright: ready to fly', turn: { axis: 'Y', angle: 90 } },
    ],
    tour: true,
  }],
]
