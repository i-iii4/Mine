/** The layer one Mine surface on a page lies in (SPEC_CLIPPER.md, «Клиппер поверх модального окна страницы»). */
export interface MineLayer {
  /** The layer's element (a <dialog>, or a manual popover for a notice), in the shadow tree it was made in; the surface goes inside it. */
  readonly element: HTMLElement;
  /** Places the layer and follows the page's modal windows from now on; the host is in the document. */
  follow(): void;
  /** Places the layer again, after its host came back into the document. */
  place(): void;
  /** Stops following the page and closes a modal layer, before the host is removed. */
  release(): void;
}

declare global {
  var MineTopLayer: Readonly<{
    /** The attribute that marks the layer's element. */
    LAYER_ATTRIBUTE: string;
    /** The layer's look, for the stylesheet of its shadow tree. */
    LAYER_CSS: string;
    /** Whether the page shows a modal window (`:modal` in its document). */
    pageHasModal(document: Document): boolean;
    /** A layer people press in `shadowRoot`: modal over a modal window of the page. */
    create(shadowRoot: ShadowRoot): MineLayer;
    /** A notice in `shadowRoot`: a manual popover over a modal window of the page, which stays pressable. */
    createNotice(shadowRoot: ShadowRoot): MineLayer;
  }>;
}
