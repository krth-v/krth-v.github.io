// Workers cannot use the page's import map. Dependencies here import the
// same Three module by relative URL. No renderer or canvas is needed.
import { layOutSteps } from './world/site.js';
import { drainSteps } from './paint/brush.js';
import { SPECIES } from './life/species/index.js';
import { BEAST_BONES } from './life/beast.js';
import { buildPlate } from './life/plate.js';
import { plateColours } from './life/plateCoat.js';
import { buildFrog } from './life/frog.js';
import { frogColours } from './life/frogCoat.js';
import { buildSalamander } from './life/salamander.js';
import { salamanderColours } from './life/salamanderSkin.js';
import { batColours } from './life/batPaint.js';

const bones = Object.fromEntries(BEAST_BONES.map((name, i) => [name, i]));
const paint = {
  beast: sheet => plateColours(sheet, buildPlate(sheet, 0, bones)),
  frog: sheet => frogColours(sheet, buildFrog(sheet)),
  salamander: sheet => salamanderColours(sheet, buildSalamander(sheet)),
  bat: batColours,
};

self.onmessage = ({ data }) => {
  if (typeof data !== 'string') {
    const { layout } = drainSteps(layOutSteps(data));
    delete layout.approved;
    const arrays = [...Object.values(layout), ...Object.values(layout.crowns)].filter(ArrayBuffer.isView);
    self.postMessage({ layout }, arrays.map(array => array.buffer));
    return;
  }
  const key = data, sheet = SPECIES[key];
  const colours = paint[sheet.plan](sheet);
  const images = Array.isArray(colours) ? colours.map(c => c.data) : [colours];
  self.postMessage({ key, colours }, images.map(image => image.data.buffer));
};
