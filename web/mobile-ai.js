// A narrow pixel-processing surface for the native reader. Source parsing and
// image requests happen in the Kotlin SDK; this page receives already-read bytes.
import { validateMobileAIMessage } from "./core/mobile-ai-contract.js";
import {
  translatePage,
  clearTranslator,
  onTranslatorStatus,
} from "./core/translate/engine.js";
import { attachOverlay } from "./core/translate/overlay.js";
import {
  colorizePage,
  clearColorizeCache,
  onColorizeStatus,
} from "./core/colorize/engine.js";
const image = document.querySelector("#image"),
  page = document.querySelector("#page");
let current = null,
  overlay = null;
const send = (type, fields = {}, id = current?.id) =>
  window.ReactNativeWebView?.postMessage(
    JSON.stringify({ version: 1, id, type, ...fields }),
  );
const active = (job) => current === job && !job.controller.signal.aborted;
function size() {
  if (!current || !image.naturalWidth) return;
  const w =
    current.options.fit === "fill"
      ? innerWidth
      : Math.min(
          innerWidth,
          (innerHeight * image.naturalWidth) / image.naturalHeight,
        );
  page.style.width = `${w}px`;
  page.style.height = `${current.options.fit === "fill" ? innerHeight : (w * image.naturalHeight) / image.naturalWidth}px`;
}
window.addEventListener("resize", size);
function cancel() {
  if (current) current.controller.abort();
  current = null;
  overlay?.destroy();
  overlay = null;
  image.removeAttribute("src");
  clearTranslator();
  clearColorizeCache();
}
async function load(url, job) {
  image.src = url;
  await image.decode();
  if (!active(job)) throw new DOMException("Cancelled", "AbortError");
  size();
}
function status(message) {
  if (current)
    send("status", {
      message:
        typeof message === "string"
          ? message
          : message?.label || message?.stage || "Processing page…",
    });
}
onTranslatorStatus(status);
onColorizeStatus(status);
async function process(input) {
  cancel();
  const job = { ...input, controller: new AbortController() };
  current = job;
  try {
    const { options } = job;
    page.classList.toggle("plain-lettering", !options.lettering);
    image.style.filter = `contrast(${options.contrast}) saturate(${options.saturation}) hue-rotate(${options.hue}deg)`;
    await load(job.image, job);
    if (options.contrast !== 1 || options.saturation !== 1 || options.hue !== 0)
      send("display");
    if (options.colorize) {
      status("Preparing colorizer model…");
      const colored = await colorizePage(
        job.image,
        {},
        { signal: job.controller.signal, priority: 100 },
      );
      await load(colored, job);
      send("display");
    }
    if (options.translate || options.ocr) {
      overlay = attachOverlay(image);
      const result = await translatePage({
        url: job.image,
        headers: {},
        source: options.source,
        target: options.target,
        title: job.title,
        ocrOnly: !options.translate,
        aiOverride: options.ai,
        signal: job.controller.signal,
        shouldProcess: () => active(job),
        onUpdate: (update) => {
          if (!active(job)) return;
          if (options.translate)
            overlay.setBlocks(update.blocks, update.texts, update.progress);
          if (update.progress) status(update.progress);
        },
      });
      if (!active(job)) return;
      if (options.translate) {
        overlay.setBlocks(result.blocks, result.texts, null);
        send("display");
      }
      if (options.ocr)
        send("text", {
          text: (options.translate
            ? result.texts
            : result.blocks.map((block) => block.text)
          )
            .filter(Boolean)
            .join("\n"),
        });
    }
    if (active(job)) status("Page tools ready");
  } catch (error) {
    if (active(job) && error?.name !== "AbortError")
      send("error", {
        message:
          error?.message ||
          "Page processing failed. The original page is available.",
      });
  }
}
function receive(event) {
  if (
    (event.origin && event.origin !== location.origin) ||
    (event.source && event.source !== window)
  )
    return;
  let input;
  try {
    if (typeof event.data !== "string" || event.data.length > 36 * 1024 * 1024)
      return;
    input = JSON.parse(event.data);
    input = validateMobileAIMessage(input);
  } catch (error) {
    send(
      "error",
      { message: error.message },
      typeof input?.id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(input.id)
        ? input.id
        : undefined,
    );
    return;
  }
  if (input.type === "cancel") {
    if (current?.id === input.id) cancel();
    return;
  }
  if (current?.id === input.id) return;
  void process(input);
}
window.addEventListener("message", receive);
document.addEventListener("message", receive);
window.addEventListener("pagehide", cancel);
send("ready");
