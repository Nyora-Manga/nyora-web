// Versioned, image-only contract shared with the native reader. No source routes.
export function validateMobileAIMessage(input) {
  if (!input || input.version !== 1 || !/^[a-zA-Z0-9_-]{1,64}$/.test(String(input.id || ''))) throw Error('Invalid bridge message');
  if (input.type === 'cancel') return { version: 1, id: String(input.id), type: 'cancel' };
  if (input.type !== 'process') throw Error('Unsupported bridge command');
  if (typeof input.image !== 'string' || input.image.length > 36 * 1024 * 1024 || !/^data:image\/(png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(input.image)) throw Error('Expected bounded image bytes');
  const opts = input.options || {}, language = value => /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(value);
  if ((opts.source && !language(opts.source)) || (opts.target && !language(opts.target))) throw Error('Invalid language');
  return { version: 1, id: String(input.id), type: 'process', image: input.image, title: String(input.title || '').slice(0, 500), options: { translate: opts.translate === true, colorize: opts.colorize === true, ocr: opts.ocr === true, lettering: opts.lettering !== false, source: opts.source || 'ja', target: opts.target || 'en', fit: opts.fit === 'fill' ? 'fill' : 'contain', contrast: Math.max(0.2,Math.min(2,Number(opts.contrast)||1)), saturation: Number.isFinite(opts.saturation)?Math.max(0,Math.min(3,opts.saturation)):1, hue: Number.isFinite(opts.hue)?Math.max(-180,Math.min(180,opts.hue)):0 } };
}
