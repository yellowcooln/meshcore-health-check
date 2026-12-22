import { expect, test } from '@playwright/test';

test('default install hides longer-code controls and generates six hex characters', async ({ page }) => {
  await page.goto('/app');
  await expect(page.locator('#session-code')).toHaveText(/^MHC-[A-F0-9]{6}$/);
  await expect(page.locator('#code-length-control')).toBeHidden();
  await expect(page.getByRole('slider', { name: 'Code length' })).toHaveCount(0);
});

test('MeshCore scope observations render safely in Details, receipt info and shared results on mobile', async ({page}, testInfo) => {
  await page.addInitScript(() => { window.WebSocket = class { addEventListener() {} close() {} }; });
  await page.goto('/app');
  await expect(page.locator('#session-code')).toHaveText(/^MHC-/);
  const id = await page.evaluate(() => sessionStorage.getItem('mesh-health-check-session-id'));
  const session = await (await page.request.get('/api/sessions/' + id)).json();
  await page.locator('#session-details > summary').click();
  await expect(page.locator('#meshcore-scopes')).toHaveText('No scopes observed');
  await expect(page.getByText('Recorded per receipt;', { exact: false })).toHaveCount(0);
  const dangerous = '#Fictional-<img src=x onerror="window.scopeXss=true">';
  const scopes = [{state:'known', names:[dangerous]}, {state:'unscoped',names:[]}, {state:'ambiguous',names:['#Fictional-A','#Fictional-B']}, {state:'unknown',names:[]}, {state:'disabled',names:[]}, {state:'unavailable',names:[]}];
  const retained = {...session, status:'active', useCount:1, observedCount:1, receipts:[{
    observerKey:'1'.repeat(64), observerLabel:'Synthetic scope observer', observerShortKey:'111111', observerHash:'11', firstSeenAt:Date.now(), lastSeenAt:Date.now(), count:6, path:[], meshcoreScopes:scopes,
  }]};
  await page.route('**/api/sessions/' + id, route => route.fulfill({json:retained}));
  await page.reload();
  await page.locator('#session-details > summary').click();
  await expect(page.locator('#meshcore-scopes')).toContainText(dangerous);
  await expect(page.locator('#meshcore-scopes')).not.toContainText('Candidate');
  await expect(page.locator('.receipt-scope')).not.toContainText('Candidate');
  await expect(page.locator('#meshcore-scopes')).toContainText('Ambiguous');
  await expect(page.locator('.receipt-scope')).toContainText('No scopes observed');
  await expect(page.locator('.receipt-scope')).toContainText('Scoped, unknown');
  await expect(page.locator('.receipt-scope')).toContainText('Matching disabled');
  await expect(page.locator('.receipt-scope')).toContainText('Unavailable');
  expect(await page.evaluate(() => window.scopeXss)).toBeUndefined();
  await expect(page.locator('.receipt-scope img')).toHaveCount(0);
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:1000});
    await page.locator('#session-details').screenshot({path:testInfo.outputPath('scope-details-' + width + '.png')});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.goto(session.sharePath);
  await expect(page.getByText('Recorded per receipt;', { exact: false })).toHaveCount(0);
  await expect(page.locator('#meshcore-scopes')).toContainText(dangerous);
  await expect(page.locator('.receipt-scope')).toContainText('#Fictional-B');
  delete retained.receipts[0].meshcoreScopes;
  await page.reload();
  await expect(page.locator('#meshcore-scopes')).toHaveText('Not present (legacy receipt)');
  await expect(page.locator('.receipt-scope')).toContainText('Not present (legacy receipt)');
});

// These proximity tests use synthetic observer/activity and geolocation fixtures,
// not live MQTT reception or a physical device location.
async function openNearbyFixture(page, { mode = 'success', rows, bootstrapOverrides = {} } = {}) {
  const now = Date.now();
  const observers = rows || Array.from({ length: 12 }, (_, i) => ({
    ...mapObserver((i + 1).toString(16).padStart(64, '0'), `Nearby ${i + 1}`, 42, -71, null),
    lastPacketAt: now - 1000,
  })).reverse();
  await page.addInitScript((mode) => {
    window.WebSocket = class { addEventListener() {} close() {} };
    window.geoCalls = 0;
    Object.defineProperty(navigator, 'geolocation', { value: mode === 'unavailable' ? undefined : {
      clearWatch() { window.geoCleared = (window.geoCleared || 0) + 1; },
      watchPosition(success, failure, options) {
        window.geoOptions = options;
        window.geoCalls++;
        if (mode === 'denied') failure({ code: 1 });
        else if (mode === 'timeout') failure({ code: 3 });
        else if (mode === 'delayed') window.completeGeo = () => success({ coords: { latitude: 42, longitude: -71 } });
        else if (mode === 'coarse') { window.completeGeo = success; success({ coords: { latitude: 42, longitude: -71, accuracy: 50000 } }); }
        else success({ coords: { latitude: 42, longitude: -71, accuracy: 25 } });
        return 7;
      },
    } });
    if (mode === 'insecure') Object.defineProperty(window, 'isSecureContext', { value: false });
  }, mode);
  const bootstrap = mapBootstrap(observers, '');
  await page.route('**/api/bootstrap', (route) => route.fulfill({ json: {
    ...bootstrap, ...bootstrapOverrides,
    observerStats: { ...bootstrap.observerStats, ...bootstrapOverrides.observerStats },
  } }));
  let session;
  await page.route('**/api/sessions', (route) => {
    const keys = route.request().postDataJSON().expectedObserverKeys;
    session = { ...mapSession(keys.length ? observers.filter((o) => keys.includes(o.key)) : observers), status: 'waiting' };
    return route.fulfill({ json: session });
  });
  await page.route('**/api/sessions/map-session', (route) => route.fulfill({ json: session }));
  await page.goto('/app');
  await expect(page.locator('#session-code')).toContainText('MHC-');
  await page.locator('#observer-customization > summary').click();
  return observers;
}

test('channel guidance stays beside copy code outside collapsed details', async ({ page }) => {
  await openNearbyFixture(page);
  const guidance = page.locator('.session-sequence .dock-lede');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(page.locator('#session-details')).not.toHaveAttribute('open');
    await expect(guidance).toBeVisible();
    await expect(guidance).toContainText('Generate a test code, send it to');
    await expect(guidance.locator('#hero-channel')).toHaveText('#health-check');
    await expect(page.locator('#session-details #hero-channel')).toHaveCount(0);
    const layout = await page.evaluate(() => {
      const copy = document.querySelector('.session-code-actions').getBoundingClientRect();
      const guide = document.querySelector('.session-sequence .dock-lede').getBoundingClientRect();
      return { gap: guide.top - copy.bottom, overflow: document.documentElement.scrollWidth > innerWidth };
    });
    expect(layout.gap).toBeGreaterThanOrEqual(0);
    expect(layout.gap).toBeLessThan(60);
    expect(layout.overflow).toBe(false);
  }
});

test('disabled browser location keeps map-center and manual choices without geolocation', async ({ page }) => {
  await openNearbyFixture(page, { bootstrapOverrides: { observerStats: { browserLocationEnabled: false, windowSeconds: 900 } } });
  await expect(page.locator('#nearby-location')).toBeHidden();
  await expect(page.locator('#nearby-approximate')).toBeHidden();
  await expect(page.locator('.score-selection-note')).toContainText('Use map center');
  await expect(page.locator('.score-selection-note')).not.toContainText('Use my location');
  await page.evaluate(() => {
    document.querySelector('#nearby-location').dispatchEvent(new Event('click'));
    document.querySelector('#nearby-approximate').dispatchEvent(new Event('click'));
  });
  expect(await page.evaluate(() => window.geoCalls)).toBe(0);
  await page.locator('#nearby-center').click();
  await expect(page.locator('#nearby-status')).toContainText('10 selected');
  const key = await page.locator('#observer-allowlist input:checked').first().inputValue();
  await page.locator(`#observer-allowlist input[value="${key}"]`).uncheck();
  await expect(page.locator('#observer-allowlist input:checked')).toHaveCount(9);
  expect(await page.evaluate(() => window.geoCalls)).toBe(0);
});

test('score guidance follows available regions and selected group or region', async ({ page }) => {
  const rows = [mapObserver('1'.repeat(64), 'One', 42, -71, 'Alpha'), mapObserver('2'.repeat(64), 'Two', 42, -71, 'Beta')];
  rows[0].regionGroup = 'North';
  rows[1].regionGroup = 'South';
  await openNearbyFixture(page, { rows, bootstrapOverrides: {
    regionHierarchy: [{ group: 'North', regions: [{ name: 'Alpha' }] }, { group: 'South', regions: [{ name: 'Beta' }] }],
  } });
  const note = page.locator('.score-selection-note');
  await expect(note).toContainText('You can also choose a region under Change observers to narrow the default set.');
  await expect(note).toContainText('across all available regions');
  await page.getByRole('button', { name: 'North', exact: true }).click();
  await expect(note).toContainText('in the selected region group (North)');
  await page.getByRole('button', { name: 'Alpha', exact: true }).click();
  await expect(note).toContainText('in the selected region (Alpha)');
  await page.getByRole('button', { name: 'All regions', exact: true }).click();
  await expect(note).toContainText('across all available regions');
});

test('expanded observer controls keep filters spaced and stack at tablet widths', async ({ page }) => {
  const rows = [mapObserver('1'.repeat(64), 'Long observer name in Massachusetts', 42, -71, 'Massachusetts')];
  await openNearbyFixture(page, { rows, bootstrapOverrides: {
    regionHierarchy: [{ group: 'New England', regions: ['Connecticut', 'Maine', 'Massachusetts', 'New Hampshire'].map((name) => ({ name })) }],
  } });
  for (const width of [1440, 1024, 978, 820, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const boxes = await page.evaluate(() => {
      const rect = (selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
      return { filters: rect('#region-filter'), list: rect('#observer-allowlist'), nearby: rect('.nearby-controls'), grid: rect('.observer-customization-grid'), overflow: document.documentElement.scrollWidth > innerWidth };
    });
    expect(boxes.list.top - boxes.filters.bottom).toBeGreaterThanOrEqual(12);
    expect(boxes.nearby.right).toBeLessThanOrEqual(boxes.grid.right + 1);
    if (width <= 1024) expect(boxes.nearby.top - boxes.list.bottom).toBeGreaterThanOrEqual(20);
    expect(boxes.overflow).toBe(false);
  }
});

test('score guidance on an unconfigured global instance makes no region claim', async ({ page }) => {
  await openNearbyFixture(page);
  await expect(page.locator('.score-selection-note')).not.toContainText(/region|selected area/i);
  await expect(page.locator('#nearby-location')).toBeVisible();
  expect(await page.evaluate(() => window.geoCalls)).toBe(0);
});

for (const enabled of [true, false]) {
  test(`browser location ${enabled} preserves shared historical targets without requests`, async ({ page }) => {
    const observers = await openNearbyFixture(page, { bootstrapOverrides: { observerStats: { browserLocationEnabled: enabled, windowSeconds: 900 } } });
    await page.route('**/api/sessions/map-session', (route) => route.fulfill({ json: {
      ...mapSession([observers[0]]), useCount: 1, observedCount: 1, healthPercent: 100, healthLabel: 'EXCELLENT',
    } }));
    await page.goto('/share/map-session');
    await expect(page.locator('#health-percent')).toHaveText('100%');
    await expect(page.locator('#expected-observers .observer-pill')).toHaveCount(1);
    await expect(page.locator('#nearby-location')).toBeHidden();
    await expect(page.locator('#nearby-approximate')).toBeHidden();
    await expect(page.locator('#nearby-location')).toHaveCount(0);
    expect(await page.evaluate(() => window.geoCalls)).toBe(0);
  });

  test(`browser location ${enabled} guidance fits desktop and mobile`, async ({ page }, testInfo) => {
    await openNearbyFixture(page, { bootstrapOverrides: { observerStats: { browserLocationEnabled: enabled, windowSeconds: 900 } } });
    for (const [label, width, height] of [['desktop', 1440, 1000], ['mobile', 390, 844]]) {
      await page.setViewportSize({ width, height });
      await expect(page.locator('.score-selection-note')).toContainText(enabled ? 'Use my location' : 'Use map center');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.locator('.score-selection-note').screenshot({ path: testInfo.outputPath(`${label}-score.png`) });
      await page.locator('.nearby-controls').screenshot({ path: testInfo.outputPath(`${label}-controls.png`) });
    }
  });
}

test('score explains default observer selection and nearby alternatives', async ({ page }) => {
  await page.goto('/app');
  const note = page.locator('.health-pocket .score-selection-note');
  await expect(note).toBeVisible();
  await expect(note).toContainText('most active MQTT observers');
  await expect(note).toContainText('not necessarily the best fit for your exact location');
  await expect(note).toContainText('Change observers');
  await expect(note).toContainText('Use my location');
});

test('pending radius preserves last distances and origin and cancels late location', async ({ page }) => {
  await captureMap(page);
  await openNearbyFixture(page, { mode: 'delayed' });
  await page.locator('#nearby-center').click();
  const results = await page.locator('#nearby-results').textContent();
  await expect(page.locator('.nearby-origin-dot')).toHaveCount(1);
  await page.locator('#nearby-radius').selectOption('25');
  await expect(page.locator('#nearby-results')).toHaveText(results);
  await expect(page.locator('.nearby-origin-dot')).toHaveCount(1);
  await expect(page.locator('#nearby-status')).toContainText('not applied');
  await page.locator('#nearby-location').click();
  await page.locator('#nearby-radius').selectOption('50');
  await page.evaluate(() => window.completeGeo());
  await expect(page.locator('#nearby-status')).toContainText('not applied');
  await expect(page.locator('#nearby-results')).toHaveText(results);
  await expect(page.locator('.nearby-origin-dot')).toHaveCount(1);
  expect(await page.evaluate(() => window.geoCleared)).toBe(1);
});

test('nearby blue dot appears only on selection and marks the chosen point', async ({ page }) => {
  await captureMap(page);
  await openNearbyFixture(page);
  const dot = page.locator('.nearby-origin-dot');
  await expect(dot).toHaveCount(0);
  await page.locator('#nearby-location').click();
  await expect(dot).toHaveCount(1);
  const origin = () => page.evaluate(() => {
    const layers = [];
    window.testMap.eachLayer((layer) => {
      if (layer instanceof L.CircleMarker && layer.options.className === 'nearby-origin-dot') {
        layers.push({ point: layer.getLatLng(), color: layer.options.fillColor });
      }
    });
    return layers;
  });
  expect(await origin()).toEqual([{ point: { lat: 42, lng: -71 }, color: '#3b82f6' }]);
  await page.evaluate(() => window.testMap.setView([42.1, -71.1], 9, { animate: false }));
  expect((await origin())[0].point).toEqual({ lat: 42, lng: -71 });
  await page.evaluate(() => document.querySelector('#nearby-center').addEventListener('click', () => {
    window.clickedCenter = window.testMap.getCenter().wrap();
  }, { capture: true, once: true }));
  await page.locator('#nearby-center').click();
  await expect(dot).toHaveCount(1);
  expect((await origin())[0].point).toEqual(await page.evaluate(() => window.clickedCenter));
  await page.reload();
  await page.locator('#observer-customization > summary').click();
  await expect(page.locator('#session-code')).toContainText('MHC-');
  await expect(dot).toHaveCount(0);
});

test('repeated map-center searches preserve the panned viewport after browser location', async ({ page }) => {
  await captureMap(page);
  const rows = [42, 42.2, 42.4].map((lat, i) => ({
    ...mapObserver(String(i + 1).repeat(64), `Search area ${i}`, lat, -71, null),
    lastPacketAt: Date.now(),
  }));
  await openNearbyFixture(page, { rows });
  await page.locator('#nearby-radius').selectOption('5');
  await page.locator('#nearby-location').click();
  await expect(page.locator('#nearby-results li')).toHaveCount(1);
  await page.evaluate(() => {
    const map = window.testMap;
    map.stop();
    window.searchFits = [];
    const fit = map.fitBounds.bind(map);
    map.fitBounds = (...args) => { window.searchFits.push(args[0]); return fit(...args); };
    document.querySelector('#nearby-center').addEventListener('click', () => {
      window.searchView = { center: map.getCenter().wrap(), zoom: map.getZoom() };
    }, { capture: true });
  });
  for (const [lat, label] of [[42.03, 'Search area 0'], [42.18, 'Search area 1'], [42.38, 'Search area 2']]) {
    await page.evaluate((lat) => window.testMap.setView([lat, -71], 11, { animate: false }), lat);
    await page.locator('#nearby-center').click();
    await expect(page.locator('#nearby-results li')).toContainText([label]);
    // Observe the viewport through the debounced session replacement too.
    await page.waitForTimeout(700);
    const result = await page.evaluate(() => {
      const map = window.testMap;
      const dots = [];
      map.eachLayer((layer) => {
        if (layer.options.className === 'nearby-origin-dot') dots.push(layer.getLatLng());
      });
      return { fits: window.searchFits, selected: window.searchView,
        center: map.getCenter().wrap(), zoom: map.getZoom(), dots, geoCalls: window.geoCalls };
    });
    expect(result.fits).toEqual([]);
    // Leaflet invalidateSize can nudge the center by a few screen pixels.
    expect(result.center.lat).toBeCloseTo(result.selected.center.lat, 2);
    expect(result.center.lng).toBeCloseTo(result.selected.center.lng, 2);
    expect(result.zoom).toBe(result.selected.zoom);
    expect(result.dots).toEqual([result.selected.center]);
    expect(result.geoCalls).toBe(1);
  }
});

test('location requests high accuracy and displays browser accuracy', async ({ page }) => {
  await openNearbyFixture(page);
  await page.getByRole('button', { name: 'Use my location' }).click();
  expect(await page.evaluate(() => window.geoOptions)).toMatchObject({ enableHighAccuracy: true, maximumAge: 0 });
  await expect(page.locator('#nearby-status')).toContainText('0.02 mi');
});

test('coarse location requires explicit acceptance and cleans up watch', async ({ page }) => {
  await openNearbyFixture(page, { mode: 'coarse' });
  await page.clock.install();
  await page.locator('#nearby-location').click();
  await expect(page.locator('#nearby-results li')).toHaveCount(0);
  await page.clock.fastForward(12001);
  await expect(page.locator('#nearby-status')).toContainText('31.1 mi');
  await expect(page.locator('#nearby-status')).toContainText('selection unchanged');
  await expect(page.locator('#nearby-results li')).toHaveCount(0);
  expect(await page.evaluate(() => window.geoCleared)).toBe(1);
  await page.locator('#nearby-approximate').click();
  await expect(page.locator('#nearby-results li')).toHaveCount(10);
  await expect(page.locator('#nearby-approximate')).toBeHidden();
});

test('improved browser fix completes early without approximate confirmation', async ({ page }) => {
  await openNearbyFixture(page, { mode: 'coarse' });
  await page.locator('#nearby-location').click();
  await page.evaluate(() => window.completeGeo({ coords: { latitude: 42, longitude: -71, accuracy: 25 } }));
  await expect(page.locator('#nearby-results li')).toHaveCount(10);
  await expect(page.locator('#nearby-approximate')).toBeHidden();
  expect(await page.evaluate(() => window.geoCleared)).toBe(1);
});

for (const unit of ['mi', 'km']) {
  test(`configured default reload and 5 ${unit} filtering`, async ({ page }) => {
    const rows = [mapObserver('A'.repeat(64), 'Six km away', 42.054, -71, null)];
    rows[0].lastPacketAt = Date.now();
    await openNearbyFixture(page, { rows, bootstrapOverrides: { observerStats: { distanceUnit: unit, nearbyDefaultRadius: 15, windowSeconds: 14400 } } });
    await expect(page.locator('#nearby-radius')).toHaveValue('15');
    expect(await page.locator('#nearby-radius option').evaluateAll((options) => options.map((o) => o.value))).toEqual(['5','10','15','20','25','50','75','100','150','200']);
    await page.locator('#nearby-radius').selectOption('5');
    await page.locator('#nearby-location').click();
    await expect(page.locator('#nearby-radius')).toHaveValue('5');
    await expect(page.locator('#nearby-results li')).toHaveCount(unit === 'mi' ? 1 : 0);
    await page.reload();
    await page.locator('#observer-customization > summary').click();
    await expect(page.locator('#nearby-radius')).toHaveValue('15');
    expect(await page.evaluate(() => window.geoCalls)).toBe(0);
  });
}

test('public privacy page and footer work without authentication', async ({ page, request }) => {
  const response = await request.get('/privacy');
  expect(response.status()).toBe(200);
  await page.goto('/app');
  await page.getByRole('link', { name: 'Privacy', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Privacy', exact: true })).toBeVisible();
});

test('Default Set ranks within selected state and reload restores MA markers', async ({ page }) => {
  await captureMap(page);
  const rows = [mapObserver('A'.repeat(64), 'MA observer', 42, -71, 'Massachusetts'), mapObserver('B'.repeat(64), 'CT top', 41.6, -72.7, 'Connecticut'), mapObserver('C'.repeat(64), 'CT lower', 41.5, -72.8, 'Connecticut')];
  await openNearbyFixture(page, { rows, bootstrapOverrides: {
    defaultRegions: ['Massachusetts'], defaultObserverKeys: [rows[0].key], defaultObservers: [rows[0]], defaultObserverSource: 'top-window',
    topObserverKeysByRegion: { Massachusetts: [rows[0].key], Connecticut: [rows[1].key] },
  } });
  await page.getByRole('button', { name: /^Connecticut/ }).click();
  await page.getByRole('button', { name: 'Default Set', exact: true }).click();
  await expect.poll(async () => (await mappedState(page)).markers.map((m) => /CT top/.test(m.popup))).toEqual([true]);
  await page.reload();
  await page.locator('#observer-customization > summary').click();
  await expect.poll(async () => (await mappedState(page)).markers.map((m) => /MA observer/.test(m.popup))).toEqual([true]);
});

test('All selects the allowed scope, Default Set ranks that scope, reload restores MA', async ({ page }) => {
  const targets = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/sessions') && request.method() === 'POST') {
      targets.push(request.postDataJSON().expectedObserverKeys);
    }
  });
  await captureMap(page);
  const rows = [
    mapObserver('A'.repeat(64), 'MA observer', 42, -71, 'Massachusetts'),
    mapObserver('B'.repeat(64), 'CT top', 41.6, -72.7, 'Connecticut'),
    mapObserver('C'.repeat(64), 'ME observer', 44.3, -69.8, 'Maine'),
    mapObserver('D'.repeat(64), 'NH observer', 43.2, -71.5, 'New Hampshire'),
  ];
  await openNearbyFixture(page, { rows, bootstrapOverrides: {
    defaultRegions: ['Massachusetts'], defaultObserverKeys: [rows[0].key], defaultObservers: [rows[0]],
    defaultObserverSource: 'top-window', topObserverKeys: [rows[1].key],
    topObserverKeysByRegion: { Massachusetts: [rows[0].key] },
  } });
  await expect.poll(async () => (await mappedState(page)).markers.map((m) => /MA observer/.test(m.popup))).toEqual([true]);
  await page.getByRole('button', { name: /^All(?: regions)?\s/ }).click();
  await expect(page.locator('#observer-allowlist input:checked')).toHaveCount(4);
  await expect.poll(async () => (await mappedState(page)).markers.length).toBe(4);
  await expect.poll(async () => {
    const all = await mappedState(page);
    return rows.every((row) => all.markers.some((m) => m.popup.includes(row.name) && m.visible));
  }).toBe(true);
  await page.getByRole('button', { name: 'Default Set', exact: true }).click();
  await expect.poll(async () => (await mappedState(page)).markers.map((m) => /CT top/.test(m.popup))).toEqual([true]);
  await expect.poll(() => targets.at(-1)).toEqual([rows[1].key]);
  await page.reload();
  await page.locator('#observer-customization > summary').click();
  await expect.poll(async () => (await mappedState(page)).markers.map((m) => /MA observer/.test(m.popup))).toEqual([true]);
});

test('Default Set restores configured eastern observers after regional and All selections', async ({ page }) => {
  const targets = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/sessions') && request.method() === 'POST') targets.push(request.postDataJSON().expectedObserverKeys);
  });
  await captureMap(page);
  const rows = [
    mapObserver('A'.repeat(64), 'Eastern configured observer', 42.3, -71.1, 'Massachusetts'),
    mapObserver('B'.repeat(64), 'Western ranked observer', 42.3, -72.6, 'Massachusetts'),
    mapObserver('C'.repeat(64), 'CT ranked observer', 41.6, -72.7, 'Connecticut'),
  ];
  await openNearbyFixture(page, { rows, bootstrapOverrides: {
    defaultRegions: [], defaultObserverSource: 'configured', defaultObserverKeys: [rows[0].key], defaultObservers: [rows[0]],
    topObserverKeys: [rows[1].key], topObserverKeysByRegion: { Massachusetts: [rows[1].key], Connecticut: [rows[2].key] },
  } });
  for (const selection of [/^Massachusetts/, /^All(?: regions)?\s/]) {
    await page.getByRole('button', { name: selection }).click();
    await expect.poll(async () => (await mappedState(page)).markers.length).toBeGreaterThan(1);
    await page.getByRole('button', { name: 'Default Set', exact: true }).click();
    await expect.poll(async () => (await mappedState(page)).markers.map((m) => m.popup.includes(rows[0].name))).toEqual([true]);
    await expect.poll(() => targets.at(-1)).toEqual([rows[0].key]);
    expect(await page.locator('#observer-allowlist input:checked').evaluateAll((els) => els.map((el) => el.value))).toEqual([rows[0].key]);
  }
});

async function captureMap(page) {
  await page.route('**/vendor/leaflet/leaflet.js', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${await response.text()}\nconst originalMap = L.map; L.map = (...args) => (window.testMap = originalMap(...args));` });
  });
}

async function mappedState(page) {
  await page.waitForFunction(() => window.testMap);
  return page.evaluate(() => {
    const markers = [];
    window.testMap.eachLayer((layer) => {
      if (layer instanceof L.Marker) markers.push({ popup: layer.getPopup().getContent(), visible: window.testMap.getBounds().contains(layer.getLatLng()) });
    });
    return { markers, center: window.testMap.getCenter(), zoom: window.testMap.getZoom() };
  });
}

for (const used of [false, true]) {
  test(`map follows nearby then region and default reload with ${used ? 'used' : 'unused'} session`, async ({ page }) => {
    await captureMap(page);
    const rows = Array.from({ length: 7 }, (_, i) => ({
      ...mapObserver((i + 1).toString(16).padStart(64, '0'), `Transition ${i}`, i < 5 ? 42 + i / 100 : 48 + i / 100, i < 5 ? -71 : 2, i < 5 ? 'BOS' : 'CDG'),
      lastPacketAt: Date.now(),
    }));
    await openNearbyFixture(page, { rows });
    await page.getByRole('button', { name: 'Use my location' }).click();
    await expect(page.locator('#nearby-results li')).toHaveCount(5);
    await page.waitForTimeout(500);
    expect((await mappedState(page)).markers).toHaveLength(5);
    if (used) {
      const historical = { ...mapSession(rows.slice(0, 5)), status: 'active', useCount: 1 };
      await page.route('**/api/sessions/map-session', (route) => route.fulfill({ json: historical }));
      await page.reload();
      await page.locator('#observer-customization > summary').click();
      await expect(page.locator('#observed-count')).toHaveText('0 / 5');
      await expect.poll(async () => (await mappedState(page)).markers.length).toBe(7);
    }
    await page.getByRole('button', { name: /^CDG/ }).click();
    await expect.poll(async () => (await mappedState(page)).markers.length).toBe(2);
    const region = await mappedState(page);
    expect(region.markers.every((m) => /Transition [56]/.test(m.popup) && m.visible)).toBe(true);
    expect(region.center.lng).toBeGreaterThan(0);
    await page.reload();
    await page.locator('#observer-customization > summary').click();
    await expect.poll(async () => (await mappedState(page)).markers.length).toBe(7);
    const defaults = await mappedState(page);
    expect(defaults.markers.every((m) => m.visible)).toBe(true);
    expect(defaults.zoom).toBeLessThan(region.zoom);
    expect(await page.evaluate(() => window.geoCalls)).toBe(0);
  });
}

test('used code keeps its targets and measured score until a new code uses the selection', async ({ page }) => {
  const rows = await openNearbyFixture(page);
  const used = { ...mapSession([rows[0]]), useCount: 1, status: 'active', healthPercent: 100, healthLabel: 'VERY HEALTHY', observedCount: 1 };
  await page.route('**/api/sessions/map-session', (route) => route.fulfill({ json: used }));
  const posts = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/sessions') && request.method() === 'POST') posts.push(request.postDataJSON());
  });
  await page.reload();
  await page.locator('#observer-customization > summary').click();
  await expect(page.locator('#health-label')).toHaveText('VERY HEALTHY');
  await expect(page.locator('#health-percent')).toHaveText('100%');
  await expect(page.locator('#expected-observers .observer-pill')).toHaveCount(1);
  await expect(page.locator('#expected-observers')).toContainText(rows[0].label);
  await expect(page.locator('#next-code-note')).toContainText('12 observers');
  expect(posts).toHaveLength(0);
  await page.getByRole('button', { name: 'Generate new code to use selection', exact: true }).click();
  await expect.poll(() => posts.length).toBe(1);
  expect(posts[0]).toEqual({ expectedObserverKeys: rows.map((row) => row.key) });
  await expect(page.locator('#expected-observers .observer-pill')).toHaveCount(12);
  await expect(page.locator('#next-code-note')).toBeHidden();
});

test('reload resets nearby and stale storage to website defaults', async ({ page }) => {
  const rows = await openNearbyFixture(page);
  await page.getByRole('button', { name: 'Use my location' }).click();
  await expect(page.locator('#nearby-results li')).toHaveCount(10);
  await page.waitForTimeout(400);
  await page.evaluate((key) => {
    localStorage.setItem('mesh-health-check-observer-allowlist', JSON.stringify([key]));
    sessionStorage.setItem('mesh-health-check-observer-allowlist', JSON.stringify([key]));
  }, rows[0].key);
  await page.reload();
  await page.locator('#observer-customization > summary').click();
  await expect(page.locator('#observer-allowlist-note')).toContainText('Default:');
  await expect(page.locator('#observer-allowlist input:checked')).toHaveCount(rows.length);
  await expect(page.locator('#nearby-results li')).toHaveCount(0);
  expect(await page.evaluate(() => window.geoCalls)).toBe(0);
  await expect(page.locator('#observed-count')).toContainText(String(rows.length));
});

test('reload preserves a used session without restoring its custom selection', async ({ page }) => {
  const rows = await openNearbyFixture(page);
  const used = { ...mapSession([rows[0]]), useCount: 1, status: 'active' };
  await page.route('**/api/sessions/map-session', (route) => route.fulfill({ json: used }));
  let posts = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/api/sessions') && request.method() === 'POST') posts++;
  });
  await page.reload();
  await page.locator('#observer-customization > summary').click();
  await expect(page.locator('#observer-allowlist-note')).toContainText('Default:');
  await expect(page.locator('#observer-allowlist input:checked')).toHaveCount(rows.length);
  await expect(page.locator('#session-code')).toHaveText(used.code);
  await expect(page.locator('#observed-count')).toHaveText('0 / 1');
  expect(posts).toBe(0);
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('mesh-health-check-session-history')))).toContain(used.id);
});

for (const unit of ['mi', 'km']) {
  test(`nearby uses configured ${unit} for radius and distances`, async ({ page }) => {
    await openNearbyFixture(page);
    await page.route('**/api/bootstrap', (route) => {
      const data = mapBootstrap([{ ...mapObserver(MAP_TEST_KEYS.target, 'Offset', 42.5, -71, null), lastPacketAt: Date.now() }], '');
      data.observerStats.distanceUnit = unit;
      return route.fulfill({ json: data });
    });
    await page.reload();
    await page.locator('#observer-customization > summary').click();
    await expect(page.locator('#nearby-radius option:checked')).toHaveText(`100 ${unit}`);
    await page.locator('#nearby-radius').selectOption('50');
    await page.getByRole('button', { name: 'Use my location' }).click();
    if (unit === 'mi') {
      await expect(page.locator('#nearby-results li')).toContainText('34.5 mi');
    } else {
      await expect(page.locator('#nearby-status')).toContainText('No active observers');
    }
  });
}

test('nearby copy is sentence case and mobile controls fit', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openNearbyFixture(page);
  expect(await page.locator('#nearby-status').evaluate((el) => getComputedStyle(el).textTransform)).toBe('none');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test('nearby opt-in selects deterministic top ten, distances and keys-only session payload', async ({ page }) => {
  const rows = await openNearbyFixture(page);
  expect(await page.evaluate(() => window.geoCalls)).toBe(0);
  const posted = page.waitForRequest((r) => r.url().endsWith('/api/sessions') && r.method() === 'POST');
  await page.getByRole('button', { name: 'Use my location' }).click();
  await expect(page.locator('#nearby-status')).toContainText('10 selected');
  await expect(page.locator('#nearby-results li')).toHaveCount(10);
  await expect(page.locator('#nearby-results li').first()).toContainText('Nearby 1');
  await expect(page.locator('#nearby-results li').first()).toContainText('0.0 mi');
  const payload = (await posted).postDataJSON();
  expect(Object.keys(payload)).toEqual(['expectedObserverKeys']);
  expect(payload.expectedObserverKeys).toEqual(rows.map((o) => o.key).sort().slice(0, 10));
  expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }))).not.toContain('latitude');
  const selectedKey = await page.locator('#observer-allowlist input:checked').first().getAttribute('value');
  await page.locator(`#observer-allowlist input[value="${selectedKey}"]`).uncheck();
  await expect(page.locator('#nearby-results li')).toHaveCount(0);
  await page.getByRole('button', { name: 'Default Set', exact: true }).click();
  await expect(page.locator('#observer-allowlist-note')).toContainText('Default:');
});

for (const mode of ['denied', 'unavailable', 'insecure', 'timeout']) {
  test(`nearby ${mode} location falls back explicitly to map center`, async ({ page }) => {
    await openNearbyFixture(page, { mode });
    await page.getByRole('button', { name: 'Use my location' }).click();
    await expect(page.locator('#nearby-status')).toContainText('Location');
    await expect(page.locator('#nearby-status')).toContainText('map center');
    await expect(page.locator('#nearby-status')).toContainText('10 selected');
    if (mode === 'insecure' || mode === 'unavailable') expect(await page.evaluate(() => window.geoCalls)).toBe(0);
  });
}

test('nearby empty and stale activity preserve the previous observer selection', async ({ page }) => {
  const rows = [
    { ...mapObserver(MAP_TEST_KEYS.target, 'Stale', 42, -71, null), lastPacketAt: Date.now() - 1000000 },
    { ...mapObserver(MAP_TEST_KEYS.outside, 'Unknown', 42, -71, null) },
    { ...mapObserver(MAP_TEST_KEYS.zero, 'Bad coordinates', null, -71, null), lastPacketAt: Date.now() },
  ];
  await openNearbyFixture(page, { rows });
  const before = await page.locator('#observer-allowlist input:checked').evaluateAll((els) => els.map((el) => el.value));
  await page.getByRole('button', { name: 'Use my location' }).click();
  await expect(page.locator('#nearby-status')).toContainText('No active observers');
  await expect(page.locator('#nearby-status')).toContainText('unchanged');
  expect(await page.locator('#observer-allowlist input:checked').evaluateAll((els) => els.map((el) => el.value))).toEqual(before);
});

test('nearby radius is explicit and map-center selection needs no location permission', async ({ page }) => {
  await openNearbyFixture(page);
  await expect(page.locator('#nearby-radius')).toHaveValue('100');
  await page.locator('#nearby-radius').selectOption('25');
  await page.getByRole('button', { name: 'Use map center', exact: true }).click();
  await expect(page.locator('#nearby-status')).toContainText('25 mi');
  await expect(page.locator('#nearby-status')).toContainText('10 selected');
  expect(await page.evaluate(() => window.geoCalls)).toBe(0);
});

test('late geolocation cannot overwrite a newer manual choice', async ({ page }) => {
  await openNearbyFixture(page, { mode: 'delayed' });
  await page.getByRole('button', { name: 'Use my location' }).click();
  const selectedKey = await page.locator('#observer-allowlist input:checked').first().getAttribute('value');
  await page.locator(`#observer-allowlist input[value="${selectedKey}"]`).uncheck();
  const before = await page.locator('#observer-allowlist input:checked').count();
  await page.evaluate(() => window.completeGeo());
  expect(await page.locator('#observer-allowlist input:checked').count()).toBe(before);
  await expect(page.locator('#nearby-results li')).toHaveCount(0);
});


const MAP_TEST_KEYS = {
  target: '1111111111111111111111111111111111111111111111111111111111111111',
  outside: '2222222222222222222222222222222222222222222222222222222222222222',
  zero: '3333333333333333333333333333333333333333333333333333333333333333',
};

function mapObserver(key, label, lat, lon, region) {
  return {
    key,
    hash: key.slice(0, 2),
    label,
    name: label,
    shortKey: `${key.slice(0, 6)}...${key.slice(-6)}`,
    lat,
    lon,
    hasLocation: true,
    region,
    regionGroup: null,
    isActive: true,
    isRetained: true,
    packetCount: 1,
  };
}

function mapBootstrap(observerDirectory, cartoBasemapKey = 'test-carto-key') {
  return {
    site: {
      title: 'MeshCore Observer Coverage',
      eyebrow: 'MeshCore Observer Coverage',
      headline: 'Check your mesh reach.',
      description: 'Generate a test code, send it to the configured channel, and watch observer coverage build in real time.',
      version: '1.5.1',
      repoUrl: 'https://github.com/yellowcooln/meshcore-health-check',
      changesUrl: 'https://github.com/yellowcooln/meshcore-health-check/blob/main/CHANGES.md',
    },
    mqtt: { connected: false, broker: 'mqtt.example.test', topics: ['meshcore/BOS/#'] },
    map: {
      cartoBasemapKey,
      darkBasemapAvailable: Boolean(cartoBasemapKey),
    },
    testChannel: { name: 'health-check', hash: '99' },
    turnstile: { enabled: false, verified: true },
    defaultObserverSource: 'configured',
    defaultObserverKeys: observerDirectory.map((observer) => observer.key),
    defaultObservers: observerDirectory,
    observerDirectory,
    activeObservers: observerDirectory,
    observerStats: {
      activeCount: observerDirectory.length,
      windowSeconds: 900,
      configuredCount: observerDirectory.length,
      retentionSeconds: 0,
      topWindowDays: 7,
      topCount: 10,
      hashDisplayBytes: 1,
      distanceUnit: 'mi',
    },
    availableRegions: [...new Set(observerDirectory.map((observer) => observer.region).filter(Boolean))],
    regionHierarchy: [],
    results: { retentionSeconds: 604800 },
  };
}

function mapSession(expectedObservers) {
  const now = Date.now();
  return {
    id: 'map-session',
    code: 'MHC-MAP123',
    instructions: 'Send MHC-MAP123 to #health-check',
    status: 'active',
    createdAt: now,
    expiresAt: now + 600000,
    resultExpiresAt: now + 604800000,
    maxUses: 3,
    useCount: 0,
    usesRemaining: 3,
    expectedCount: expectedObservers.length,
    observedCount: 0,
    healthPercent: 0,
    healthLabel: 'POOR',
    expectedObserverSource: 'selected observers',
    expectedObservers: expectedObservers.map((observer) => ({
      key: observer.key,
      hash: observer.hash,
      label: observer.label,
      seen: false,
    })),
    receipts: [],
  };
}

test('live deltas skip bootstrap polling, repair a gap and recover a stalled socket', async ({ page }) => {
  const a = mapObserver('AB'.repeat(32), 'Start', 42, -71, 'East');
  const b = mapObserver('CD'.repeat(32), 'West', 43, -72, 'West');
  const data = { ...mapBootstrap([a]), serverTime: Date.now(), defaultObservers: [] };
  let boot = 0;
  let reads = 0;
  await page.route('**/api/bootstrap', (route) => { boot++; return route.fulfill({ json: data }); });
  await page.route('**/api/sessions/map-session', route => {
    reads++;
    return route.fulfill({ json: { ...mapSession([a]), useCount: 1 } });
  });
  await page.addInitScript(() => {
    sessionStorage.setItem('mesh-health-check-session-id', 'map-session');
    sessionStorage.setItem('mesh-health-check-session-history', JSON.stringify(['map-session']));
    window.WebSocket = class extends EventTarget {
      constructor(url) { super(); this.url = url; window.socket = this; }
      close() { this.closed = true; this.dispatchEvent(new Event('close')); }
    };
    const interval = window.setInterval.bind(window);
    window.setInterval = (fn, ms, ...args) => {
      if (ms !== 5000) return interval(fn, ms, ...args);
      window.poll = fn;
      return 1;
    };
  });
  await page.goto('/app');
  await page.waitForFunction(() => window.socket && window.poll);
  const send = frame => page.evaluate(message => window.socket.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify(message),
  })), frame);
  await send({ type: 'snapshot', revision: 1, data });
  await expect.poll(() => reads).toBe(2);
  await page.evaluate(() => window.poll());
  expect(boot).toBe(1);
  expect(await page.evaluate(() => window.socket.url)).toContain('stream=2');
  await send({ type: 'delta', base: 1, revision: 2, upsert: [b], order: [b.key, a.key], data: { serverTime: Date.now() } });
  await expect(page.locator('#observer-allowlist')).toContainText('West');
  expect(reads).toBe(2);
  await send({ type: 'delta', base: 2, revision: 3, upsert: [], order: [a.key], data: { serverTime: Date.now() }, refresh: true });
  await expect(page.locator('#observer-allowlist')).not.toContainText('West');
  await expect.poll(() => reads).toBe(3);
  await send({ type: 'delta', base: 12, revision: 13, upsert: [b], data: { serverTime: Date.now() } });
  await expect.poll(() => boot).toBe(2);
  await expect(page.locator('#observer-allowlist')).not.toContainText('West');
  await page.waitForFunction(() => !window.socket.closed);
  await send({ type: 'snapshot', revision: 1, data });
  await page.evaluate(() => {
    const now = Date.now();
    Date.now = () => now + 30000;
    return window.poll();
  });
  await expect.poll(() => boot).toBe(3);
});

test('socket bursts and polling share a single session refresh and retain the last update', async ({ page }) => {
  const snapshot = { ...mapBootstrap([]), serverTime: Date.now() };
  const active = { ...mapSession([]), status: 'exhausted', useCount: 1, expectedCount: 8 };
  const expired = { ...active, id: 'history', code: 'MHC-OLD123', status: 'expired' };
  await page.addInitScript(() => {
    sessionStorage.setItem('mesh-health-check-session-id', 'map-session');
    sessionStorage.setItem('mesh-health-check-session-history', JSON.stringify(['map-session', 'history']));
    window.WebSocket = class extends EventTarget {
      constructor() { super(); window.socket = this; }
    };
    const interval = window.setInterval.bind(window);
    window.setInterval = (fn, ms, ...args) => {
      if (ms !== 5000) return interval(fn, ms, ...args);
      window.poll = fn;
      return 1;
    };
    // Count fetch starts before the browser's connection pool can hide overlap.
    const original = window.fetch.bind(window);
    window.started = [];
    window.fetch = (url, options) => {
      if (typeof url === 'string' && url.startsWith('/api/sessions/')) window.started.push(url.split('/').pop());
      return original(url, options);
    };
  });
  await page.route('**/api/bootstrap', (route) => route.fulfill({ json: snapshot }));
  await page.route('**/api/sessions/history', (route) => route.fulfill({ json: expired }));
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  let requests = 0;
  await page.route('**/api/sessions/map-session', async (route) => {
    const n = ++requests;
    if (n === 2) await pending;
    if (n === 4) return route.abort('failed');
    await route.fulfill({ json: { ...active, observedCount: n === 3 ? 4 : n } });
  });
  await page.goto('/app');
  await page.waitForFunction(() => window.socket && window.poll);
  await expect(page.locator('#session-history')).toContainText(expired.code);
  const burst = (count) => page.evaluate(({ count, snapshot }) => {
    for (let i = 0; i < count; i++) {
      window.socket.dispatchEvent(new MessageEvent('message', {
        data: JSON.stringify({ type: 'snapshot', data: snapshot }),
      }));
    }
  }, { count, snapshot });
  try {
    await burst(8);
    await page.evaluate(() => window.poll());
    await expect.poll(() => page.evaluate(() => window.started.length)).toBeGreaterThan(2);
    expect(await page.evaluate(() => window.started)).toEqual(['map-session', 'history', 'map-session']);
  } finally {
    release();
  }
  await expect(page.locator('#observed-count')).toHaveText('4 / 8');
  expect(requests).toBe(3);
  const failure = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/map-session'));
  await burst(1);
  await failure;
  await burst(1);
  await expect(page.locator('#observed-count')).toHaveText('5 / 8');
  await expect(page.locator('#session-history')).toContainText(expired.code);
  snapshot.serverTime = expired.resultExpiresAt + 1;
  await burst(1);
  await expect(page.locator('#session-history')).not.toContainText(expired.code);
  expect(await page.evaluate(() => window.started.filter((id) => id === 'history'))).toHaveLength(1);
});

test('an interrupted history restore retries the original session instead of creating a replacement', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('mesh-health-check-session-id', 'map-session');
    sessionStorage.setItem('mesh-health-check-session-history', JSON.stringify(['map-session']));
    window.WebSocket = class extends EventTarget {
      constructor() { super(); window.socket = this; }
    };
  });
  const snapshot = mapBootstrap([]);
  let reads = 0;
  let creates = 0;
  await page.route('**/api/bootstrap', (route) => route.fulfill({ json: snapshot }));
  await page.route('**/api/sessions', (route) => {
    creates++;
    return route.fulfill({ status: 503, json: { error: 'unexpected creation' } });
  });
  await page.route('**/api/sessions/map-session', (route) => {
    reads++;
    return reads === 1 ? route.abort('failed') : route.fulfill({ json: mapSession([]) });
  });
  await page.goto('/app');
  await page.waitForFunction(() => window.socket);
  expect(creates).toBe(0);
  await page.evaluate((data) => window.socket.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ type: 'snapshot', data }),
  })), snapshot);
  await expect(page.locator('#session-code')).toHaveText('MHC-MAP123');
});

test('a shared expired result loads once, skips tab history and disappears at retention', async ({ page }) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('mesh-health-check-session-history', JSON.stringify(['private-history']));
    window.WebSocket = class extends EventTarget {
      constructor() { super(); window.socket = this; }
    };
  });
  const result = { ...mapSession([]), status: 'expired' };
  const snapshot = { ...mapBootstrap([]), serverTime: result.expiresAt + 1 };
  const paths = [];
  await page.route('**/api/bootstrap', (route) => route.fulfill({ json: snapshot }));
  await page.route('**/api/sessions/*', (route) => {
    paths.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: result });
  });
  await page.goto('/share/map-session');
  await expect(page.locator('#session-code')).toHaveText(result.code);
  await page.waitForFunction(() => window.socket);
  for (const serverTime of [result.resultExpiresAt - 1, result.resultExpiresAt]) {
    await page.evaluate((data) => window.socket.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ type: 'snapshot', data }),
    })), { ...snapshot, serverTime });
  }
  await expect(page.locator('#mqtt-pill')).toHaveText('Shared link expired');
  expect(paths).toEqual(['/api/sessions/map-session']);
});

test('a changed receipt leaves unchanged rows, icons and popups in place', async ({ page }) => {
  const observers = [mapObserver('A1'.repeat(32), 'East', 42, -71, 'East'),
    mapObserver('F1'.repeat(32), 'West', 43, -72, 'West')];
  const data = mapBootstrap(observers);
  const session = { ...mapSession(observers), useCount: 1, observedCount: 2,
    receipts: observers.map((o, i) => ({ observerKey: o.key, observerName: o.label, observerLabel: o.label,
      observerShortKey: o.shortKey, count: 1, firstSeenAt: Date.now() + i * 1000, path: [] })) };
  await page.addInitScript(() => {
    window.WebSocket = class extends EventTarget {
      constructor() { super(); window.socket = this; }
    };
  });
  await page.route('**/api/bootstrap', route => route.fulfill({ json: data }));
  await page.route('**/api/sessions/map-session', route => route.fulfill({ json: session }));
  await page.goto('/share/map-session');
  await expect(page.locator('.receipt-card')).toHaveCount(2);
  await page.waitForFunction(() => window.socket);
  await page.evaluate(() => {
    window.nodes = ['.receipt-card', '.timeline-row', '.observer-pill'].map(sel => document.querySelector(sel));
    window.updates = [];
    for (const method of ['setLatLng', 'bindPopup', 'setIcon']) {
      const fn = L.Marker.prototype[method];
      L.Marker.prototype[method] = function (...args) { window.updates.push(method); return fn.apply(this, args); };
    }
  });
  session.receipts[1].count++;
  await page.evaluate(data => window.socket.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ type: 'snapshot', data }),
  })), data);
  await expect(page.locator('.receipt-card').last()).toContainText('Seen 2 times');
  expect(await page.evaluate(() => window.nodes.map(node => node?.isConnected))).toEqual([true, true, true]);
  expect(await page.evaluate(() => window.updates)).toEqual([]);
});

async function openMockMapSession(
  page,
  observerDirectory,
  expectedObservers,
  cartoBasemapKey = 'test-carto-key',
) {
  await page.addInitScript(() => {
    window.WebSocket = class {
      addEventListener() {}
      close() {}
    };
  });
  await page.route('**/api/bootstrap', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(mapBootstrap(observerDirectory, cartoBasemapKey)),
  }));
  await page.route('**/api/sessions/map-session', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(mapSession(expectedObservers)),
  }));
  await page.goto('/share/map-session');
}

for (const [name, evidence, scored] of [
  ['unmatched expired', { status: 'expired' }, false],
  ['matched hash', { messageHash: 'ABCDEF' }, true],
  ['historical match time', { matchedAt: Date.now() }, true],
  ['recorded use', { useCount: 1 }, true],
  ['historical receipts', { receipts: [{ observerKey: MAP_TEST_KEYS.target, firstSeenAt: Date.now(), lastSeenAt: Date.now(), path: [] }] }, true],
]) {
  test(`shared ${name} keeps the appropriate score and historical targets`, async ({ page }) => {
    const target = mapObserver(MAP_TEST_KEYS.target, 'Historical target', 42, -71, 'BOS');
    const other = mapObserver(MAP_TEST_KEYS.outside, 'Other observer', 48, 2, 'CDG');
    await openMockMapSession(page, [target, other], [target]);
    await page.route('**/api/sessions/map-session', (route) => route.fulfill({ json: { ...mapSession([target]), ...evidence } }));
    await page.reload();
    await expect(page.locator('#health-label')).toHaveText(scored ? 'POOR' : 'Awaiting message');
    await expect(page.locator('#health-percent')).toHaveText(scored ? '0%' : '--');
    await expect(page.locator('#expected-observers .observer-pill')).toHaveCount(1);
    await expect(page.locator('#expected-observers')).toContainText('Historical target');
    await expect(page.locator('#observer-map .leaflet-marker-icon')).toHaveCount(1);
  });
}

test('signal quality distinguishes waiting from unavailable data and reported readings', async ({ page }) => {
  const target = mapObserver(MAP_TEST_KEYS.target, 'Signal observer', 42, -71, 'BOS');
  await openMockMapSession(page, [target], [target]);
  await expect(page.locator('#signal-quality')).toHaveText('--');
  await expect(page.locator('#signal-quality-label')).toHaveText('Awaiting telemetry.');

  const receipt = { observerKey: target.key, firstSeenAt: Date.now(), lastSeenAt: Date.now(), path: [], rssi: null, snr: null };
  for (const evidence of [
    { messageHash: 'ABCDEF' },
    { matchedAt: Date.now() },
    { useCount: 1 },
    { observedCount: 1, receipts: [receipt] },
  ]) {
    await page.route('**/api/sessions/map-session', (route) => route.fulfill({ json: { ...mapSession([target]), ...evidence } }));
    await page.reload();
    await expect(page.locator('#signal-quality')).toHaveText('--');
    await expect(page.locator('#signal-quality-label')).toHaveText('Signal data unavailable.');
  }

  await page.route('**/api/sessions/map-session', (route) => route.fulfill({ json: {
    ...mapSession([target]), matchedAt: Date.now(), receipts: [{ ...receipt, rssi: -90, snr: 0 }],
  } }));
  await page.reload();
  await expect(page.locator('#signal-quality')).toHaveText(/\d+%/);
  await expect(page.locator('#signal-quality-label')).not.toHaveText(/Awaiting|unavailable/);
});

test('primary code comes before collapsed customization and diagnostics', async ({ page }) => {
  await page.goto('/app');
  await expect(page.locator('#session-code')).toContainText('MHC-');
  await expect(page.getByRole('button', { name: 'Copy code', exact: true })).toBeVisible();
  await expect(page.locator('#observer-customization')).not.toHaveAttribute('open', '');
  await expect(page.locator('#observer-selection-summary')).toContainText(/Default: \d+ observers?/);
  await expect(page.locator('#nearby-location')).toBeHidden();
  await expect(page.locator('#observer-map')).toBeVisible();
  await expect(page.locator('#broker-name')).toBeHidden();
  await expect(page.getByText('Live Surface', { exact: true })).toHaveCount(0);
  await page.locator('#observer-customization > summary').click();
  await expect(page.locator('#nearby-location')).toBeVisible();
  await expect(page.locator('#observer-allowlist input').first()).toBeVisible();
  await page.getByText('Details', { exact: true }).click();
  await expect(page.locator('#broker-name')).toBeVisible();
});

test('fresh checks are unscored in the active result and history', async ({ page }) => {
  await page.goto('/app');
  await expect(page.locator('#session-code')).toContainText('MHC-');
  await expect(page.locator('#health-label')).toHaveText('Awaiting message');
  await expect(page.locator('#health-label')).not.toHaveClass(/status-poor/);
  await expect(page.locator('#health-percent')).toHaveText('--');
  await expect(page.locator('#session-history')).not.toContainText('POOR');
  await expect(page.locator('#session-history')).not.toContainText('0%');
});

test('dashboard loads and creates a session code', async ({ page }) => {
  await page.goto('/app');

  await expect(page).toHaveTitle(/MeshCore Observer Coverage/i);
  await expect(page.getByText('MeshCore Observer Coverage')).toBeVisible();
  await expect(page.getByRole('button', { name: 'New Code' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'yellowcooln/meshcore-health-check' })).toBeVisible();
  await expect(page.locator('#session-code')).toContainText('MHC-', { timeout: 10000 });
  await expect(page.getByRole('button', { name: 'Copy' })).toBeVisible();
  await expect(page.getByText('Where the observers are')).toBeVisible();
  await expect(page.locator('#map-observer-note')).toContainText('mapped observers reached.');
  await expect(page.locator('#observer-map')).toBeVisible();
  await expect(page.getByText('When each observer saw it')).toBeVisible();
  await expect(page.getByText('Timeline appears after the first observer report.')).toBeVisible();
});

test('share button uses the browser share API with the retained share link', async ({ page }) => {
  await page.addInitScript(() => {
    window.__shareCalls = [];
    navigator.share = async (payload) => {
      window.__shareCalls.push(payload);
    };
  });

  await page.goto('/app');
  await expect(page.locator('#session-code')).toContainText('MHC-', { timeout: 10000 });

  await page.getByRole('button', { name: 'Share' }).click();
  await expect(page.getByRole('button', { name: 'Shared' })).toBeVisible();

  const shareCalls = await page.evaluate(() => window.__shareCalls);
  expect(shareCalls).toHaveLength(1);
  expect(shareCalls[0].text).toBeUndefined();
  expect(shareCalls[0].url).toMatch(/^http:\/\/127\.0\.0\.1:3091\/share\/[0-9a-f-]+$/i);
});

test('changing the observer selection updates the target and regenerates the unused code', async ({ page }) => {
  await page.goto('/app');
  await page.locator('#observer-customization > summary').click();

  const sessionCode = page.locator('#session-code');
  await expect(sessionCode).toContainText('MHC-', { timeout: 10000 });
  const initialCode = await sessionCode.textContent();

  const observerOptions = page.locator('#observer-allowlist input[type="checkbox"]');
  await expect(observerOptions.first()).toBeVisible();
  const initialObserverCount = await observerOptions.count();
  expect(initialObserverCount).toBeGreaterThan(1);
  await observerOptions.nth(0).uncheck();

  await expect(page.locator('#expected-observers .observer-pill')).toHaveCount(1);
  await expect(sessionCode).not.toHaveText(initialCode || '', { timeout: 10000 });
  await expect(page.locator('#expected-source')).toContainText('Custom set');
});

async function captureOsmTiles(page) {
  const requests = [];
  // Intercept legacy subdomains too, so a regression fails without contacting OSM.
  await page.route(/^https:\/\/(?:[^./]+\.)?tile\.openstreetmap\.org\//, async (route) => {
    const request = route.request();
    requests.push({ url: request.url(), referer: await request.headerValue('referer') });
    await route.abort();
  });
  return requests;
}

async function expectOsmTiles(page, requests) {
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  const origin = `${new URL(page.url()).origin}/`;
  for (const request of requests) {
    expect(request.referer).toBe(origin);
    expect(request.url).toMatch(/^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/);
  }
  await expect(page.locator('#observer-map img.leaflet-tile').first()).toHaveAttribute('referrerpolicy', 'strict-origin');
}

test('light mode defers vector assets and ignores late renderer loads after a theme change', async ({ page }) => {
  const target = mapObserver(MAP_TEST_KEYS.target, 'Map target', 42, -71, 'Test');
  await page.addInitScript(() => localStorage.setItem('mesh-health-check-ui-theme', 'light'));
  const assets = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/vendor/maplibre')) assets.push(url.pathname);
  });
  await page.route('https://tile.openstreetmap.org/**', route => route.abort());
  await page.route('https://tiles.openfreemap.org/styles/dark', route => route.fulfill({ json: {
    version: 8, sources: {}, layers: [{ id: 'bg', type: 'background' }],
  } }));
  await openMockMapSession(page, [target], [target], '');
  await expect(page.locator('#observer-map .leaflet-marker-icon')).toHaveCount(1);
  expect(assets).toEqual([]);
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  await page.route('**/vendor/maplibre/maplibre-gl.mjs', async route => { await wait; await route.continue(); });
  const toggle = page.locator('#ui-theme-toggle');
  await toggle.click();
  await expect.poll(() => assets).toContain('/vendor/maplibre/maplibre-gl.mjs');
  await toggle.click();
  release();
  await page.waitForFunction(() => Boolean(window.L.maplibreGL));
  await expect(page.locator('#observer-map canvas')).toHaveCount(0);
  await toggle.click();
  await expect(page.locator('#observer-map canvas')).toHaveCount(1);
  expect(assets.filter(x => x.endsWith('/maplibre-gl.mjs'))).toHaveLength(1);
});

test('coverage map only plots observers targeted by the selected region', async ({ page }) => {
  const target = mapObserver(MAP_TEST_KEYS.target, 'Target Observer', 42.3601, -71.0589, 'BOS');
  const outside = mapObserver(MAP_TEST_KEYS.outside, 'Outside Observer', 48.8566, 2.3522, 'CDG');

  await openMockMapSession(page, [target, outside], [target]);

  await expect(page.locator('#map-observer-note')).toHaveText('0/1 mapped observers reached.');
  await expect(page.locator('#observer-map .leaflet-marker-icon')).toHaveCount(1);
});

test('coverage map omits observers with 0,0 coordinates', async ({ page }) => {
  const target = mapObserver(MAP_TEST_KEYS.target, 'Target Observer', 42.3601, -71.0589, 'BOS');
  const zero = mapObserver(MAP_TEST_KEYS.zero, 'Zero Observer', 0, 0, 'BOS');

  await openMockMapSession(page, [target, zero], [target, zero]);

  await expect(page.locator('#map-observer-note')).toHaveText('0/1 mapped observers reached.');
  await expect(page.locator('#observer-map .leaflet-marker-icon')).toHaveCount(1);
});

test('shared results send only the origin to OpenStreetMap, not the share ID or query', async ({ page, request }) => {
  const session = await request.post('/api/sessions', { data: {} });
  expect(session.status()).toBe(201);
  const { sharePath } = await session.json();
  expect(sharePath).toMatch(/^\/share\/.+/);
  await page.addInitScript(() => localStorage.setItem('mesh-health-check-ui-theme', 'light'));
  const osmRequests = await captureOsmTiles(page);
  const response = await page.goto(`${sharePath}?private=referrer-regression`);
  expect(response.headers()['referrer-policy']).toBe('no-referrer');
  await expectOsmTiles(page, osmRequests);
});

test('CARTO and OSM tiles send only the origin while the dashboard retains no-referrer', async ({ page }) => {
  const target = mapObserver(MAP_TEST_KEYS.target, 'Target Observer', 42.3601, -71.0589, 'BOS');
  const cartoRequests = [];
  const osmRequests = await captureOsmTiles(page);
  await page.route('https://*.basemaps.cartocdn.com/**', async (route) => {
    cartoRequests.push({ url: route.request().url(), referer: await route.request().headerValue('referer') });
    await route.abort();
  });

  await openMockMapSession(page, [target], [target]);
  await page.route('**/api/sessions', (route) => route.fulfill({ json: mapSession([target]) }));
  cartoRequests.length = 0;
  const response = await page.goto('/app?private=referrer-regression');
  expect(response.headers()['referrer-policy']).toBe('no-referrer');
  await expect.poll(() => cartoRequests.length).toBeGreaterThan(0);
  expect(cartoRequests[0].url).toContain('dark_all');
  expect(cartoRequests[0].url).toContain('key=test-carto-key');
  const origin = `${new URL(page.url()).origin}/`;
  expect(cartoRequests.every((request) => request.referer === origin)).toBe(true);
  await expect(page.locator('#observer-map canvas.maplibregl-canvas')).toHaveCount(0);
  await expect(page.locator('#observer-map img.leaflet-tile').first()).toHaveAttribute('referrerpolicy', 'strict-origin');

  await page.locator('#ui-theme-toggle').click();
  await expectOsmTiles(page, osmRequests);
});

test('keyless dark map renders with real MapLibre and releases canvases on theme changes', async ({ page }) => {
  const target = mapObserver(MAP_TEST_KEYS.target, 'Target Observer', 42.3601, -71.0589, 'BOS');
  const errors = [];
  const violations = [];
  const workers = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.cspViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => window.cspViolations.push(event.violatedDirective));
  });
  // Only the provider response is deterministic: renderer, bridge, worker and Leaflet are real.
  await page.route('https://tiles.openfreemap.org/styles/dark', (route) => route.fulfill({ json: {
    version: 8,
    sources: { untrusted: { type: 'geojson', data: { type: 'FeatureCollection', features: [] },
      attribution: '<details open onload="1" ontoggle="window.__attributionXss=true">Untrusted source attribution</details>',
    } },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#101820' } },
      { id: 'empty-points', type: 'circle', source: 'untrusted' },
    ],
  } }));
  await captureMap(page);
  await openMockMapSession(page, [target], [target], '');
  await expect(page.locator('#observer-map canvas.maplibregl-canvas')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => {
    let loaded = false;
    window.testMap.eachLayer((layer) => { if (layer.getMaplibreMap) loaded = layer.getMaplibreMap().loaded(); });
    return loaded;
  })).toBe(true);
  expect(workers.length).toBeGreaterThan(0);
  expect(workers.every((url) => {
    const worker = new URL(url);
    return worker.pathname === '/vendor/maplibre/maplibre-gl-worker.mjs' && worker.search === '?v=6.22.0';
  })).toBe(true);
  await expect(page.locator('.leaflet-control-attribution')).toContainText('OpenFreeMap');
  await expect(page.locator('.leaflet-control-attribution')).toContainText('OpenMapTiles');
  // Keep provider attribution outside the DOM even with the patched renderer.
  await expect(page.locator('#observer-map .maplibregl-ctrl-attrib, #observer-map details')).toHaveCount(0);
  await expect(page.locator('.leaflet-control-attribution')).not.toContainText('Untrusted source attribution');
  expect(await page.evaluate(() => window.__attributionXss)).toBeUndefined();
  for (let i = 0; i < 2; i += 1) {
    await page.locator('#ui-theme-toggle').click();
    await expect(page.locator('#observer-map canvas')).toHaveCount(0);
    await expect(page.locator('.leaflet-control-attribution')).not.toContainText('OpenFreeMap');
    await page.locator('#ui-theme-toggle').click();
    await expect(page.locator('#observer-map canvas')).toHaveCount(1);
  }
  await expect(page.locator('#observer-map .leaflet-marker-icon')).toHaveCount(1);
  await page.locator('#observer-map .leaflet-marker-icon').click();
  await expect(page.locator('.leaflet-popup')).toContainText(target.label);
  await page.evaluate(() => { window.testMap.panBy([30, 20], { animate: false }); window.testMap.setZoom(9, { animate: false }); });
  expect((await mappedState(page)).markers[0].popup).toContain(target.label);
  violations.push(...await page.evaluate(() => window.cspViolations));
  expect(violations).toEqual([]);
  expect(errors).toEqual([]);
});

for (const failure of ['unsupported WebGL', 'bridge factory', 'renderer construction', 'renderer loading', 'bridge loading', 'provider']) {
  test(`dark map falls back to OSM after ${failure} failure without losing Leaflet interactions`, async ({ page }) => {
    const target = mapObserver(MAP_TEST_KEYS.target, 'Fallback Observer', 42.3601, -71.0589, 'BOS');
    const errors = [];
    const osmRequests = await captureOsmTiles(page);
    page.on('pageerror', (error) => errors.push(error.message));
    if (failure === 'unsupported WebGL') {
      await page.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (type, ...args) {
          return /webgl/.test(type) ? null : original.call(this, type, ...args);
        };
      });
    }
    if (failure === 'renderer loading' || failure === 'bridge loading') {
      await page.route(failure === 'renderer loading'
        ? '**/vendor/maplibre/maplibre-gl.mjs' : '**/vendor/maplibre-leaflet/leaflet-maplibre-gl.js', (route) => route.abort());
    }
    if (failure === 'renderer construction' || failure === 'bridge factory') {
      const asset = failure === 'renderer construction'
        ? '**/map-renderer.js' : '**/vendor/maplibre-leaflet/leaflet-maplibre-gl.js';
      await page.route(asset, async (route) => {
        const response = await route.fetch();
        const injection = failure === 'renderer construction'
          ? 'window.maplibregl.Map = function () { window.__failureInjected = true; throw new Error("injected renderer failure"); };'
          : 'L.maplibreGL = function () { window.__failureInjected = true; throw new Error("injected bridge failure"); };';
        const source = await response.text();
        const body = failure === 'renderer construction'
          ? source.replace("await import('/vendor/maplibre-leaflet/leaflet-maplibre-gl.js');", `${injection}\nawait import('/vendor/maplibre-leaflet/leaflet-maplibre-gl.js');`)
          : `${source}\n${injection}`;
        await route.fulfill({ response, body });
      });
    }
    await page.route('https://tiles.openfreemap.org/**', (route) => failure === 'provider'
      ? route.fulfill({ status: 503, body: 'Provider unavailable' })
      : route.fulfill({ json: { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#101820' } }] } }));
    await captureMap(page);
    await openMockMapSession(page, [target], [target], '');
    if (failure === 'renderer construction' || failure === 'bridge factory') {
      await expect.poll(() => page.evaluate(() => window.__failureInjected)).toBe(true);
    }
    await expectOsmTiles(page, osmRequests);
    await expect(page.locator('#observer-map canvas')).toHaveCount(0);
    await expect(page.locator('#observer-map .leaflet-gl-layer')).toHaveCount(0);
    await expect(page.locator('#observer-map .leaflet-marker-icon')).toHaveCount(1);
    await page.locator('#observer-map .leaflet-marker-icon').click();
    await expect(page.locator('.leaflet-popup')).toContainText(target.label);
    await page.evaluate(() => { window.testMap.panBy([20, 10], { animate: false }); window.testMap.setZoom(8, { animate: false }); });
    await expect(page.locator('.leaflet-control-attribution')).toContainText('OpenStreetMap');
    await expect(page.locator('.leaflet-control-attribution')).not.toContainText('OpenFreeMap');
    await expect(page.locator('body')).toHaveAttribute('data-ui-theme', 'dark');
    await page.waitForTimeout(250);
    expect(errors).toEqual([]);
  });
}

test('escapes untrusted observer labels in timeline and map popups', async ({ page }) => {
  const maliciousLabel = '<img src=x onerror="window.__meshHealthXssHit=true">Evil Observer';
  const observerKey = 'AF07FC2005E04D08DDA921E64985E62201BF974AE0B0E35084B804229ED11A2B';
  const now = Date.now();
  const session = {
    id: 'xss-session',
    code: 'MHC-XSS123',
    instructions: 'Send MHC-XSS123 to #health-check',
    status: 'active',
    createdAt: now,
    expiresAt: now + 600000,
    resultExpiresAt: now + 604800000,
    maxUses: 3,
    useCount: 1,
    usesRemaining: 2,
    expectedCount: 1,
    observedCount: 1,
    healthPercent: 100,
    healthLabel: 'VERY HEALTHY',
    messageHash: 'ABCDEF1234567890',
    messageBody: 'malicious label check',
    sender: 'Tester',
    channelName: 'health-check',
    shareUrl: 'http://127.0.0.1:3091/share/xss-session',
    expectedObserverSource: 'configured',
    expectedObservers: [{
      key: observerKey,
      hash: 'AF',
      label: maliciousLabel,
      seen: true,
    }],
    receipts: [{
      observerKey,
      observerHash: 'AF',
      observerShortKey: 'AF07FC...D11A2B',
      observerLabel: maliciousLabel,
      firstSeenAt: now,
      lastSeenAt: now,
      count: 1,
      messageHash: 'ABCDEF1234567890',
      rssi: -45,
      snr: 8,
      duration: 125,
      path: ['AF07'],
    }],
  };

  await page.addInitScript(() => {
    window.__meshHealthXssHit = false;
    window.WebSocket = class {
      addEventListener() {}
      close() {}
    };
  });
  await page.route('**/api/bootstrap', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        site: {
          title: 'MeshCore Observer Coverage',
          eyebrow: 'MeshCore Observer Coverage',
          headline: 'Check your mesh reach.',
          description: 'Generate a test code, send it to the configured channel, and watch observer coverage build in real time.',
          version: '1.3.5',
          coreScopeUrl: 'https://analyzer.example.test',
          repoUrl: 'https://github.com/yellowcooln/meshcore-health-check',
          changesUrl: 'https://github.com/yellowcooln/meshcore-health-check/blob/main/CHANGES.md',
        },
        mqtt: {
          connected: false,
          broker: 'mqtt.example.test',
          topics: ['meshcore/SITE/#'],
        },
        testChannel: {
          name: 'health-check',
          hash: '99',
        },
        turnstile: {
          enabled: false,
          verified: true,
        },
        defaultObserverSource: 'configured',
        defaultObservers: [{
          key: observerKey,
          hash: 'AF',
          label: maliciousLabel,
          name: maliciousLabel,
          shortKey: 'AF07FC...D11A2B',
          lat: 42.3601,
          lon: -71.0589,
          hasLocation: true,
          isActive: true,
          isRetained: true,
          packetCount: 1,
        }],
        observerDirectory: [{
          key: observerKey,
          hash: 'AF',
          label: maliciousLabel,
          name: maliciousLabel,
          shortKey: 'AF07FC...D11A2B',
          lat: 42.3601,
          lon: -71.0589,
          hasLocation: true,
          isActive: true,
          isRetained: true,
          packetCount: 1,
        }],
        observerStats: {
          activeCount: 1,
          windowSeconds: 900,
          configuredCount: 1,
          retentionSeconds: 0,
          topWindowDays: 7,
          topCount: 10,
          hashDisplayBytes: 1,
          distanceUnit: 'mi',
        },
        availableRegions: [],
        regionHierarchy: [],
        results: {
          retentionSeconds: 604800,
        },
      }),
    });
  });
  await page.route('**/api/sessions', async (route) => {
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify(session),
    });
  });

  await page.goto('/app');
  await expect(page.locator('#session-code')).toHaveText('MHC-XSS123');
  await expect(page.locator('#session-hash')).toHaveAttribute(
    'href',
    'https://analyzer.example.test/#/packets/abcdef1234567890',
  );
  await expect(page.locator('#receipt-timeline')).toContainText('Evil Observer');
  await expect(page.locator('#receipt-timeline img')).toHaveCount(0);
  await expect(page.locator('#receipts img')).toHaveCount(0);
  await expect(page.locator('#observer-allowlist img')).toHaveCount(0);

  await page.locator('.leaflet-marker-icon').first().click();
  await expect(page.locator('.leaflet-popup-content')).toContainText('Evil Observer');
  await expect(page.locator('.leaflet-popup-content img')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__meshHealthXssHit)).toBe(false);
});
