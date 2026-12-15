# Three.js r160

The site serves these files directly from the npm package `three@0.160.0`, under the included MIT license.

- `build/three.module.min.js` is copied here as `three.module.min.js`.
- `addons/` contains only the required files from `examples/jsm/`, with their directory structure preserved.

Both HTML import maps and the forest worker use this same local module. Worker dependencies use relative paths because module workers do not inherit the document's import map. Keep the core and add-ons on the same version when updating.
