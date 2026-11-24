// The layer each Mine surface on a page lies in: the clipper's window, the
// crop's layer and the crop's notice (SPEC_CLIPPER.md, «Клиппер поверх
// модального окна страницы», М1 to М8). A modal window of the page lies in
// the browser's top layer, above any z-index, and makes everything outside it
// inert. While the page shows one, a layer people press is a modal <dialog>
// opened after it, above it and pressable; a notice, which nobody presses, is
// a manual popover shown after it, above it, and leaves the page's window
// working (М7). Without a modal window on the page, either is an ordinary
// element and the page under it keeps working. Shared by the content scripts
// and the clipper.
(function (root) {
  "use strict";

  /** The attribute that marks the layer's element in its shadow tree. */
  const LAYER_ATTRIBUTE = "data-mine-top-layer";

  // The layer's look in its own shadow tree, where no rule of the page
  // reaches it or its backdrop (М4). `all: initial` drops the browser's look
  // of a dialog and of a popover (border, padding, background, the centred
  // box), and keeps a notice shown when it is not in the top layer. `visibility: inherit` keeps the host's hide for a capture working:
  // `all: initial` alone would make the layer visible under a hidden host.
  // The layer passes the pointer on; its content takes it where it needs to.
  const LAYER_CSS = `
[${LAYER_ATTRIBUTE}] {
  all: initial;
  display: block;
  position: fixed;
  inset: 0;
  visibility: inherit;
  pointer-events: none;
}
[${LAYER_ATTRIBUTE}]::backdrop {
  background: transparent;
}
`;

  /// Whether the page shows a modal window: a dialog opened with
  /// `showModal()` or an element in full screen. Mine's own layers lie in
  /// shadow trees, which the document's query does not enter (М2).
  /** @param {Document} document */
  function pageHasModal(document) {
    return document.querySelector(":modal") !== null;
  }

  /**
   * How a layer stands over a modal window of the page: a <dialog> people
   * press, opened modal, or a notice nobody presses, a manual popover that
   * leaves the page's window working.
   * @typedef {{
   *   element: HTMLElement,
   *   isOver: () => boolean,
   *   showOver: () => void,
   *   showInPage: () => void,
   *   hide: () => void,
   * }} LayerKind
   */

  /**
   * @param {Document} document
   * @returns {LayerKind}
   */
  function pressableKind(document) {
    const dialog = document.createElement("dialog");
    const isOver = () => dialog.matches(":modal");
    return {
      element: dialog,
      isOver,
      // The close and the opening run in one task, before a frame.
      showOver: () => {
        if (dialog.open) dialog.close();
        dialog.showModal();
      },
      showInPage: () => {
        if (isOver()) dialog.close();
        if (!dialog.open) dialog.setAttribute("open", "");
      },
      hide: () => {
        if (isOver()) dialog.close();
      },
    };
  }

  /**
   * @param {Document} document
   * @returns {LayerKind}
   */
  function noticeKind(document) {
    const notice = document.createElement("div");
    notice.setAttribute("popover", "manual");
    const isOver = () => notice.matches(":popover-open");
    return {
      element: notice,
      isOver,
      showOver: () => {
        if (isOver()) notice.hidePopover();
        notice.showPopover();
      },
      showInPage: () => {
        if (isOver()) notice.hidePopover();
      },
      hide: () => {
        if (isOver()) notice.hidePopover();
      },
    };
  }

  /**
   * A layer people press in `shadowRoot`: the clipper's window, the crop's
   * layer. The caller puts its content into `element`, connects the shadow's
   * host and then calls `follow()`. `place()` puts the layer back over the
   * page after its host came back into the document (Р6). `release()` comes
   * before the host's removal: a modal layer gives the keyboard back where it
   * was before it opened (М6).
   * @param {ShadowRoot} shadowRoot
   * @returns {import("./topLayer.types").MineLayer}
   */
  function create(shadowRoot) {
    return layerOf(shadowRoot, pressableKind(shadowRoot.ownerDocument));
  }

  /**
   * A notice in `shadowRoot`, used like `create`: over a modal window of the
   * page it is seen and the page's window stays pressable (М7).
   * @param {ShadowRoot} shadowRoot
   * @returns {import("./topLayer.types").MineLayer}
   */
  function createNotice(shadowRoot) {
    return layerOf(shadowRoot, noticeKind(shadowRoot.ownerDocument));
  }

  /**
   * @param {ShadowRoot} shadowRoot
   * @param {LayerKind} kind
   * @returns {import("./topLayer.types").MineLayer}
   */
  function layerOf(shadowRoot, kind) {
    const document = shadowRoot.ownerDocument;
    const view = /** @type {Window & typeof globalThis} */ (document.defaultView);
    const element = kind.element;
    element.setAttribute(LAYER_ATTRIBUTE, "");
    shadowRoot.appendChild(element);
    let following = false;
    let released = false;
    const observer = new view.MutationObserver(onPageDialogs);

    // Only a pressable layer is ever modal.
    function isModal() {
      return element.matches(":modal");
    }

    /// `raise`: a window of the page opened above the layer since.
    /** @param {boolean} raise */
    function place(raise = false) {
      if (released || !following || !element.isConnected) return;
      if (!pageHasModal(document)) kind.showInPage();
      else if (raise || !kind.isOver()) kind.showOver();
    }

    /// A dialog of the page opened or closed (М3).
    /** @param {MutationRecord[]} records */
    function onPageDialogs(records) {
      place(records.some((record) => record.oldValue === null
        && /** @type {Element} */ (record.target).matches(":modal")));
    }

    // An element of the page went full screen and lies above the layer now,
    // or left full screen.
    function onFullscreen() {
      place(document.fullscreenElement !== null);
    }

    // Escape at a modal window is also the browser's request to close it.
    // Chromium makes that request uncancellable when no click came since the
    // last one and then closes every modal window opened without a click
    // between them: the clipper and the page's window at once (М5). The
    // panel's own Escape has run by the time the key reaches the layer; the
    // page under the layer is inert and does not hear it.
    /** @param {KeyboardEvent} event */
    function onLayerKey(event) {
      if (event.key !== "Escape" || event.isComposing || !isModal()) return;
      event.preventDefault();
      event.stopPropagation();
    }

    // An Escape outside the layer, the keyboard on the body, would close the
    // layer the same way; it stays the page's.
    /** @param {KeyboardEvent} event */
    function onWindowKey(event) {
      if (event.key !== "Escape" || event.isComposing || !isModal()) return;
      if (!event.composedPath().includes(element)) event.preventDefault();
    }

    element.addEventListener("keydown", onLayerKey);
    // The browser's other requests to close (an accessibility gesture) do
    // not close the layer either; one it closes or hides anyway is placed
    // again. A layer that closes or hides itself is shown again by then.
    element.addEventListener("cancel", (event) => event.preventDefault());
    element.addEventListener("close", () => {
      if (!kind.isOver() && !element.hasAttribute("open")) place();
    });
    element.addEventListener("toggle", () => {
      if (!kind.isOver()) place();
    });

    function follow() {
      if (released || following) return;
      following = true;
      observer.observe(document, { subtree: true, attributes: true, attributeFilter: ["open"], attributeOldValue: true });
      document.addEventListener("fullscreenchange", onFullscreen);
      view.addEventListener("keydown", onWindowKey, true);
      place();
    }

    function release() {
      if (released) return;
      released = true;
      observer.disconnect();
      document.removeEventListener("fullscreenchange", onFullscreen);
      view.removeEventListener("keydown", onWindowKey, true);
      kind.hide();
    }

    return { element, follow, place: () => place(), release };
  }

  root.MineTopLayer = Object.freeze({ LAYER_ATTRIBUTE, LAYER_CSS, pageHasModal, create, createNotice });
})(globalThis);
