(() => {
  const consentKey = 'rafa-site-analytics-consent-v1';
  const apiBase = (document.querySelector('meta[name="rafa-api-base"]')?.content.trim() ||
    (['localhost', '127.0.0.1'].includes(window.location.hostname)
      ? 'http://localhost:3001'
      : '')).replace(/\/$/, '');
  const pagePath = window.location.pathname === '/index.html'
    ? '/'
    : window.location.pathname;
  const supportedPaths = new Set([
    '/',
    '/apparels.html',
    '/contact.html',
    '/cart.html'
  ]);
  if (!supportedPaths.has(pagePath)) return;

  let consent = null;
  let tracked = false;
  const banner = document.createElement('section');
  banner.className = 'site-analytics-consent';
  banner.hidden = true;
  banner.setAttribute('aria-labelledby', 'siteAnalyticsConsentTitle');
  banner.innerHTML = `
    <div class="site-analytics-consent-copy">
      <h2 id="siteAnalyticsConsentTitle">Help us understand site visits</h2>
      <p>With your permission, RAFA records aggregate page-view totals by page and hour. We do not store visitor IDs, IP addresses, query strings, or referrers.</p>
    </div>
    <div class="site-analytics-consent-actions">
      <button type="button" data-consent="reject">Decline</button>
      <button type="button" data-consent="accept">Allow analytics</button>
    </div>
  `;
  document.body.append(banner);

  const preferencesButton = document.createElement('button');
  preferencesButton.className = 'shared-privacy-settings';
  preferencesButton.type = 'button';
  preferencesButton.textContent = 'Analytics preferences';
  preferencesButton.setAttribute('aria-controls', 'siteAnalyticsConsent');
  preferencesButton.id = 'siteAnalyticsConsentTrigger';
  banner.id = 'siteAnalyticsConsent';
  document.querySelector('.shared-footer-policies')?.append(' ', preferencesButton);

  function readConsent() {
    try {
      const saved = window.localStorage.getItem(consentKey);
      return saved === 'accepted' || saved === 'rejected' ? saved : null;
    } catch (error) {
      console.warn('Site analytics consent could not be restored; analytics remain disabled.', error);
      return null;
    }
  }

  function saveConsent(value) {
    consent = value;
    try {
      window.localStorage.setItem(consentKey, value);
    } catch (error) {
      console.warn('Site analytics consent could not be saved; this choice applies for this page only.', error);
    }
    banner.hidden = true;
    if (consent === 'accepted') recordPageView();
  }

  function recordPageView() {
    if (tracked || consent !== 'accepted') return;
    tracked = true;
    fetch(`${apiBase}/api/public/analytics/page-view`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pagePath }),
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      keepalive: true
    }).then((response) => {
      if (!response.ok) throw new Error(`Analytics request failed (${response.status}).`);
    }).catch((error) => {
      console.warn('The consented page view could not be recorded.', error);
    });
  }

  consent = readConsent();
  banner.hidden = consent !== null;
  if (consent === 'accepted') recordPageView();

  banner.querySelectorAll('[data-consent]').forEach((button) => {
    button.addEventListener('click', () => saveConsent(button.dataset.consent === 'accept' ? 'accepted' : 'rejected'));
  });
  preferencesButton.addEventListener('click', () => {
    banner.hidden = false;
    banner.querySelector('[data-consent="accept"]').focus();
  });
})();
