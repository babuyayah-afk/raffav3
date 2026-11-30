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

function createOrderRepository(client) {
  if (!client || typeof client.rpc !== 'function') {
    throw new TypeError('A Supabase client with database access is required.');
  }

  return Object.freeze({
    async listOptions(actorId) {
      const result = unwrap('list apparel order options', await client.rpc(
        'list_admin_apparel_order_options',
        { p_actor_user_id: actorId }
      ));
      if (!result || !Array.isArray(result.items)) {
        throw new TypeError('Order options returned an invalid result.');
      }
      return result;
    },

    async listOrders(actorId, query) {
      const result = unwrap('list apparel orders', await client.rpc(
        'list_admin_apparel_orders',
        {
          p_actor_user_id: actorId,
          p_status: query.status,
          p_search: query.q,
          p_page: query.page,
          p_limit: query.limit
        }
      ));
      if (!result || !Array.isArray(result.items) || !result.meta) {
        throw new TypeError('Order list returned an invalid result.');
      }
      return result;
    },

    async getOrder(actorId, orderId) {
      return unwrap('get apparel order', await client.rpc(
        'get_admin_apparel_order',
        { p_actor_user_id: actorId, p_order_id: orderId }
      ));
    },

    async createOrder(actorId, order, requestId) {
      return unwrap('create apparel order', await client.rpc(
        'create_admin_apparel_order',
        {
          p_actor_user_id: actorId,
          p_order: order,
          p_request_id: requestId || null
        }
      ));
    },

    async transitionOrder(actorId, orderId, action, requestId) {
      return unwrap('update apparel order', await client.rpc(
        'transition_admin_apparel_order',
        {
          p_actor_user_id: actorId,
          p_order_id: orderId,
          p_action: action.action,
          p_note: action.note,
          p_reference: action.reference || null,
          p_request_id: requestId || null
        }
      ));
    },

    async createReturn(actorId, orderId, returnDetails, requestId) {
      return unwrap('create apparel return', await client.rpc(
        'create_admin_apparel_return',
        {
          p_actor_user_id: actorId,
          p_order_id: orderId,
          p_return: returnDetails,
          p_request_id: requestId || null
        }
      ));
    },

    async reviewReturn(actorId, returnId, decision, requestId) {
      return unwrap('review apparel return', await client.rpc(
        'review_admin_apparel_return',
        {
          p_actor_user_id: actorId,
          p_return_id: returnId,
          p_decision: decision.decision,
          p_decision_note: decision.decisionNote,
          p_request_id: requestId || null
        }
      ));
    }
  });
}

module.exports = { createOrderRepository };
