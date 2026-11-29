// The probe of a kept clip (SPEC_CLIPPER.md, «Скрипты страницы по
// требованию», СП3; «Доработки после живого просмотра», Р7). Background
// registers this script for every page only while some tab keeps the clip of
// its overlay, and takes it away with the last clip. A new document, and a
// document back from the history cache, asks background for the clip of its
// tab; background answers only the tab that keeps one. Nothing else runs here.
(() => {
  "use strict";
  if (window.top !== window) return;

  function askForKeptClip() {
    try {
      chrome.runtime.sendMessage({ target: "background", action: "restoreOpenClip" }, () => {
        // No answer is news here: the tab keeps no clip, or the worker is
        // starting and the tab's next document asks again.
        void chrome.runtime.lastError;
      });
    } catch {
      // The extension reloaded under the page; its new worker brings the kept
      // clips back itself (К4).
    }
  }

  askForKeptClip();
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) askForKeptClip();
  });
})();
