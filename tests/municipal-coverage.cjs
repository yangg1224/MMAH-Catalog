// Run against the local catalog with: node tests/municipal-coverage.cjs
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')

async function check() {
  const browser = await chromium.launch({channel: 'chrome'})
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 900}, reducedMotion: 'reduce'})
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const base = process.env.CATALOG_URL || 'http://127.0.0.1:58576'
    await page.goto(base + '/boundaries/', {waitUntil: 'domcontentloaded'})
    const panel = page.locator('#municipal-coverage')
    const search = page.locator('#search')
    const expected = await (await page.request.get(base + '/hub/municipal-coverage.json')).json()
    assert.deepEqual(expected.places, {'20002': 'Toronto'})
    for (const [id, name] of Object.entries(expected.places)) {
      await search.fill(name)
      const tier = 'Single'
      await page.locator('#list button').filter({hasText: name + tier + ' tier'}).click()
      const heading = panel.getByRole('heading', {name: 'Datasets for ' + name, exact: true})
      await heading.waitFor()
      const bySearch = await panel.innerText()
      for (const source of expected.datasets) {
        if (source.matches[id]) assert.ok(bySearch.includes(source.matches[id]))
        assert.equal(await panel.getByRole('link', {name: source.dataset, exact: true}).count(), source.matches[id] ? 1 : 0)
      }
      // The search zooms to the municipality. Click the map's geographic centre
      // and choose the municipal polygon from the real overlap list.
      await page.locator('#map').click()
      await page.locator('[role=option][data-id="' + tier.toLowerCase() + '-' + id + '"]').click()
      await heading.waitFor()
      assert.equal(await panel.innerText(), bySearch)
      console.log(name + ': map and search agree')
    }
    await search.fill('Caledon')
    await page.locator('#list button').filter({hasText: 'CaledonLower tier'}).click()
    assert.equal(await panel.isVisible(), false)
    await search.fill('Toronto')
    await page.locator('#list button').filter({hasText: 'TorontoSingle tier'}).click()
    await panel.getByRole('link', {name: 'fact_application', exact: true}).click()
    await page.getByRole('heading', {name: /^(dbo\.)?fact_application$/, level: 1}).waitFor()
    assert.deepEqual(errors, [])
    console.log('Toronto dataset link opened its catalog record')
  } finally {
    await browser.close()
  }
}
check().catch(error => { console.error(error); process.exitCode = 1 })
