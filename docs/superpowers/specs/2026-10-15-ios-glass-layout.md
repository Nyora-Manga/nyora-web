# iOS Glass layout

Nyora Web gets a device-aware iOS layout over its existing screens and data.
Automatic selects it on iPhone, iPod touch, and iPad, including Safari's desktop
user agent on touch-capable iPads. Appearance settings allow Automatic,
Standard, and iOS Glass; the choice persists and applies without reloading.

The composition uses the system rounded display face for large page titles and
the system text face for controls. Neutral ink (#16161b), mist (#f5f5f7), white
(#ffffff), charcoal (#111114), and graphite (#202024) form light and dark
surfaces. The user's selected accent remains the interactive color.

The signature is a floating translucent navigation dock with a softly raised
selected tab. The header floats in a glass capsule with a lit rim, subtle
shadow, and a top-edge fade over scrolling content. Round search/menu controls
and a compact page title serve phones; iPads use the same capsule around the
page context and search control. Covers sit on the content canvas; glass is reserved
for navigation and reader controls. Sheets use solid surfaces for readability.
Settings use inset groups. Larger
iPad windows use the existing sidebar structure with the same glass material.

All routes, reader gestures, source filters, library actions, and storage APIs
remain shared. The existing viewport breakpoint continues to choose between
the phone shell and the wide shell independently of visual layout.

The implementation must cover safe-area insets, 44px touch targets, light/dark
themes, reduced motion, reduced transparency, increased contrast, unsupported
backdrop filtering, and the existing background-blur preference. Reader pages
remain unobscured when controls are hidden. Search inputs must avoid iOS focus
zoom and the dock must not compete with the software keyboard.

Verification: unit tests for device detection, explicit preferences, and
pre-paint consistency; browser checks in Chromium and WebKit for routing,
appearance persistence, phone/tablet widths, sheets, reader, accessibility
fallbacks, and screenshots. Run the existing mobile/desktop suites and the
production build. Include the new stylesheet in asset hashing and SW caching.
