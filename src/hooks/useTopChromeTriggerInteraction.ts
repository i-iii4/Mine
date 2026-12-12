import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

type InputModality = "pointer" | "keyboard";

interface UseTopChromeTriggerInteractionOptions {
  /** The menu opens on the click, not on the press: a press that drags the
   *  window by the row the trigger stands in opens nothing (SPEC_TABS.md,
   *  В88). The row's own gesture drops the click of such a press
   *  (useChromeDragGesture.ts). */
  deferPointerOpen?: boolean;
  onPointerOpen?: () => void;
}

function isModifierOnlyKey(key: string): boolean {
  return key === "Alt" || key === "Control" || key === "Meta" || key === "Shift";
}

function isMenuOpenKey(key: string): boolean {
  return key === "Enter" || key === " " || key === "ArrowDown" || key === "ArrowUp";
}

export function useTopChromeTriggerInteraction({
  deferPointerOpen = false,
  onPointerOpen,
}: UseTopChromeTriggerInteractionOptions = {}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const lastInputModalityRef = useRef<InputModality>("pointer");
  const openModalityRef = useRef<InputModality>("pointer");
  const [keyboardFocus, setKeyboardFocus] = useState(false);

  useEffect(() => {
    const handlePointerInput = () => {
      lastInputModalityRef.current = "pointer";
    };
    const handleKeyboardInput = (event: KeyboardEvent) => {
      if (isModifierOnlyKey(event.key)) return;
      lastInputModalityRef.current = "keyboard";
    };

    window.addEventListener("pointerdown", handlePointerInput, true);
    window.addEventListener("keydown", handleKeyboardInput, true);
    return () => {
      window.removeEventListener("pointerdown", handlePointerInput, true);
      window.removeEventListener("keydown", handleKeyboardInput, true);
    };
  }, []);

  const handlePointerDownCapture = useCallback((event: ReactPointerEvent<HTMLButtonElement>) => {
    lastInputModalityRef.current = "pointer";
    openModalityRef.current = "pointer";
    setKeyboardFocus(false);
    if (deferPointerOpen && event.button === 0 && !event.defaultPrevented) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, [deferPointerOpen]);

  const handleClickCapture = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (event.defaultPrevented) return;
    if (!deferPointerOpen || lastInputModalityRef.current !== "pointer") return;

    event.preventDefault();
    event.stopPropagation();
    openModalityRef.current = "pointer";
    onPointerOpen?.();
  }, [deferPointerOpen, onPointerOpen]);

  const handleKeyDownCapture = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (isModifierOnlyKey(event.key)) return;
    lastInputModalityRef.current = "keyboard";
    setKeyboardFocus(true);
    if (isMenuOpenKey(event.key)) {
      openModalityRef.current = "keyboard";
    }
  }, []);

  const handleFocus = useCallback((_event: ReactFocusEvent<HTMLButtonElement>) => {
    setKeyboardFocus(lastInputModalityRef.current === "keyboard");
  }, []);

  const handleBlur = useCallback((_event: ReactFocusEvent<HTMLButtonElement>) => {
    setKeyboardFocus(false);
  }, []);

  const handleCloseAutoFocus = useCallback((event: Event) => {
    if (openModalityRef.current === "keyboard") {
      setKeyboardFocus(true);
      return;
    }

    event.preventDefault();
    triggerRef.current?.blur();
    setKeyboardFocus(false);
  }, []);

  return {
    keyboardFocus,
    handleCloseAutoFocus,
    triggerProps: {
      ref: triggerRef,
      "data-top-chrome-keyboard-focus": keyboardFocus ? "true" : undefined,
      onClickCapture: handleClickCapture,
      onPointerDownCapture: handlePointerDownCapture,
      onKeyDownCapture: handleKeyDownCapture,
      onFocus: handleFocus,
      onBlur: handleBlur,
    },
  };
}
