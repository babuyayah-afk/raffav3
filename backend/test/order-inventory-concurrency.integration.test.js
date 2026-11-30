'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { createClient } = require('@supabase/supabase-js');

const localUrl = process.env.LOCAL_SUPABASE_URL || '';
const localHost = (() => {
  try {
    return new URL(localUrl).hostname;
  } catch {
    return '';
  }
})();
const isLocalDatabase = ['localhost', '127.0.0.1', '::1'].includes(localHost);
const serviceKey = process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY || '';
const actorId = process.env.INVENTORY_CONCURRENCY_ACTOR_ID || '';
const variantId = process.env.INVENTORY_CONCURRENCY_VARIANT_ID || '';
const configured = isLocalDatabase && serviceKey && actorId && variantId;

test('20 concurrent one-unit orders reserve exactly five available units', {
  skip: configured
    ? false
    : 'Set local Supabase URL/key and a write-enabled actor plus a published variant with exactly five available units.'
}, async () => {
  const client = createClient(localUrl, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
  const { data: balance, error: balanceError } = await client
    .from('product_inventory_balances')
    .select('available_quantity')
    .eq('variant_id', variantId)
    .single();
  if (balanceError) throw balanceError;
  assert.equal(Number(balance.available_quantity), 5, 'the dedicated local fixture must begin at five available units');

  const requests = Array.from({ length: 20 }, (_, index) => ({
    requestId: randomUUID(),
    order: {
      customerName: `Concurrency Test ${index + 1}`,
      customerPhone: '+254700000000',
      customerEmail: '',
      deliveryAddress: 'Local disposable integration-test fixture',
      deliveryNotes: 'Automatically cancelled after the assertion.',
      items: [{ variantId, quantity: 1 }]
    }
  }));
  let successfulOrders = [];
  try {
    const results = await Promise.all(requests.map(async ({ requestId, order }) => {
      const { data, error } = await client.rpc('create_admin_apparel_order', {
        p_actor_user_id: actorId,
        p_order: order,
        p_request_id: requestId
      });
      return { data, error };
    }));
    successfulOrders = results
      .filter((result) => !result.error)
      .map((result) => result.data?.order?.id)
      .filter(Boolean);

    assert.equal(results.filter((result) => !result.error).length, 5);
    assert.equal(results.filter((result) => result.error?.code === 'P0001').length, 15);
    assert.equal(successfulOrders.length, 5, 'successful RPC responses must include order IDs for cleanup');
  } finally {
    const cleanupResults = await Promise.all(successfulOrders.map((orderId) =>
      client.rpc('transition_admin_apparel_order', {
        p_actor_user_id: actorId,
        p_order_id: orderId,
        p_action: 'cancel',
        p_note: 'Concurrency integration test cleanup',
        p_reference: null,
        p_request_id: randomUUID()
      })
    ));
    const cleanupError = cleanupResults.find((result) => result.error)?.error;
    if (cleanupError) throw cleanupError;
  }
});
