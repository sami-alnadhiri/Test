// A tiny circuit breaker for the optional second-check model. When it cannot
// answer quickly (for example, it no longer fits in VRAM next to the fast model),
// open the circuit so every later frame pays zero seconds instead of a timeout.
export function createBreaker({ maxFails = 2, cooldownMs = 10 * 60 * 1000, now = Date.now } = {}) {
  let fails = 0;
  let openUntil = 0;
  let reason = '';

  const expire = () => {
    if (openUntil && now() >= openUntil) {
      openUntil = 0;
      fails = 0;
    }
  };
  const isOpen = () => {
    expire();
    return now() < openUntil;
  };

  return {
    isOpen,
    fail(why) {
      expire();
      fails += 1;
      reason = why || 'no answer';
      if (fails >= maxFails) openUntil = now() + cooldownMs;
    },
    succeed() {
      fails = 0;
      openUntil = 0;
      reason = '';
    },
    status() {
      const open = isOpen();
      return {
        open,
        fails,
        reason: open ? reason : '',
        retryInSec: open ? Math.ceil((openUntil - now()) / 1000) : 0,
      };
    },
  };
}
