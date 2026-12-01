import { useEffect } from 'react';
import { Platform } from 'react-native';

let ScreenCapture = null;
if (Platform.OS !== 'web') {
  try {
    ScreenCapture = require('expo-screen-capture');
  } catch {}
}

/**
 * Prevents screenshots & screen recording on Android/iOS while `enabled` is true.
 * On web, disables text selection/context menu as a deterrent.
 */
export function useBlockScreenshots(enabled = true) {
  useEffect(() => {
    if (!enabled) return;

    if (Platform.OS === 'web') {
      if (typeof document === 'undefined') return;
      const preventContext = (e) => e.preventDefault();
      document.addEventListener('contextmenu', preventContext);
      return () => {
        document.removeEventListener('contextmenu', preventContext);
      };
    }

    if (ScreenCapture && typeof ScreenCapture.preventScreenCaptureAsync === 'function') {
      const tag = `studyhack_block_${Date.now()}`;
      ScreenCapture.preventScreenCaptureAsync(tag).catch(() => {});
      return () => {
        if (typeof ScreenCapture.allowScreenCaptureAsync === 'function') {
          ScreenCapture.allowScreenCaptureAsync(tag).catch(() => {});
        }
      };
    }
  }, [enabled]);
}
