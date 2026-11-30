'use strict';

function createApparelCheckoutExpiry({ repository, logger = console }) {
  if (!repository || typeof repository.expirePendingCheckouts !== 'function') {
    throw new TypeError('An apparel checkout repository is required.');
  }

  let timer = null;
  let inFlight = null;

  function runOnce() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const expired = await repository.expirePendingCheckouts();
        if (expired > 0) logger.info('Unpaid apparel checkouts expired.', { count: expired });
        return expired;
      } catch (error) {
        logger.error('Apparel checkout expiry failed.', { error: error.message });
        throw error;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  return Object.freeze({
    runOnce,
    start(intervalMs = 60_000) {
      if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000) {
        throw new RangeError('The checkout expiry interval must be at least one second.');
      }
      if (timer) return;
      timer = setInterval(() => { runOnce().catch(() => {}); }, intervalMs);
      timer.unref?.();
      runOnce().catch(() => {});
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    }
  });
}

module.exports = { createApparelCheckoutExpiry };
