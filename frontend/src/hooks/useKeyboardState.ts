import { useEffect, useState, type RefObject } from "react";
import { Keyboard, Platform, type KeyboardEvent, type View } from "react-native";

export interface KeyboardState {
  keyboardVisible: boolean;
  keyboardHeight: number;
  keyboardScreenY: number | null;
}

/**
 * Suscribe de forma segura al estado del teclado virtual en nativo (Android/iOS).
 * En Web devuelve siempre valores inertes para no alterar layouts de escritorio o PWA.
 */
export function useKeyboardState(): KeyboardState {
  const [state, setState] = useState<KeyboardState>({
    keyboardVisible: false,
    keyboardHeight: 0,
    keyboardScreenY: null,
  });

  useEffect(() => {
    if (Platform.OS === "web") return;
    const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

    const onShow = (event: KeyboardEvent) => {
      setState({
        keyboardVisible: true,
        keyboardHeight: Math.max(0, Math.round(event.endCoordinates?.height ?? 0)),
        keyboardScreenY:
          typeof event.endCoordinates?.screenY === "number" ? event.endCoordinates.screenY : null,
      });
    };
    const onHide = () => {
      setState({ keyboardVisible: false, keyboardHeight: 0, keyboardScreenY: null });
    };

    const showSub = Keyboard.addListener(showEvent, onShow);
    const hideSub = Keyboard.addListener(hideEvent, onHide);
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  return state;
}

/**
 * Calcula los píxeles exactos en que el teclado de Android solapa al contenedor actual.
 * - Si `softwareKeyboardLayoutMode: "resize"` ya encogió el contenedor por encima del teclado,
 *   devuelve `0` evitando doble relleno.
 * - Si el modo edge-to-edge o un `Modal` mantuvo el contenedor detrás del teclado, devuelve
 *   el solapamiento exacto para aplicarlo como `paddingBottom` al `ScrollView`.
 */
export function useKeyboardOverlap(containerRef: RefObject<View | null>): {
  keyboardVisible: boolean;
  overlap: number;
} {
  const { keyboardVisible, keyboardHeight, keyboardScreenY } = useKeyboardState();
  const [overlap, setOverlap] = useState(0);

  useEffect(() => {
    if (Platform.OS !== "android" || !keyboardVisible) {
      setOverlap(0);
      return;
    }
    const measure = () => {
      const node = containerRef.current;
      if (!node || typeof node.measureInWindow !== "function" || keyboardScreenY == null) {
        setOverlap(keyboardHeight);
        return;
      }
      node.measureInWindow((_x, y, _width, height) => {
        const containerBottom = y + height;
        const delta = Math.max(0, Math.ceil(containerBottom - keyboardScreenY));
        setOverlap(delta);
      });
    };

    // Espera un frame para dar tiempo a que Android `adjustResize` complete su layout si aplica.
    const raf = requestAnimationFrame(measure);
    const timer = setTimeout(measure, 80);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
  }, [containerRef, keyboardVisible, keyboardHeight, keyboardScreenY]);

  return { keyboardVisible, overlap };
}

