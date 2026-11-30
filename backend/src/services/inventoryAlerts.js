'use strict';

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function createInventoryAlerts({
  repository,
  apiKey = process.env.RESEND_API_KEY || '',
  from = process.env.INVENTORY_ALERT_EMAIL_FROM || '',
  recipients = process.env.INVENTORY_ALERT_EMAIL_TO || '',
  fetchImpl = globalThis.fetch,
  logger = console,
  now = () => new Date()
}) {
  if (!repository) throw new TypeError('An inventory alert repository is required.');
  if (typeof fetchImpl !== 'function') throw new TypeError('Email delivery requires fetch support.');

  const recipientList = recipients.split(',').map((value) => value.trim()).filter(Boolean);
  let timer = null;
  let inFlight = null;
  let missingConfigLogged = false;

  function emailConfigured() {
    return Boolean(apiKey && from && recipientList.length &&
      recipientList.every((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)));
  }

  async function sendEmail(alert) {
    const text = [
      `Product: ${alert.product_name}`,
      `SKU: ${alert.sku}`,
      `Available stock: ${alert.quantity_available}`,
      `Reorder threshold: ${alert.reorder_threshold}`,
      `Alert opened: ${alert.opened_at}`
    ].join('\n');
    const html = `<h2>RAFA low-stock alert</h2><p><strong>Product:</strong> ${escapeHtml(alert.product_name)}</p><p><strong>SKU:</strong> ${escapeHtml(alert.sku)}</p><p><strong>Available stock:</strong> ${escapeHtml(alert.quantity_available)}</p><p><strong>Reorder threshold:</strong> ${escapeHtml(alert.reorder_threshold)}</p>`;
    const response = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from,
        to: recipientList,
        subject: `Low stock: ${alert.product_name} (${alert.sku})`,
        text,
        html
      }),
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) {
      const responseText = await response.text();
      throw new Error(`Email provider returned ${response.status}: ${responseText.slice(0, 300)}`);
    }
  }

  async function processOnce() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const created = await repository.refreshAlerts();
      if (created > 0) {
        logger.info('Apparel low-stock alerts opened.', { count: created });
      }

      if (!emailConfigured()) {
        if (!missingConfigLogged) {
          logger.error('Apparel low-stock email delivery is not configured.', {
            required: ['RESEND_API_KEY', 'INVENTORY_ALERT_EMAIL_FROM', 'INVENTORY_ALERT_EMAIL_TO']
          });
          missingConfigLogged = true;
        }
        return { created, sent: 0 };
      }

      const pending = await repository.listPendingAlertEmails();
      if (!pending.length) return { created, sent: 0 };

      let sent = 0;
      for (const alert of pending) {
        try {
          await sendEmail(alert);
          await repository.markAlertEmailSent(alert.alert_id);
          sent += 1;
        } catch (error) {
          const attempts = alert.attempts + 1;
          const delayMs = Math.min(6 * 60 * 60 * 1000, 60_000 * (2 ** attempts));
          await repository.retryAlertEmail(
            alert.alert_id,
            error.message,
            new Date(now().getTime() + delayMs).toISOString()
          );
          if (attempts >= 8) {
            logger.error('Apparel low-stock email delivery exhausted retries; manual action is required.', {
              alertId: alert.alert_id,
              error: error.message
            });
            continue;
          }
          logger.error('Apparel low-stock email delivery failed; retry scheduled.', {
            alertId: alert.alert_id,
            attempt: attempts,
            error: error.message
          });
        }
      }
      return { created, sent };
    })();

    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  }

  return Object.freeze({
    runOnce: processOnce,
    start(intervalMs = 60_000) {
      if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000) {
        throw new RangeError('The inventory alert interval must be at least one second.');
      }
      if (timer) return;
      timer = setInterval(() => {
        processOnce().catch((error) =>
          logger.error('Apparel inventory alert worker failed.', { error: error.message })
        );
      }, intervalMs);
      timer.unref?.();
      processOnce().catch((error) =>
        logger.error('Apparel inventory alert worker failed.', { error: error.message })
      );
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    }
  });
}

module.exports = { createInventoryAlerts };
