'use strict';
// T-074 / S8.10a: automated accessibility audit of the four UI pages with axe-core (WCAG 2 A and AA, best practice),
// light and dark, 1280 and 390 wide. Not a dependency of VCC: run `npm i --no-save axe-core@4.10.2 playwright` first,
// start the server (docs/UI-CHECK.md), then `node scripts/a11y-axe.js [http://localhost:3000]`. Exit 1 on any violation.
// PROTOTYPE. Synthetic data only. Not for clinical use.
const { chromium } = require('playwright');
const fs = require('fs');
const base = process.argv[2] || 'http://localhost:3000';
const axe = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
(async () => {
  const b = await chromium.launch(); let bad = 0;
  for (const [scheme, w] of [['light', 1280], ['dark', 390]]) {
    const pg = await (await b.newContext({ colorScheme: scheme, viewport: { width: w, height: 800 } })).newPage();
    for (const u of ['/', '/market.html', '/graph.html', '/graph.html?q=4548-4']) {
      await pg.goto(base + u); await pg.waitForTimeout(800); await pg.addScriptTag({ content: axe });
      const r = await pg.evaluate(() => axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] }));
      console.log(scheme, w, u, r.violations.length ? '' : 'clean');
      for (const v of r.violations) { bad++; console.log('  ', v.id, v.impact, v.nodes.length, v.nodes[0].target.join(' '), '|', v.help); }
    }
  }
  await b.close(); process.exit(bad ? 1 : 0);
})();
