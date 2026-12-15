import { createTerrain } from './terrain.js';
import { createOldTrail, createTrail } from './trail.js';
import { approvedViews, buildLayoutSteps } from './layout.js';
import cathedral from '../scenes/cathedral.js';
import walk from '../scenes/walk.js';

export const SCENES = [cathedral, walk];

export function* layOutSteps({ seed = 1, density = 1, prepared } = {}) {
  const terrain = createTerrain(7);
  yield 'terrain';
  const oldTrail = createOldTrail(terrain.base);            // the loop of checkpoint 2, on the ground of checkpoint 2
  const trail = createTrail(terrain, oldTrail);             // the walk
  yield 'trail';
  yield* terrain.grow();                                    // (the ground's own mesh, which knows the trail's cut)
  // The records are transferable. Recreate the view test against this
  // page's own trail, since a function cannot cross a worker boundary.
  const layout = prepared?.layout || (yield* buildLayoutSteps({ trail, oldTrail, terrain, seed, density, scenes: SCENES }));
  if (prepared?.layout) layout.approved = approvedViews(trail, SCENES);
  return { terrain, trail, oldTrail, layout };
}
