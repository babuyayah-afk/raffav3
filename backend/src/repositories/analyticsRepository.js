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

function createAnalyticsRepository(client) {
  if (!client || typeof client.rpc !== 'function') {
    throw new TypeError('An administrative Supabase client is required.');
  }

  return Object.freeze({
    async getAnalytics(actorId, periodDays) {
      const data = unwrap('read admin analytics', await client.rpc('get_admin_analytics', {
        p_actor_user_id: actorId,
        p_period_days: periodDays
      }));
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new TypeError('Admin analytics returned an invalid result.');
      }
      return data;
    },

    async recordWebsitePageView(pagePath) {
      return unwrap('record public website page view', await client.rpc(
        'record_public_website_page_view',
        { p_page_path: pagePath }
      ));
    }
  });
}

module.exports = { createAnalyticsRepository };
