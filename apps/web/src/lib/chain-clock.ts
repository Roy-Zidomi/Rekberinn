/**
 * Clocks for countdowns. Escrow deadlines are checked against block time, which on a local chain
 * can run ahead of the wall clock, so the app counts from the latest block.
 */
import { useSyncExternalStore } from 'react';
import { useBlock } from 'wagmi';

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let nowSeconds = 0;

function readNow(): number {
  if (nowSeconds === 0) nowSeconds = Math.floor(Date.now() / 1000);
  return nowSeconds;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(() => {
    nowSeconds = Math.floor(Date.now() / 1000);
    for (const notify of listeners) notify();
  }, 1_000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
      nowSeconds = 0;
    }
  };
}

/** Wall-clock Unix seconds, ticking every second; null while rendering on the server. */
export function useNow(): number | null {
  return useSyncExternalStore(subscribe, readNow, () => null);
}

/**
 * The chain's clock in Unix seconds: the latest block's timestamp plus the seconds since it
 * arrived. Null until the first block is read.
 */
export function useChainNow(): number | null {
  const now = useNow();
  const block = useBlock({ watch: true });
  if (now === null || block.data === undefined) return null;
  const arrived = Math.floor(block.dataUpdatedAt / 1000);
  return Number(block.data.timestamp) + Math.max(0, now - arrived);
}
