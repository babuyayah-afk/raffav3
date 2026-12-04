'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(
  path.join(__dirname, '../../frontend/assets/js/site-analytics.js'),
  'utf8'
);

class Element {
  constructor() {
    this.handlers = {};
    this.attributes = {};
    this.children = [];
    this.hidden = false;
    this.dataset = {};
    this.buttons = ['reject', 'accept'].map((consent) => ({
      dataset: { consent },
      handlers: {},
      addEventListener(name, handler) { this.handlers[name] = handler; }
    }));
  }

  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, handler) { this.handlers[name] = handler; }
  append(...items) { this.children.push(...items); }
  querySelectorAll(selector) { return selector === '[data-consent]' ? this.buttons : []; }
  querySelector(selector) {
    return selector === '[data-consent="accept"]'
      ? { focus() { this.focused = true; } }
      : null;
  }
}

function runPage({ pathName = '/', savedConsent = null } = {}) {
  const banner = new Element();
  const footerPolicies = new Element();
  const elements = [];
  const requests = [];
  const storage = new Map(savedConsent ? [['rafa-site-analytics-consent-v1', savedConsent]] : []);
  const document = {
    body: { append(...items) { elements.push(...items); } },
    createElement() { return new Element(); },
    querySelector(selector) {
      if (selector === 'meta[name="rafa-api-base"]') return { content: 'https://api.rafa.example/' };
      if (selector === '.shared-footer-policies') return footerPolicies;
      return null;
    }
  };
  document.createElement = () => {
    const element = elements.length ? new Element() : banner;
    elements.push(element);
    return element;
  };
  const window = {
    location: { pathname: pathName, hostname: 'rafa.example' },
    localStorage: {
      getItem(key) { return storage.get(key) || null; },
      setItem(key, value) { storage.set(key, value); }
    }
  };
  const context = {
    document,
    window,
    fetch(url, options) {
      requests.push([url, options]);
      return Promise.resolve({ ok: true, status: 204 });
    },
    console: { warn() {} }
  };
  vm.runInNewContext(source, context);
  return {
    banner,
    elements,
    footerPolicies,
    requests,
    storage,
    preferencesButton: footerPolicies.children.find((item) => item instanceof Element),
    consentButtons: banner.buttons
  };
}

test('does not send page views before consent and persists a decline', () => {
  const page = runPage({ pathName: '/contact.html' });
  assert.equal(page.requests.length, 0);
  assert.equal(page.banner.hidden, false);

  page.consentButtons[0].handlers.click();
  assert.equal(page.storage.get('rafa-site-analytics-consent-v1'), 'rejected');
  assert.equal(page.banner.hidden, true);
  assert.equal(page.requests.length, 0);
});

test('records only the page path after opt-in and permits withdrawing consent', async () => {
  const page = runPage({ pathName: '/index.html' });
  page.consentButtons[1].handlers.click();
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(page.storage.get('rafa-site-analytics-consent-v1'), 'accepted');
  assert.equal(page.requests.length, 1);
  assert.equal(page.requests[0][0], 'https://api.rafa.example/api/public/analytics/page-view');
  assert.deepEqual(JSON.parse(page.requests[0][1].body), { pagePath: '/' });
  assert.equal(page.requests[0][1].credentials, 'omit');
  assert.equal(page.requests[0][1].referrerPolicy, 'no-referrer');

  page.preferencesButton.handlers.click();
  assert.equal(page.banner.hidden, false);
  page.consentButtons[0].handlers.click();
  assert.equal(page.storage.get('rafa-site-analytics-consent-v1'), 'rejected');
  assert.equal(page.requests.length, 1);
});

test('ignores paths outside the public analytics allow-list', () => {
  const page = runPage({ pathName: '/admin/?user=secret' });
  assert.equal(page.elements.length, 0);
  assert.equal(page.requests.length, 0);
});
