// iPadOS can identify as macOS when Safari requests desktop websites.
export function isIOSDevice(device = globalThis.navigator) {
  return /iPad|iPhone|iPod/.test(device?.userAgent || '')
    || (/Mac/.test(device?.platform || '') && Number(device?.maxTouchPoints) > 1);
}

export function resolveInterfaceLayout(preference, device = globalThis.navigator) {
  if (preference === 'IOS_GLASS' || preference === 'STANDARD') return preference;
  return isIOSDevice(device) ? 'IOS_GLASS' : 'STANDARD';
}
