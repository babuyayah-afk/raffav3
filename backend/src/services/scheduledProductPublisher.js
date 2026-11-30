'use strict';

function createScheduledProductPublisher({ repository, logger = console }) {
  if (!repository || typeof repository.publishDueProducts !== 'function') {
    throw new TypeError('A product catalogue repository is required.');
  }

  let timer = null;
  let inFlight = null;

  function runOnce() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const published = await repository.publishDueProducts();
        if (published > 0) {
          logger.info('Scheduled apparel products published.', { count: published });
        }
        return published;
      } catch (error) {
        logger.error('Scheduled apparel publishing failed.', { error: error.message });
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
        throw new RangeError('The scheduled publishing interval must be at least one second.');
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

module.exports = { createScheduledProductPublisher };
