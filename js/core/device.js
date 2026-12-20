/** Phone hardware helpers: haptics, screen wake lock, full screen. All degrade silently. */

export function vibrate(pattern) {
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch { /* unsupported (iOS Safari) */ }
}

/** Keeps the screen awake while the page is visible; re-acquires after the tab comes back. */
export class WakeLock {
  constructor() {
    this.lock = null;
    this.wanted = false;
    document.addEventListener('visibilitychange', () => { if (this.wanted && document.visibilityState === 'visible') this.acquire(); });
  }
  get supported() { return 'wakeLock' in navigator; }
  async acquire() {
    this.wanted = true;
    if (!this.supported || this.lock || document.visibilityState !== 'visible') return;
    try {
      this.lock = await navigator.wakeLock.request('screen');
      this.lock.addEventListener('release', () => { this.lock = null; });
    } catch { this.lock = null; /* denied, low battery, or insecure context */ }
  }
  release() { this.wanted = false; this.lock?.release(); this.lock = null; }
}

export async function toggleFullscreen(el = document.documentElement) {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await el.requestFullscreen?.({ navigationUI: 'hide' });
  } catch { /* not allowed */ }
}

export const isProbablyPhone = () =>
  window.matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 820;
