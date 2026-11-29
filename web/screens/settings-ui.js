// screens/settings-ui.js — the row and field layout shared by every Settings
// section, including sections a host supplies itself (screens/settings-sections.js).
import { el, infoDot } from '../core/ui.js';

export function field(label, control, hint) {
  return el('div', { class: 'field' },
    label ? el('label', null, label) : null,
    control,
    hint ? el('span', { class: 'hint' }, hint) : null,
  );
}

// settingRow(name, sub, control) — `sub` may be a short string (rendered
// beneath the name) or, to keep the row terse, an { info: '…' } object that
// tucks the explanation behind a small circled "!".
//
// The row auto-adapts to whatever control it's given so every case lays out
// sanely — small controls (switch, button, dropdown) sit inline on the right;
// wide/typed controls (text/URL/password inputs, textareas) drop onto their own
// full-width line under the label instead of being crushed into the right slot.
function controlLayout(node) {
  if (!node || !node.tagName) return 'inline';
  const tag = node.tagName.toLowerCase();
  if (tag === 'textarea') return 'block';
  if (tag === 'input') {
    const t = (node.getAttribute('type') || 'text').toLowerCase();
    // typed fields want the whole row; toggles/sliders/swatches stay inline.
    return ['checkbox', 'radio', 'range', 'color', 'button', 'submit', 'reset', 'file'].includes(t)
      ? 'inline' : 'block';
  }
  // helper-built filled fields carry the `.input` class on the element itself.
  if (node.classList && node.classList.contains('input')) return 'block';
  return 'inline';
}
export function settingRow(name, sub, control) {
  const info = sub && typeof sub === 'object' && sub.info ? sub.info : null;
  const layout = controlLayout(control);
  return el('div', { class: 'setting-row' + (layout === 'block' ? ' setting-row--stack' : '') },
    el('div', { class: 'row-main' },
      el('div', { class: 'name' }, name, info ? infoDot(info) : null),
      (sub && !info) ? el('div', { class: 'sub' }, sub) : null,
    ),
    control ? el('div', { class: 'row-actions' }, control) : null,
  );
}

export function switchToggle(checked, onToggle) {
  const input = el('input', { type: 'checkbox' });
  input.checked = !!checked;
  input.addEventListener('change', () => onToggle(input.checked));
  return el('label', { class: 'switch' }, input, el('span', { class: 'slider' }));
}
