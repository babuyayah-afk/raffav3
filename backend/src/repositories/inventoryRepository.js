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

function createInventoryRepository(client) {
  if (!client || typeof client.from !== 'function' || typeof client.rpc !== 'function') {
    throw new TypeError('A Supabase client with database access is required.');
  }

  return Object.freeze({
    async listInventory(actorId, query) {
      const result = unwrap('list apparel inventory', await client.rpc(
        'list_admin_apparel_inventory',
        {
          p_actor_user_id: actorId,
          p_search: query.q,
          p_availability: query.availability,
          p_page: query.page,
          p_limit: query.limit
        }
      ));
      if (!result || !Array.isArray(result.items) || !result.meta || !result.summary) {
        throw new TypeError('Inventory list returned an invalid result.');
      }
      return result;
    },

    async listMovements(variantId, limit = 50) {
      const result = await client.from('inventory_movements')
        .select('id,variant_id,movement_type,quantity_delta,note,actor_user_id,created_at')
        .eq('variant_id', variantId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(limit);
      const items = unwrap('list inventory movements', result);
      if (!Array.isArray(items)) {
        throw new TypeError('Inventory movement history returned an invalid result.');
      }
      return items;
    },

    async recordMovement(actorId, movement, requestId) {
      return unwrap('record apparel inventory movement', await client.rpc(
        'record_admin_apparel_inventory_movement',
        {
          p_actor_user_id: actorId,
          p_variant_id: movement.variantId,
          p_movement_type: movement.movementType,
          p_quantity_delta: movement.quantityDelta,
          p_note: movement.note,
          p_request_id: requestId || null
        }
      ));
    },

    async setReorderThreshold(actorId, variantId, reorderThreshold, requestId) {
      return unwrap('update apparel reorder threshold', await client.rpc(
        'set_admin_apparel_reorder_threshold',
        {
          p_actor_user_id: actorId,
          p_variant_id: variantId,
          p_reorder_threshold: reorderThreshold,
          p_request_id: requestId || null
        }
      ));
    },

    async reconcile(actorId, variantId, countedQuantity, note, requestId) {
      return unwrap('reconcile apparel inventory', await client.rpc(
        'reconcile_admin_apparel_inventory',
        {
          p_actor_user_id: actorId,
          p_variant_id: variantId,
          p_counted_quantity: countedQuantity,
          p_note: note,
          p_request_id: requestId || null
        }
      ));
    }
  });
}

module.exports = { createInventoryRepository };
