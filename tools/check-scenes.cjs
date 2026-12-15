// From the site root, serve the files with python3 -m http.server --bind 127.0.0.1 8000.
// In another terminal, with Node 22 and Chrome installed:
//   deps=$(mktemp -d)
//   npm install --prefix "$deps" playwright-core
//   NODE_PATH="$deps/node_modules" node tools/check-scenes.cjs
// Pass a different local site URL as the first argument. No screen captures.
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

const baseURL = process.argv[2] || 'http://127.0.0.1:8000/';
const errors = [];

async function visit(browser, tier, { block = false, workers = true } = {}) {
  const mobile = tier === 'low';
  const page = await browser.newPage({
    baseURL, viewport: mobile ? { width: 390, height: 844 } : { width: 1600, height: 900 },
    hasTouch: mobile, isMobile: mobile, deviceScaleFactor: mobile ? 2 : 1,
  });
  page.setDefaultTimeout(90000);
  page.on('pageerror', error => errors.push(error.message));
  if (block) await page.route('**/js/forest/index.js', route => route.abort());
  if (!workers) await page.route('**/assets/textures/*.webp', route => route.abort());

  // Inspect the first visible frame. Checking after the controls appear
  // would miss a window that was blank for the first several seconds.
  await page.addInitScript(({ tier, workers }) => {
    if (!location.pathname.endsWith('/desk.html')) return;
    window.__FORCE_TIER = tier;
    window.__FORCE_HOUR = tier === 'mid' ? 1 : 13;
    if (!workers) {
      // Exercise the main-thread, single-draw and PNG fallbacks together.
      window.Worker = undefined;
      const gl = WebGL2RenderingContext.prototype, get = gl.getExtension;
      gl.getExtension = function (name) {
        return name === 'WEBGL_multi_draw' ? null : get.call(this, name);
      };
    }
    const observer = new MutationObserver(() => {
      if (!document.querySelector('#loader.hide')) return;
      const outside = window.__outside;
      window.firstFrame = {
        ms: Math.round(performance.now()),
        room: !!(window.__sceneReady && window.__cabinLoaded && window.__booksReady &&
          window.__woodTexturesReady && window.__lampLoaded && window.__macbookLoaded),
        forest: !!(outside?.live && outside.show === 1 && outside.forest?.stats().calls > 0),
        error: window.__outsideError || document.querySelector('#fatal-detail').textContent,
      };
      observer.disconnect();
    });
    observer.observe(document, { subtree: true, attributes: true, attributeFilter: ['class'] });
  }, { tier, workers });

  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.locator('blockquote a[href="desk.html"]').click();
  await page.waitForFunction(() => !!window.firstFrame);
  const frame = await page.evaluate(() => window.firstFrame);
  assert.ok(frame.room, JSON.stringify(frame));
  assert.equal(frame.forest, !block, JSON.stringify(frame));
  console.log(tier, { workers, block, revealMs: frame.ms });

  if (block) {
    await page.locator('#trail-link').waitFor();
    assert.match(await page.locator('#trail-link').getAttribute('href'), /^forest\.html/);
  } else {
    assert.equal(frame.error, '');
    const button = name => page.locator('[data-outside="' + name + '"]');
    await button('look').click();
    await button('out').click();
    await button('in').waitFor();
    const start = await page.evaluate(() => window.__outside.forest.nav.state.s);
    await page.keyboard.down('w');
    await page.waitForFunction(s => Math.abs(window.__outside.forest.nav.state.s - s) > 0.1, start);
    await page.keyboard.up('w');
    await button('in').click();
    await button('desk').click();
    await button('look').waitFor();
    assert.ok(await page.evaluate(() => window.__outside.live && !window.__outside.outdoors &&
      !window.__outsideError && !window.__post.composer.renderer.getContext().getError()));
  }
  await page.close();
}

async function check() {
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    await visit(browser, 'high');
    await visit(browser, 'mid', { workers: false });
    await visit(browser, 'low');
    await visit(browser, 'high', { block: true });

    // Print frame times instead of tying this test to a particular GPU or refresh rate.
    const page = await browser.newPage({ baseURL, viewport: { width: 1600, height: 900 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('forest.html?time=day&sound=0&hud=0&visit=5&governor=0', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__forestReady || window.__forestError, null, { timeout: 90000 });
    const result = await page.evaluate(async () => {
      if (window.__forestError) throw Error(window.__forestError);
      const { interval, triangles, canvas, scale, frames } = await window.__forest.bench({ frames: 360 });
      return { renderer: window.__caps.renderer, canvas, scale, interval, triangles, frames };
    });
    assert.equal(result.frames, 360);
    console.log(result);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
