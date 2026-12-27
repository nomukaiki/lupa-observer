// Draws where people clicked over a picture of the screen: one hue, darker for
// more. The picture under it is shown in grey, so that no colour of its own
// can be taken for clicks.

/** The parts the server counts clicks in: HEAT_COLUMNS and HEAT_ROWS in queries.ts. */
const COLUMNS = 200;
const ROWS = 2000;
/** The drawing is coarse and the browser smooths it. */
const WIDTH = 160;
/** How far a click warms: about a fingertip on a phone, and a button on a computer. */
const radius = (layout) => (layout === "desktop" ? 5 : 9);
const RAMP = [[253, 186, 140], [235, 90, 31], [128, 24, 4]];

/** A canvas to lay over a picture `ratio` times as tall as it is wide. */
export function heatmap(spots, ratio, layout) {
  const reach = radius(layout);
  const height = Math.max(1, Math.round(WIDTH * ratio));
  const canvas = document.createElement("canvas");
  canvas.className = "heat";
  canvas.width = WIDTH;
  canvas.height = height;

  const warmth = new Float32Array(WIDTH * height);
  for (const [column, row, clicks] of spots) {
    const x = ((column + 0.5) / COLUMNS) * WIDTH;
    const y = ((row + 0.5) / ROWS) * height;
    for (let py = Math.max(0, Math.floor(y - reach)); py <= Math.min(height - 1, y + reach); py++) {
      for (let px = Math.max(0, Math.floor(x - reach)); px <= Math.min(WIDTH - 1, x + reach); px++) {
        const away = ((px + 0.5 - x) ** 2 + (py + 0.5 - y) ** 2) / reach ** 2;
        if (away < 1) warmth[py * WIDTH + px] += clicks * (1 - away) ** 2;
      }
    }
  }
  const most = warmth.reduce((a, b) => Math.max(a, b), 0);
  if (most === 0) return canvas;

  const context = canvas.getContext("2d");
  const image = context.createImageData(WIDTH, height);
  warmth.forEach((value, i) => {
    if (value === 0) return;
    // The square root keeps the quieter places visible beside one busy button.
    const level = Math.sqrt(value / most);
    image.data.set([...color(level), 255 * Math.min(0.72, level * 1.4)], i * 4);
  });
  context.putImageData(image, 0, 0);
  return canvas;
}

function color(level) {
  const at = level * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(at));
  return RAMP[i].map((from, c) => from + (RAMP[i + 1][c] - from) * (at - i));
}

/** How many clicks were within that reach of a place given as parts of the width and height. */
export function clicksNear(spots, x, y, ratio, layout) {
  const reach = radius(layout) / WIDTH;
  return spots.reduce((sum, [column, row, clicks]) => {
    const dx = (column + 0.5) / COLUMNS - x;
    const dy = ((row + 0.5) / ROWS - y) * ratio;
    return dx * dx + dy * dy <= reach * reach ? sum + clicks : sum;
  }, 0);
}
