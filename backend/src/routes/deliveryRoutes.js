'use strict';

const crypto = require('node:crypto');
const express = require('express');
const {
  parseCheckout,
  parseDeliveryQuote,
  parseDeliverySettings,
  parseDeliveryZone,
  parseProductHandling,
  parsePublicStatus,
  parseQuoteDecision,
  parseQuoteRequest,
  parseRetryPayment
} = require('../validators/deliveryValidator');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requestId(req) {
  const value = req.get('x-request-id');
  return typeof value === 'string' && UUID_PATTERN.test(value) ? value : null;
}

function validId(parameter) {
  return (req, res, next) => {
    if (!UUID_PATTERN.test(req.params[parameter])) {
      return res.status(422).json({
        error: 'validation_failed',
        message: 'A valid delivery record ID is required.'
      });
    }
    return next();
  };
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (req.adminUser?.permissions?.includes(permission)) return next();
    return res.status(403).json({ error: 'forbidden' });
  };
}

function validationFailure(res, parsed) {
  return res.status(422).json({ error: 'validation_failed', details: parsed.errors });
}

function repositoryFailure(res, error, logger, operation) {
  if (error.code === '42501') return res.status(403).json({ error: 'forbidden' });
  if (error.code === 'P0002') {
    return res.status(503).json({ error: 'payment_attempt_not_ready' });
  }
  if (error.code === 'P0001') {
    return res.status(409).json({
      error: 'checkout_conflict',
      message: error.cause?.message || 'The order or delivery details have changed. Refresh and retry.'
    });
  }
  if (error.code === '22023' || error.code === '22P02') {
    return res.status(422).json({
      error: 'validation_failed',
      message: error.cause?.message || 'The checkout details are invalid.'
    });
  }
  if (error.code === '23505' || error.code === '23503') {
    return res.status(409).json({
      error: 'delivery_conflict',
      message: 'That delivery setting is in use or conflicts with an existing record.'
    });
  }
  logger.error(`Failed to ${operation}:`, error);
  return res.status(500).json({
    error: 'internal_error',
    message: 'Checkout and delivery services are temporarily unavailable.'
  });
}

function extractCallbackMetadata(callback) {
  const metadata = callback?.Body?.stkCallback?.CallbackMetadata?.Item;
  if (!Array.isArray(metadata)) return {};
  return Object.fromEntries(metadata
    .filter((entry) => entry && typeof entry.Name === 'string')
    .map((entry) => [entry.Name, entry.Value]));
}

function safeTokenHash(accessToken) {
  return crypto.createHash('sha256').update(accessToken, 'utf8').digest('hex');
}

function createDeliveryRouter({
  repository,
  mpesa,
  limiters,
  requireAdmin,
  logger = console
}) {
  if (!repository || typeof repository.quoteDelivery !== 'function' ||
      typeof repository.createCheckoutOrder !== 'function' ||
      !mpesa || typeof mpesa.initiateStkPush !== 'function' ||
      !limiters?.checkout || !limiters?.paymentCallback ||
      typeof requireAdmin !== 'function') {
    throw new TypeError('Delivery routes require repository, Daraja, and authentication dependencies.');
  }
  const router = express.Router();

  async function initiatePayment(order, phone, attemptRequestId) {
    let normalizedPhone;
    try {
      normalizedPhone = mpesa.normalizeKenyanPhone(phone);
    } catch (error) {
      error.code = 'invalid_mpesa_phone';
      throw error;
    }
    await repository.beginMpesaAttempt(order.id, attemptRequestId, normalizedPhone);
    let providerResponse;
    try {
      providerResponse = await mpesa.initiateStkPush({
        orderNumber: order.orderNumber,
        amountMinor: Number(order.totalMinor),
        phone: normalizedPhone
      });
    } catch (error) {
      if (error.definitive) {
        const markedFailed = await repository.failMpesaAttempt(
          order.id,
          attemptRequestId,
          error.message
        );
        if (markedFailed !== true) {
          throw new Error('The rejected M-Pesa attempt could not be safely marked failed.');
        }
      }
      throw error;
    }
    await repository.recordMpesaAttempt(
      order.id,
      attemptRequestId,
      providerResponse,
      normalizedPhone
    );
    return providerResponse;
  }

  router.get('/api/public/delivery/config', async (req, res) => {
    try {
      const result = await repository.getPublicConfig();
      res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      return res.json({
        zones: result.zones,
        settings: result.settings,
        payments: { mpesa: mpesa.isConfigured }
      });
    } catch (error) {
      return repositoryFailure(res, error, logger, 'read public delivery configuration');
    }
  });

  router.post('/api/public/delivery/quote', limiters.checkout, async (req, res) => {
    const parsed = parseDeliveryQuote(req.body);
    if (parsed.errors) return validationFailure(res, parsed);
    try {
      const quote = await repository.quoteDelivery(parsed.value);
      res.set('Cache-Control', 'no-store');
      return res.json({ quote });
    } catch (error) {
      return repositoryFailure(res, error, logger, 'calculate delivery quote');
    }
  });

  router.post('/api/public/delivery/quote-requests', limiters.checkout, async (req, res) => {
    const parsed = parseQuoteRequest(req.body);
    if (parsed.errors) return validationFailure(res, parsed);
    const id = requestId(req);
    if (!id) {
      return res.status(422).json({
        error: 'validation_failed',
        message: 'A secure request ID is required.'
      });
    }
    try {
      return res.status(201).json({
        request: await repository.createQuoteRequest(parsed.value, id)
      });
    } catch (error) {
      return repositoryFailure(res, error, logger, 'create delivery quote request');
    }
  });

  router.post('/api/public/checkout', limiters.checkout, async (req, res) => {
    if (!mpesa.isConfigured) {
      return res.status(503).json({
        error: 'payment_unavailable',
        message: 'M-Pesa checkout is not configured yet. No order has been created.'
      });
    }
    const parsed = parseCheckout(req.body);
    if (parsed.errors) return validationFailure(res, parsed);
    const id = requestId(req);
    if (!id) {
      return res.status(422).json({
        error: 'validation_failed',
        message: 'A secure request ID is required.'
      });
    }
    const { accessToken, ...checkout } = parsed.value;
    try {
      checkout.paymentPhone = mpesa.normalizeKenyanPhone(checkout.paymentPhone);
    } catch (error) {
      return res.status(422).json({
        error: 'validation_failed',
        message: error.message
      });
    }
    let order;
    try {
      order = await repository.createCheckoutOrder(checkout, id, safeTokenHash(accessToken));
      if (order.reused) {
        return res.status(200).json({
          orderNumber: order.orderNumber,
          status: order.status,
          totalMinor: Number(order.totalMinor),
          paymentExpiresAt: order.paymentExpiresAt,
          accessToken,
          message: 'This checkout already exists. Checking its payment status.'
        });
      }
      const payment = await initiatePayment(order, checkout.paymentPhone, id);
      return res.status(201).json({
        orderNumber: order.orderNumber,
        status: order.status,
        totalMinor: Number(order.totalMinor),
        paymentExpiresAt: order.paymentExpiresAt,
        accessToken,
        message: payment.customerMessage
      });
    } catch (error) {
      if (error.code === 'payment_not_configured') {
        return res.status(503).json({ error: 'payment_unavailable', message: error.message });
      }
      if (error.code === 'invalid_mpesa_phone') {
        return res.status(422).json({ error: 'validation_failed', message: error.message });
      }
      if (error.code === 'P0001' || error.code === 'P0002' ||
          error.code === '22023' || error.code === '22P02' ||
          error.code === '23505' || error.code === '23503' ||
          error.code === '42501') {
        return repositoryFailure(res, error, logger, 'create customer checkout');
      }
      if (error.definitive) {
        return res.status(502).json({
          error: 'payment_rejected',
          message: 'M-Pesa did not start a payment prompt. You can check the phone number and try again.',
          ...(order?.orderNumber ? {
            orderNumber: order.orderNumber,
            status: order.status,
            totalMinor: Number(order.totalMinor),
            paymentExpiresAt: order.paymentExpiresAt
          } : {})
        });
      }
      logger.error('Failed to start customer M-Pesa checkout:', error);
      return res.status(503).json({
        error: 'payment_start_uncertain',
        message: 'We could not confirm whether the M-Pesa prompt started. Check your phone and order status before retrying.',
        ...(order?.orderNumber ? {
          orderNumber: order.orderNumber,
          status: order.status,
          totalMinor: Number(order.totalMinor),
          paymentExpiresAt: order.paymentExpiresAt
        } : {})
      });
    }
  });

  router.post('/api/public/checkout/payment', limiters.checkout, async (req, res) => {
    const parsed = parseRetryPayment(req.body);
    if (parsed.errors) return validationFailure(res, parsed);
    const id = requestId(req);
    if (!id) {
      return res.status(422).json({
        error: 'validation_failed',
        message: 'A secure payment request ID is required.'
      });
    }
    if (!mpesa.isConfigured) {
      return res.status(503).json({
        error: 'payment_unavailable',
        message: 'M-Pesa checkout is not configured yet.'
      });
    }
    try {
      const order = await repository.getCheckoutForPayment(
        parsed.value.orderNumber,
        safeTokenHash(parsed.value.accessToken)
      );
      if (order.latestPaymentAttemptStatus === 'initiating' ||
          order.latestPaymentAttemptStatus === 'pending') {
        return res.status(409).json({
          error: 'payment_already_pending',
          message: 'A payment prompt is already pending. Check your phone and refresh the order status before retrying.'
        });
      }
      const payment = await initiatePayment(order, parsed.value.paymentPhone, id);
      return res.json({ orderNumber: order.orderNumber, message: payment.customerMessage });
    } catch (error) {
      if (error.code === 'payment_not_configured') {
        return res.status(503).json({ error: 'payment_unavailable', message: error.message });
      }
      if (error.code === 'invalid_mpesa_phone') {
        return res.status(422).json({ error: 'validation_failed', message: error.message });
      }
      if (error.code === 'P0001' || error.code === 'P0002' ||
          error.code === '22023' || error.code === '22P02' ||
          error.code === '23505' || error.code === '23503') {
        return repositoryFailure(res, error, logger, 'retry customer M-Pesa payment');
      }
      if (error.definitive) {
        return res.status(502).json({
          error: 'payment_rejected',
          message: 'M-Pesa did not start a payment prompt. Check the phone number and try again.'
        });
      }
      logger.error('Failed to retry customer M-Pesa payment:', error);
      return res.status(503).json({
        error: 'payment_start_uncertain',
        message: 'We could not confirm whether the M-Pesa prompt started. Check your phone and order status before retrying.'
      });
    }
  });

  router.post('/api/public/checkout/status', limiters.checkout, async (req, res) => {
    const parsed = parsePublicStatus(req.body);
    if (parsed.errors) return validationFailure(res, parsed);
    try {
      const result = await repository.getPublicCheckoutStatus(
        parsed.value.orderNumber,
        safeTokenHash(parsed.value.accessToken)
      );
      res.set('Cache-Control', 'no-store');
      return res.json({ order: result });
    } catch (error) {
      return repositoryFailure(res, error, logger, 'read customer checkout status');
    }
  });

  router.post('/api/public/payments/mpesa/callback/:token',
    limiters.paymentCallback, async (req, res) => {
      if (!mpesa.validateCallbackToken(req.params.token)) {
        return res.status(404).json({ error: 'not_found' });
      }
      const callback = req.body?.Body?.stkCallback;
      if (!callback || typeof callback.CheckoutRequestID !== 'string' ||
          callback.CheckoutRequestID.length > 120 ||
          typeof callback.ResultCode !== 'number' ||
          !Number.isInteger(callback.ResultCode)) {
        return res.status(400).json({ error: 'invalid_callback' });
      }
      try {
        const attempt = await repository.getMpesaAttempt(callback.CheckoutRequestID);
        let payment = {
          checkoutRequestId: callback.CheckoutRequestID,
          resultCode: String(callback.ResultCode),
          resultDescription: String(callback.ResultDesc || '').slice(0, 300),
          receiptNumber: null,
          paymentPhone: '',
          amountMinor: 0
        };
        if (String(callback.ResultCode) === '0') {
          const query = await mpesa.queryStkPush(callback.CheckoutRequestID);
          if (query.resultCode === null) {
            return res.status(503).json({ error: 'payment_verification_pending' });
          }
          if (query.resultCode !== '0') {
            payment.resultCode = query.resultCode;
            payment.resultDescription = query.resultDescription;
          } else {
            const metadata = extractCallbackMetadata(req.body);
            const amount = Number(metadata.Amount);
            const amountMinor = amount * 100;
            if (!Number.isSafeInteger(amountMinor) ||
                typeof metadata.MpesaReceiptNumber !== 'string' ||
                metadata.PhoneNumber === undefined) {
              return res.status(503).json({ error: 'payment_metadata_unavailable' });
            }
            payment = {
              ...payment,
              resultCode: '0',
              resultDescription: query.resultDescription || 'Payment verified by Daraja.',
              receiptNumber: metadata.MpesaReceiptNumber,
              paymentPhone: String(metadata.PhoneNumber),
              amountMinor
            };
          }
        }
        const result = await repository.completeMpesaPayment(payment);
        if (result.verification === 'mismatch') {
          logger.error('Daraja payment verification did not match the reserved checkout.', {
            checkoutRequestId: callback.CheckoutRequestID
          });
        }
        return res.status(200).json({ ResultCode: 0, ResultDesc: result.status });
      } catch (error) {
        logger.error('Failed to verify Daraja payment callback:', {
          message: error.message,
          code: error.code
        });
        if (error.code === 'P0002') return res.status(404).json({ error: 'not_found' });
        return res.status(503).json({ error: 'payment_verification_unavailable' });
      }
    });

  router.get('/api/admin/delivery', limiters.admin, requireAdmin,
    requirePermission('apparel.delivery.read'), async (req, res) => {
      try {
        return res.json(await repository.getAdminDeliveryData());
      } catch (error) {
        return repositoryFailure(res, error, logger, 'load admin delivery settings');
      }
    });

  router.post('/api/admin/delivery/zones', limiters.admin, requireAdmin,
    requirePermission('apparel.delivery.manage'), async (req, res) => {
      const parsed = parseDeliveryZone(req.body);
      if (parsed.errors || parsed.value?.id) {
        return res.status(422).json({
          error: 'validation_failed',
          details: parsed.errors || [{ field: 'id', message: 'New zones must not include an ID.' }]
        });
      }
      try {
        return res.status(201).json({ zone: await repository.saveZone(parsed.value) });
      } catch (error) {
        return repositoryFailure(res, error, logger, 'create delivery zone');
      }
    });

  router.put('/api/admin/delivery/zones/:zoneId', limiters.admin, requireAdmin,
    validId('zoneId'), requirePermission('apparel.delivery.manage'), async (req, res) => {
      const parsed = parseDeliveryZone({ ...req.body, id: req.params.zoneId });
      if (parsed.errors) return validationFailure(res, parsed);
      try {
        return res.json({ zone: await repository.saveZone(parsed.value) });
      } catch (error) {
        return repositoryFailure(res, error, logger, 'update delivery zone');
      }
    });

  router.delete('/api/admin/delivery/zones/:zoneId', limiters.admin, requireAdmin,
    validId('zoneId'), requirePermission('apparel.delivery.manage'), async (req, res) => {
      try {
        return await repository.deleteZone(req.params.zoneId)
          ? res.status(204).end()
          : res.status(404).json({ error: 'not_found' });
      } catch (error) {
        return repositoryFailure(res, error, logger, 'remove delivery zone');
      }
    });

  router.put('/api/admin/delivery/settings', limiters.admin, requireAdmin,
    requirePermission('apparel.delivery.manage'), async (req, res) => {
      const parsed = parseDeliverySettings(req.body);
      if (parsed.errors) return validationFailure(res, parsed);
      try {
        return res.json({
          settings: await repository.saveSettings(req.adminUser.id, parsed.value)
        });
      } catch (error) {
        return repositoryFailure(res, error, logger, 'update delivery settings');
      }
    });

  router.put('/api/admin/delivery/products/:productId/handling', limiters.admin, requireAdmin,
    validId('productId'), requirePermission('apparel.delivery.manage'), async (req, res) => {
      const parsed = parseProductHandling({
        ...req.body,
        productId: req.params.productId
      });
      if (parsed.errors) return validationFailure(res, parsed);
      try {
        await repository.saveProductHandling(
          req.adminUser.id,
          parsed.value.productId,
          parsed.value.handlingClasses
        );
        return res.status(204).end();
      } catch (error) {
        return repositoryFailure(res, error, logger, 'update product delivery handling');
      }
    });

  router.patch('/api/admin/delivery/quote-requests/:requestId', limiters.admin, requireAdmin,
    validId('requestId'), requirePermission('apparel.delivery.manage'), async (req, res) => {
      const parsed = parseQuoteDecision(req.body);
      if (parsed.errors) return validationFailure(res, parsed);
      try {
        const result = await repository.updateQuoteRequest(req.params.requestId, parsed.value);
        return result ? res.json({ request: result }) : res.status(404).json({ error: 'not_found' });
      } catch (error) {
        return repositoryFailure(res, error, logger, 'update delivery quote request');
      }
    });

  return router;
}

module.exports = { createDeliveryRouter, safeTokenHash };
