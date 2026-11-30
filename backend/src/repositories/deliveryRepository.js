'use strict';

function unwrap(operation, result) {
  if (result.error) {
    const error = new Error(`Supabase ${operation} failed: ${result.error.message}`);
    error.cause = result.error;
    error.code = result.error.code;
    throw error;
  }
  return result.data;
}

function createDeliveryRepository(client) {
  if (!client || typeof client.from !== 'function' || typeof client.rpc !== 'function') {
    throw new TypeError('A Supabase client with database access is required.');
  }

  return Object.freeze({
    async getPublicConfig() {
      const [zonesResult, settingsResult] = await Promise.all([
        client.from('apparel_delivery_zones')
          .select([
            'id', 'area_name', 'slug', 'standard_fee_minor', 'express_fee_minor',
            'standard_window', 'express_window', 'available_days',
            'free_delivery_eligible', 'special_handling_fee_minor',
            'minimum_order_minor', 'restricted_from', 'restricted_until',
            'restriction_message'
          ].join(','))
          .eq('active', true)
          .order('display_order')
          .order('area_name'),
        client.from('apparel_delivery_settings')
          .select([
            'dispatch_origin', 'minimum_order_minor', 'free_delivery_enabled',
            'free_delivery_threshold_minor', 'free_delivery_applies_to_express',
            'handling_fees_minor', 'custom_quote_requests_enabled',
            'restricted_from', 'restricted_until', 'restriction_message'
          ].join(','))
          .eq('id', true)
          .single()
      ]);
      return {
        zones: unwrap('list public delivery zones', zonesResult) || [],
        settings: unwrap('read public delivery settings', settingsResult)
      };
    },

    async quoteDelivery(order) {
      return unwrap('calculate apparel delivery quote', await client.rpc(
        'calculate_public_apparel_delivery_quote',
        {
          p_items: order.items,
          p_zone_id: order.zoneId,
          p_method: order.method
        }
      ));
    },

    async createCheckoutOrder(order, requestId, tokenHash) {
      return unwrap('create public apparel checkout order', await client.rpc(
        'create_public_apparel_checkout_order',
        {
          p_order: order,
          p_request_id: requestId,
          p_payment_token_hash: tokenHash
        }
      ));
    },

    async createQuoteRequest(request, requestId) {
      return unwrap('create delivery quote request', await client.rpc(
        'create_public_apparel_delivery_quote_request',
        { p_request: request, p_request_id: requestId }
      ));
    },

    async getAdminDeliveryData() {
      const [zonesResult, settingsResult, productsResult, quoteRequestsResult] = await Promise.all([
        client.from('apparel_delivery_zones').select('*')
          .order('display_order').order('area_name'),
        client.from('apparel_delivery_settings').select('*').eq('id', true).single(),
        client.from('products')
          .select('id,name,status,apparel_product_delivery_handling(handling_class)')
          .is('archived_at', null)
          .order('name')
          .limit(250),
        client.from('apparel_delivery_quote_requests').select('*')
          .order('created_at', { ascending: false })
          .limit(100)
      ]);
      return {
        zones: unwrap('list admin delivery zones', zonesResult) || [],
        settings: unwrap('read admin delivery settings', settingsResult),
        products: unwrap('list product delivery handling', productsResult) || [],
        quoteRequests: unwrap('list delivery quote requests', quoteRequestsResult) || []
      };
    },

    async saveZone(zone) {
      const row = {
        area_name: zone.areaName,
        slug: zone.slug,
        display_order: zone.displayOrder,
        standard_fee_minor: zone.standardFeeMinor,
        express_fee_minor: zone.expressFeeMinor,
        standard_window: zone.standardWindow || null,
        express_window: zone.expressWindow || null,
        available_days: zone.availableDays,
        free_delivery_eligible: zone.freeDeliveryEligible,
        special_handling_fee_minor: zone.specialHandlingFeeMinor,
        minimum_order_minor: zone.minimumOrderMinor,
        active: zone.active,
        restricted_from: zone.restrictedFrom || null,
        restricted_until: zone.restrictedUntil || null,
        restriction_message: zone.restrictionMessage,
        updated_at: new Date().toISOString()
      };
      if (zone.id) row.id = zone.id;
      return unwrap('save delivery zone', await client.from('apparel_delivery_zones')
        .upsert(row, { onConflict: 'id' })
        .select('*')
        .single());
    },

    async deleteZone(id) {
      const result = await client.from('apparel_delivery_zones')
        .delete().eq('id', id).select('id').maybeSingle();
      return Boolean(unwrap('remove delivery zone', result));
    },

    async saveSettings(actorId, settings) {
      const row = {
        id: true,
        dispatch_origin: settings.dispatchOrigin,
        minimum_order_minor: settings.minimumOrderMinor,
        free_delivery_enabled: settings.freeDeliveryEnabled,
        free_delivery_threshold_minor: settings.freeDeliveryThresholdMinor,
        free_delivery_applies_to_express: settings.freeDeliveryAppliesToExpress,
        handling_fees_minor: settings.handlingFeesMinor,
        custom_quote_requests_enabled: settings.customQuoteRequestsEnabled,
        restricted_from: settings.restrictedFrom || null,
        restricted_until: settings.restrictedUntil || null,
        restriction_message: settings.restrictionMessage,
        updated_by: actorId,
        updated_at: new Date().toISOString()
      };
      return unwrap('save delivery settings', await client.from('apparel_delivery_settings')
        .upsert(row, { onConflict: 'id' })
        .select('*')
        .single());
    },

    async saveProductHandling(actorId, productId, handlingClasses) {
      return unwrap('save product delivery handling', await client.rpc(
        'save_admin_apparel_product_delivery_handling',
        {
          p_actor_user_id: actorId,
          p_product_id: productId,
          p_handling_classes: handlingClasses
        }
      ));
    },

    async updateQuoteRequest(id, decision) {
      const update = {
        status: decision.status,
        quoted_fee_minor: decision.quotedFeeMinor,
        estimate: decision.estimate,
        response_note: decision.responseNote,
        updated_at: new Date().toISOString()
      };
      if (decision.status === 'declined') update.quoted_fee_minor = null;
      return unwrap('update delivery quote request', await client.from('apparel_delivery_quote_requests')
        .update(update)
        .eq('id', id)
        .select('*')
        .maybeSingle());
    },

    async beginMpesaAttempt(orderId, requestId, paymentPhone) {
      return unwrap('reserve Daraja payment attempt', await client.rpc(
        'begin_public_apparel_mpesa_attempt',
        {
          p_order_id: orderId,
          p_request_id: requestId,
          p_payment_phone: paymentPhone
        }
      ));
    },

    async failMpesaAttempt(orderId, requestId, description) {
      return unwrap('mark Daraja payment attempt failed', await client.rpc(
        'fail_public_apparel_mpesa_attempt',
        {
          p_order_id: orderId,
          p_request_id: requestId,
          p_result_description: description
        }
      ));
    },

    async recordMpesaAttempt(orderId, requestId, providerResponse, paymentPhone) {
      return unwrap('record Daraja payment attempt', await client.rpc(
        'record_public_apparel_mpesa_attempt',
        {
          p_order_id: orderId,
          p_request_id: requestId,
          p_checkout_request_id: providerResponse.checkoutRequestId,
          p_merchant_request_id: providerResponse.merchantRequestId,
          p_payment_phone: paymentPhone
        }
      ));
    },

    async getMpesaAttempt(checkoutRequestId) {
      return unwrap('read Daraja payment attempt', await client.rpc(
        'get_public_apparel_mpesa_attempt',
        { p_checkout_request_id: checkoutRequestId }
      ));
    },

    async completeMpesaPayment(payment) {
      return unwrap('complete Daraja payment', await client.rpc(
        'complete_public_apparel_mpesa_payment',
        {
          p_checkout_request_id: payment.checkoutRequestId,
          p_result_code: payment.resultCode,
          p_result_description: payment.resultDescription,
          p_receipt_number: payment.receiptNumber,
          p_payment_phone: payment.paymentPhone,
          p_amount_minor: payment.amountMinor
        }
      ));
    },

    async getPublicCheckoutStatus(orderNumber, tokenHash) {
      return unwrap('read public checkout status', await client.rpc(
        'get_public_apparel_checkout_status',
        { p_order_number: orderNumber, p_payment_token_hash: tokenHash }
      ));
    },

    async getCheckoutForPayment(orderNumber, tokenHash) {
      return unwrap('read checkout payment details', await client.rpc(
        'get_public_apparel_checkout_for_payment',
        { p_order_number: orderNumber, p_payment_token_hash: tokenHash }
      ));
    },

    async expirePendingCheckouts() {
      const count = unwrap('expire pending apparel checkouts', await client.rpc(
        'expire_pending_apparel_checkout_orders'
      ));
      if (!Number.isSafeInteger(count) || count < 0) {
        throw new TypeError('Checkout expiry returned an invalid count.');
      }
      return count;
    }
  });
}

module.exports = { createDeliveryRepository };
