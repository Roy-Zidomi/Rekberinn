import { useSyncExternalStore } from 'react';

function subscribeNever(): () => void {
  return () => undefined;
}

/**
 * A value only the browser knows, such as the page's origin or whether the Web Share API exists.
 * Rendering on the server, and hydrating, use `fallback`. `read` must return a stable value.
 */
export function useBrowserValue<T>(read: () => T, fallback: T): T {
  return useSyncExternalStore(subscribeNever, read, () => fallback);
}
