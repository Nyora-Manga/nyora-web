import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { isIOSDevice, resolveInterfaceLayout } from '../web/core/interface-layout.js';

const devices = {
  iPhone: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 },
  iPad: { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', platform: 'iPad', maxTouchPoints: 5 },
  desktopIPad: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)', platform: 'MacIntel', maxTouchPoints: 5 },
  mac: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)', platform: 'MacIntel', maxTouchPoints: 0 },
  android: { userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel)', platform: 'Linux armv8l', maxTouchPoints: 5 },
  windowsTouch: { userAgent: 'Mozilla/5.0 (Windows NT 10.0)', platform: 'Win32', maxTouchPoints: 10 },
};
const preflight = await readFile(new URL('../web/boot/theme.js', import.meta.url), 'utf8');
function boot(device, preferences) {
  const attributes = {};
  runInNewContext(preflight, {
    navigator: device,
    localStorage: { getItem: () => preferences },
    document: { documentElement: { setAttribute: (key, value) => { attributes[key] = value; } } },
    window: { matchMedia: () => ({ matches: true }) },
  });
  return attributes;
}

test('automatic layout distinguishes iOS and desktop-mode iPad from other touch devices', () => {
  for (const [name, device] of Object.entries(devices)) {
    assert.equal(isIOSDevice(device), ['iPhone', 'iPad', 'desktopIPad'].includes(name), name);
  }
});
test('explicit layout wins over device detection', () => {
  assert.equal(resolveInterfaceLayout('STANDARD', devices.iPhone), 'STANDARD');
  assert.equal(resolveInterfaceLayout('IOS_GLASS', devices.mac), 'IOS_GLASS');
});
test('unknown and missing layout preferences fall back to automatic', () => {
  assert.equal(resolveInterfaceLayout('unknown', devices.iPhone), 'IOS_GLASS');
  assert.equal(resolveInterfaceLayout(undefined, devices.android), 'STANDARD');
  assert.equal(isIOSDevice(null), false);
});
test('pre-paint and runtime layouts agree for each device and preference', () => {
  for (const device of Object.values(devices)) {
    for (const preference of [undefined, 'AUTO', 'STANDARD', 'IOS_GLASS', 'unknown']) {
      assert.equal(boot(device, JSON.stringify({ interfaceLayout: preference }))['data-ui-layout'], resolveInterfaceLayout(preference, device));
    }
  }
});
test('corrupt or unavailable preferences still give iOS its layout', () => {
  for (const value of ['{broken', 'null', null]) {
    assert.equal(boot(devices.iPhone, value)['data-ui-layout'], 'IOS_GLASS');
  }
});
