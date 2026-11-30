'use strict';

(() => {
  const root = document.getElementById('deliveryManagementView');
  if (!root) return;

  const configuredBase = document.querySelector('meta[name="rafa-api-base"]')?.content.trim();
  const apiBase = (configuredBase || (
    ['localhost', '127.0.0.1'].includes(window.location.hostname)
      ? `${window.location.protocol}//${window.location.hostname}:3001`
      : ''
  )).replace(/\/$/, '');
  const state = {
    zones: [],
    settings: null,
    products: [],
    quoteRequests: [],
    search: '',
    loading: false
  };

  function node(tag, className = '', text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function escapeText(value) {
    return String(value ?? '');
  }

  function apiError(payload, status) {
    return payload?.message || payload?.error?.message || payload?.error ||
      `Request failed (${status}).`;
  }

  async function request(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (options.body) headers.set('Content-Type', 'application/json');
    if ((options.method || 'GET').toUpperCase() !== 'GET') {
      headers.set('X-Requested-With', 'XMLHttpRequest');
    }
    const response = await fetch(`${apiBase}${path}`, {
      ...options,
      headers,
      credentials: 'include',
      cache: 'no-store'
    });
    const payload = response.status === 204 ? null : await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(apiError(payload, response.status));
    return payload;
  }

  function setStatus(message, kind = '') {
    const status = root.querySelector('#deliveryManagementStatus');
    status.textContent = message;
    status.dataset.kind = kind;
  }

  function formatMoney(minor) {
    const amount = Number(minor);
    if (!Number.isSafeInteger(amount)) return '—';
    return `KES ${(amount / 100).toLocaleString('en-KE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })}`;
  }

  function majorValue(minor) {
    return Number.isSafeInteger(Number(minor)) ? (Number(minor) / 100).toFixed(2) : '';
  }

  function minorValue(value, nullable = false) {
    if (nullable && value === '') return null;
    const major = Number(value);
    if (!Number.isFinite(major) || major < 0 || major > 1000000000) {
      throw new TypeError('Enter a non-negative KES amount.');
    }
    const minor = Math.round(major * 100);
    if (!Number.isSafeInteger(minor)) throw new TypeError('The amount is too large.');
    return minor;
  }

  function localDateValue(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
      .toISOString().slice(0, 16);
  }

  function utcDateValue(value) {
    return value ? new Date(value).toISOString() : '';
  }

  function makeSlug(value) {
    return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }

  function renderShell() {
    root.innerHTML = `
      <section class="delivery-view" aria-label="Delivery management">
        <header class="delivery-heading">
          <div><p class="page-eyebrow">COMMERCE OPERATIONS</p><h1>Delivery Management</h1>
            <p>Manage Nairobi delivery zones, live checkout rates, handling fees, restrictions, and custom quote requests.</p></div>
          <div class="delivery-heading-actions">
            <button type="button" class="website-secondary" id="deliveryRefresh">Refresh</button>
            <button type="button" class="page-primary-button" id="deliveryAddZone">Add delivery zone</button>
          </div>
        </header>
        <p class="delivery-management-status" id="deliveryManagementStatus" role="status" aria-live="polite"></p>
        <form class="delivery-settings-card" id="deliverySettingsForm">
          <div class="delivery-section-heading"><div><h2>Checkout rules</h2><p>These values are used by server-side quote and order validation.</p></div></div>
          <div class="delivery-settings-grid">
            <label>Dispatch origin<input name="dispatchOrigin" maxlength="120" required></label>
            <label>Minimum order (KES)<input name="minimumOrder" type="number" min="0" step="0.01" required></label>
            <label class="delivery-checkbox"><input name="freeDeliveryEnabled" type="checkbox"> Enable free delivery</label>
            <label>Free-delivery threshold (KES)<input name="freeDeliveryThreshold" type="number" min="0" step="0.01"></label>
            <label class="delivery-checkbox"><input name="freeDeliveryAppliesToExpress" type="checkbox"> Apply free delivery to express</label>
            <label class="delivery-checkbox"><input name="customQuoteRequestsEnabled" type="checkbox"> Accept custom quote requests</label>
            <label>Bulky handling fee / order (KES)<input name="feeBulky" type="number" min="0" step="0.01" required></label>
            <label>Fragile handling fee / order (KES)<input name="feeFragile" type="number" min="0" step="0.01" required></label>
            <label>Perishable handling fee / order (KES)<input name="feePerishable" type="number" min="0" step="0.01" required></label>
            <label>Event handling fee / order (KES)<input name="feeEvent" type="number" min="0" step="0.01" required></label>
            <label>Global restriction starts<input name="restrictedFrom" type="datetime-local"></label>
            <label>Global restriction ends<input name="restrictedUntil" type="datetime-local"></label>
            <label class="delivery-wide">Customer-facing restriction message<input name="restrictionMessage" maxlength="300"></label>
          </div>
          <div class="delivery-form-actions"><button class="page-primary-button" type="submit" id="deliverySettingsSave">Save checkout rules</button></div>
        </form>
        <section class="delivery-section-card">
          <div class="delivery-section-heading"><div><h2>Delivery zones</h2><p>Standard prices are active; express remains unavailable until its fee is configured.</p></div><span class="delivery-count" id="deliveryZoneCount">0 zones</span></div>
          <div class="delivery-zones-grid" id="deliveryZones"></div>
        </section>
        <section class="delivery-section-card">
          <div class="delivery-section-heading"><div><h2>Product handling classifications</h2><p>Class fees are applied once per order when a selected product belongs to a class.</p></div></div>
          <div class="delivery-table-wrap"><table class="delivery-table"><thead><tr><th>Product</th><th>Status</th><th>Bulky</th><th>Fragile</th><th>Perishable</th><th></th></tr></thead><tbody id="deliveryProducts"></tbody></table></div>
        </section>
        <section class="delivery-section-card">
          <div class="delivery-section-heading"><div><h2>Custom delivery quotes</h2><p>Requests from destinations outside configured zones. Follow up with the customer using the contact details.</p></div><span class="delivery-count" id="deliveryQuoteCount">0 requests</span></div>
          <div class="delivery-quote-list" id="deliveryQuoteRequests"></div>
        </section>
      </section>
      <dialog class="delivery-dialog" id="deliveryZoneDialog" aria-labelledby="deliveryZoneDialogTitle">
        <form id="deliveryZoneForm">
          <header><div><h2 id="deliveryZoneDialogTitle">Add delivery zone</h2><p>All prices are entered in KES.</p></div><button type="button" class="website-secondary" data-delivery-close>Close</button></header>
          <div class="delivery-zone-form-grid">
            <label>Area name<input name="areaName" maxlength="100" required></label>
            <label>URL slug<input name="slug" maxlength="100" required></label>
            <label>Display order<input name="displayOrder" type="number" min="0" step="1" required></label>
            <label>Standard fee (KES)<input name="standardFee" type="number" min="0" step="0.01" required></label>
            <label>Express fee (KES)<input name="expressFee" type="number" min="0" step="0.01"></label>
            <label>Standard delivery window<input name="standardWindow" maxlength="120" placeholder="Schedule to be confirmed"></label>
            <label>Express delivery window<input name="expressWindow" maxlength="120"></label>
            <label>Special handling fee (KES)<input name="specialHandlingFee" type="number" min="0" step="0.01" required></label>
            <label>Zone minimum order (KES)<input name="minimumOrder" type="number" min="0" step="0.01" required></label>
            <fieldset class="delivery-days-field"><legend>Available delivery days</legend>
              <label><input type="checkbox" name="availableDays" value="1"> Mon</label>
              <label><input type="checkbox" name="availableDays" value="2"> Tue</label>
              <label><input type="checkbox" name="availableDays" value="3"> Wed</label>
              <label><input type="checkbox" name="availableDays" value="4"> Thu</label>
              <label><input type="checkbox" name="availableDays" value="5"> Fri</label>
              <label><input type="checkbox" name="availableDays" value="6"> Sat</label>
              <label><input type="checkbox" name="availableDays" value="7"> Sun</label>
            </fieldset>
            <label class="delivery-checkbox"><input name="freeDeliveryEligible" type="checkbox" checked> Eligible for free delivery</label>
            <label class="delivery-checkbox"><input name="active" type="checkbox" checked> Active</label>
            <label>Restriction starts<input name="restrictedFrom" type="datetime-local"></label>
            <label>Restriction ends<input name="restrictedUntil" type="datetime-local"></label>
            <label class="delivery-wide">Customer-facing restriction message<input name="restrictionMessage" maxlength="300"></label>
          </div>
          <p class="delivery-form-error" id="deliveryZoneError" role="status"></p>
          <footer><button type="button" class="website-secondary" data-delivery-close>Cancel</button><button type="submit" class="page-primary-button" id="deliveryZoneSave">Save zone</button></footer>
        </form>
      </dialog>`;
    bindShellEvents();
  }

  function bindShellEvents() {
    root.querySelector('#deliveryRefresh').addEventListener('click', loadData);
    root.querySelector('#deliveryAddZone').addEventListener('click', () => openZoneEditor());
    root.querySelector('#deliverySettingsForm').addEventListener('submit', saveSettings);
    root.querySelector('#deliveryZoneForm').addEventListener('submit', saveZone);
    root.querySelectorAll('[data-delivery-close]').forEach((button) => {
      button.addEventListener('click', () => root.querySelector('#deliveryZoneDialog').close());
    });
    root.querySelector('#deliveryZones').addEventListener('click', handleZoneAction);
    root.querySelector('#deliveryProducts').addEventListener('click', handleProductAction);
    root.querySelector('#deliveryQuoteRequests').addEventListener('submit', handleQuoteAction);
    root.querySelector('#deliveryZoneForm [name="areaName"]').addEventListener('input', (event) => {
      const slug = root.querySelector('#deliveryZoneForm [name="slug"]');
      if (!slug.dataset.touched) slug.value = makeSlug(event.target.value);
    });
    root.querySelector('#deliveryZoneForm [name="slug"]').addEventListener('input', (event) => {
      event.target.dataset.touched = 'true';
    });
  }

  async function loadData() {
    state.loading = true;
    setStatus('Loading delivery settings…');
    try {
      const result = await request('/api/admin/delivery');
      if (!result || !Array.isArray(result.zones) || !result.settings ||
          !Array.isArray(result.products) || !Array.isArray(result.quoteRequests)) {
        throw new Error('Delivery management returned an invalid response.');
      }
      state.zones = result.zones;
      state.settings = result.settings;
      state.products = result.products;
      state.quoteRequests = result.quoteRequests;
      fillSettings();
      renderZones();
      renderProducts();
      renderQuoteRequests();
      setStatus('Delivery settings are up to date.');
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      state.loading = false;
    }
  }

  function fillSettings() {
    const form = root.querySelector('#deliverySettingsForm');
    const settings = state.settings;
    form.elements.dispatchOrigin.value = settings.dispatch_origin || '';
    form.elements.minimumOrder.value = majorValue(settings.minimum_order_minor);
    form.elements.freeDeliveryEnabled.checked = Boolean(settings.free_delivery_enabled);
    form.elements.freeDeliveryThreshold.value = majorValue(settings.free_delivery_threshold_minor);
    form.elements.freeDeliveryAppliesToExpress.checked =
      Boolean(settings.free_delivery_applies_to_express);
    form.elements.customQuoteRequestsEnabled.checked =
      Boolean(settings.custom_quote_requests_enabled);
    const fees = settings.handling_fees_minor || {};
    form.elements.feeBulky.value = majorValue(fees.bulky || 0);
    form.elements.feeFragile.value = majorValue(fees.fragile || 0);
    form.elements.feePerishable.value = majorValue(fees.perishable || 0);
    form.elements.feeEvent.value = majorValue(fees.event || 0);
    form.elements.restrictedFrom.value = localDateValue(settings.restricted_from);
    form.elements.restrictedUntil.value = localDateValue(settings.restricted_until);
    form.elements.restrictionMessage.value = settings.restriction_message || '';
  }

  function renderZones() {
    const container = root.querySelector('#deliveryZones');
    const zones = state.zones.filter((zone) =>
      !state.search || `${zone.area_name} ${zone.slug}`.toLowerCase().includes(state.search));
    root.querySelector('#deliveryZoneCount').textContent =
      `${state.zones.length} ${state.zones.length === 1 ? 'zone' : 'zones'}`;
    if (!zones.length) {
      container.replaceChildren(node('p', 'delivery-empty', 'No delivery zones match this search.'));
      return;
    }
    container.replaceChildren(...zones.map((zone) => {
      const card = node('article', 'delivery-zone-card');
      const header = node('div', 'delivery-zone-card-header');
      const title = node('div');
      title.append(node('h3', '', zone.area_name));
      title.append(node('span', `delivery-state ${zone.active ? 'is-active' : ''}`,
        zone.active ? 'Active' : 'Inactive'));
      header.append(title);
      header.append(node('strong', 'delivery-zone-rate', formatMoney(zone.standard_fee_minor)));
      card.append(header);
      card.append(node('p', 'delivery-zone-caption', 'Standard delivery'));
      const details = node('dl', 'delivery-zone-details');
      [
        ['Express', zone.express_fee_minor === null ? 'Not configured' : formatMoney(zone.express_fee_minor)],
        ['Standard window', zone.standard_window || 'Schedule to be confirmed'],
        ['Express window', zone.express_window || '—'],
        ['Free delivery', zone.free_delivery_eligible ? 'Eligible' : 'Not eligible'],
        ['Special handling', formatMoney(zone.special_handling_fee_minor)],
        ['Minimum order', formatMoney(zone.minimum_order_minor)]
      ].forEach(([label, value]) => {
        const row = node('div');
        row.append(node('dt', '', label), node('dd', '', value));
        details.append(row);
      });
      card.append(details);
      if (zone.restriction_message) {
        card.append(node('p', 'delivery-restriction', zone.restriction_message));
      }
      const actions = node('div', 'delivery-zone-actions');
      const edit = node('button', 'website-secondary', 'Edit');
      edit.type = 'button';
      edit.dataset.zoneAction = 'edit';
      edit.dataset.zoneId = zone.id;
      const remove = node('button', 'website-secondary', 'Delete');
      remove.type = 'button';
      remove.dataset.zoneAction = 'delete';
      remove.dataset.zoneId = zone.id;
      actions.append(edit, remove);
      card.append(actions);
      return card;
    }));
  }

  function openZoneEditor(zone = null) {
    const dialog = root.querySelector('#deliveryZoneDialog');
    const form = root.querySelector('#deliveryZoneForm');
    form.reset();
    delete form.dataset.zoneId;
    root.querySelector('#deliveryZoneError').textContent = '';
    form.elements.displayOrder.value = String((state.zones.length + 1) * 10);
    form.elements.standardFee.value = '0';
    form.elements.specialHandlingFee.value = '0';
    form.elements.minimumOrder.value = '0';
    Array.from(form.elements.availableDays).forEach((input) => { input.checked = true; });
    if (zone) {
      form.dataset.zoneId = zone.id;
      root.querySelector('#deliveryZoneDialogTitle').textContent = `Edit ${zone.area_name}`;
      form.elements.areaName.value = zone.area_name;
      form.elements.slug.value = zone.slug;
      form.elements.slug.dataset.touched = 'true';
      form.elements.displayOrder.value = String(zone.display_order);
      form.elements.standardFee.value = majorValue(zone.standard_fee_minor);
      form.elements.expressFee.value = zone.express_fee_minor === null
        ? '' : majorValue(zone.express_fee_minor);
      form.elements.standardWindow.value = zone.standard_window || '';
      form.elements.expressWindow.value = zone.express_window || '';
      form.elements.specialHandlingFee.value = majorValue(zone.special_handling_fee_minor);
      form.elements.minimumOrder.value = majorValue(zone.minimum_order_minor);
      form.elements.freeDeliveryEligible.checked = Boolean(zone.free_delivery_eligible);
      form.elements.active.checked = Boolean(zone.active);
      form.elements.restrictedFrom.value = localDateValue(zone.restricted_from);
      form.elements.restrictedUntil.value = localDateValue(zone.restricted_until);
      form.elements.restrictionMessage.value = zone.restriction_message || '';
      const days = new Set(zone.available_days || []);
      Array.from(form.elements.availableDays).forEach((input) => {
        input.checked = days.has(Number(input.value));
      });
    } else {
      root.querySelector('#deliveryZoneDialogTitle').textContent = 'Add delivery zone';
      form.elements.slug.dataset.touched = '';
    }
    dialog.showModal();
  }

  function readZoneForm() {
    const form = root.querySelector('#deliveryZoneForm');
    const dayValues = Array.from(form.elements.availableDays)
      .filter((input) => input.checked)
      .map((input) => Number(input.value));
    if (!dayValues.length) throw new TypeError('Choose at least one available delivery day.');
    return {
      areaName: form.elements.areaName.value.trim(),
      slug: form.elements.slug.value.trim(),
      displayOrder: Number(form.elements.displayOrder.value),
      standardFeeMinor: minorValue(form.elements.standardFee.value),
      expressFeeMinor: minorValue(form.elements.expressFee.value, true),
      standardWindow: form.elements.standardWindow.value.trim(),
      expressWindow: form.elements.expressWindow.value.trim(),
      availableDays: dayValues,
      freeDeliveryEligible: form.elements.freeDeliveryEligible.checked,
      specialHandlingFeeMinor: minorValue(form.elements.specialHandlingFee.value),
      minimumOrderMinor: minorValue(form.elements.minimumOrder.value),
      active: form.elements.active.checked,
      restrictedFrom: utcDateValue(form.elements.restrictedFrom.value),
      restrictedUntil: utcDateValue(form.elements.restrictedUntil.value),
      restrictionMessage: form.elements.restrictionMessage.value.trim()
    };
  }

  async function saveZone(event) {
    event.preventDefault();
    const form = root.querySelector('#deliveryZoneForm');
    const button = root.querySelector('#deliveryZoneSave');
    button.disabled = true;
    try {
      const zone = readZoneForm();
      const zoneId = form.dataset.zoneId;
      await request(zoneId
        ? `/api/admin/delivery/zones/${encodeURIComponent(zoneId)}`
        : '/api/admin/delivery/zones', {
        method: zoneId ? 'PUT' : 'POST',
        body: JSON.stringify(zone)
      });
      root.querySelector('#deliveryZoneDialog').close();
      await loadData();
    } catch (error) {
      root.querySelector('#deliveryZoneError').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  async function handleZoneAction(event) {
    const button = event.target.closest('button[data-zone-action]');
    if (!button) return;
    const zone = state.zones.find((item) => item.id === button.dataset.zoneId);
    if (!zone) return;
    if (button.dataset.zoneAction === 'edit') {
      openZoneEditor(zone);
      return;
    }
    if (!window.confirm(`Delete the delivery zone “${zone.area_name}”? Existing orders keep their saved delivery details.`)) return;
    button.disabled = true;
    try {
      await request(`/api/admin/delivery/zones/${encodeURIComponent(zone.id)}`, { method: 'DELETE' });
      await loadData();
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function saveSettings(event) {
    event.preventDefault();
    const form = root.querySelector('#deliverySettingsForm');
    const submit = root.querySelector('#deliverySettingsSave');
    submit.disabled = true;
    try {
      const settings = {
        dispatchOrigin: form.elements.dispatchOrigin.value.trim(),
        minimumOrderMinor: minorValue(form.elements.minimumOrder.value),
        freeDeliveryEnabled: form.elements.freeDeliveryEnabled.checked,
        freeDeliveryThresholdMinor: minorValue(form.elements.freeDeliveryThreshold.value, true),
        freeDeliveryAppliesToExpress: form.elements.freeDeliveryAppliesToExpress.checked,
        handlingFeesMinor: {
          bulky: minorValue(form.elements.feeBulky.value),
          fragile: minorValue(form.elements.feeFragile.value),
          perishable: minorValue(form.elements.feePerishable.value),
          event: minorValue(form.elements.feeEvent.value)
        },
        customQuoteRequestsEnabled: form.elements.customQuoteRequestsEnabled.checked,
        restrictedFrom: utcDateValue(form.elements.restrictedFrom.value),
        restrictedUntil: utcDateValue(form.elements.restrictedUntil.value),
        restrictionMessage: form.elements.restrictionMessage.value.trim()
      };
      await request('/api/admin/delivery/settings', {
        method: 'PUT',
        body: JSON.stringify(settings)
      });
      await loadData();
      setStatus('Checkout rules saved.');
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      submit.disabled = false;
    }
  }

  function renderProducts() {
    const body = root.querySelector('#deliveryProducts');
    const products = state.products.filter((product) =>
      !state.search || product.name.toLowerCase().includes(state.search));
    if (!products.length) {
      const row = node('tr');
      const cell = node('td', 'delivery-empty', 'No products match this search.');
      cell.colSpan = 6;
      row.append(cell);
      body.replaceChildren(row);
      return;
    }
    body.replaceChildren(...products.map((product) => {
      const row = node('tr');
      const name = node('td');
      name.append(node('strong', '', product.name));
      row.append(name, node('td', '', product.status));
      const selected = new Set((product.apparel_product_delivery_handling || [])
        .map((item) => item.handling_class));
      ['bulky', 'fragile', 'perishable'].forEach((handlingClass) => {
        const cell = node('td');
        const label = node('label', 'delivery-checkbox delivery-checkbox--center');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = handlingClass;
        checkbox.dataset.handlingClass = handlingClass;
        checkbox.checked = selected.has(handlingClass);
        checkbox.setAttribute('aria-label', `${handlingClass} handling for ${product.name}`);
        label.append(checkbox);
        cell.append(label);
        row.append(cell);
      });
      const actionCell = node('td');
      const button = node('button', 'website-secondary', 'Save');
      button.type = 'button';
      button.dataset.productAction = 'save-handling';
      button.dataset.productId = product.id;
      actionCell.append(button);
      row.append(actionCell);
      return row;
    }));
  }

  async function handleProductAction(event) {
    const button = event.target.closest('button[data-product-action]');
    if (!button) return;
    const row = button.closest('tr');
    const handlingClasses = [...row.querySelectorAll('[data-handling-class]:checked')]
      .map((input) => input.dataset.handlingClass);
    button.disabled = true;
    try {
      await request(`/api/admin/delivery/products/${encodeURIComponent(button.dataset.productId)}/handling`, {
        method: 'PUT',
        body: JSON.stringify({ handlingClasses })
      });
      setStatus('Product handling classification saved.');
      await loadData();
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  function renderQuoteRequests() {
    const container = root.querySelector('#deliveryQuoteRequests');
    const requests = state.quoteRequests.filter((quote) =>
      !state.search || `${quote.request_number} ${quote.customer_name} ${quote.area_text}`
        .toLowerCase().includes(state.search));
    root.querySelector('#deliveryQuoteCount').textContent =
      `${state.quoteRequests.length} ${state.quoteRequests.length === 1 ? 'request' : 'requests'}`;
    if (!requests.length) {
      container.replaceChildren(node('p', 'delivery-empty', 'No custom delivery quote requests.'));
      return;
    }
    container.replaceChildren(...requests.map((quote) => {
      const card = node('article', 'delivery-quote-card');
      const heading = node('div', 'delivery-quote-heading');
      const title = node('div');
      title.append(node('h3', '', quote.request_number));
      title.append(node('p', '', `${quote.area_text} · ${quote.status}`));
      heading.append(title);
      heading.append(node('time', '', new Date(quote.created_at).toLocaleString('en-KE')));
      card.append(heading);
      const contact = node('p', 'delivery-quote-contact');
      contact.textContent = `${quote.customer_name} · ${quote.customer_phone} · ${quote.customer_email}`;
      card.append(contact);
      card.append(node('p', 'delivery-quote-address', quote.delivery_address));
      const lines = Array.isArray(quote.items) ? quote.items : [];
      card.append(node('p', 'delivery-quote-items',
        lines.map((item) => `${item.productName || item.sku} × ${item.quantity}`).join(' · ') || 'No item details'));
      const form = node('form', 'delivery-quote-form');
      form.dataset.requestId = quote.id;
      const feeLabel = node('label', '', 'Quoted fee (KES)');
      const fee = document.createElement('input');
      fee.type = 'number';
      fee.min = '0';
      fee.step = '0.01';
      fee.required = false;
      fee.value = quote.quoted_fee_minor === null ? '' : majorValue(quote.quoted_fee_minor);
      fee.dataset.quoteField = 'fee';
      feeLabel.append(fee);
      const estimateLabel = node('label', '', 'Delivery estimate');
      const estimate = document.createElement('input');
      estimate.maxLength = 120;
      estimate.value = quote.estimate || '';
      estimate.dataset.quoteField = 'estimate';
      estimateLabel.append(estimate);
      const noteLabel = node('label', '', 'Response / follow-up note');
      const note = document.createElement('textarea');
      note.maxLength = 1000;
      note.value = quote.response_note || '';
      note.dataset.quoteField = 'note';
      noteLabel.append(note);
      form.append(feeLabel, estimateLabel, noteLabel);
      const actions = node('div', 'delivery-quote-actions');
      const sendQuote = node('button', 'page-primary-button', 'Save quote');
      sendQuote.type = 'submit';
      sendQuote.dataset.quoteStatus = 'quoted';
      const decline = node('button', 'website-secondary', 'Decline');
      decline.type = 'submit';
      decline.dataset.quoteStatus = 'declined';
      actions.append(sendQuote, decline);
      form.append(actions);
      card.append(form);
      return card;
    }));
  }

  async function handleQuoteAction(event) {
    event.preventDefault();
    const form = event.target.closest('form.delivery-quote-form');
    const submitter = event.submitter;
    if (!form || !submitter?.dataset.quoteStatus) return;
    const status = submitter.dataset.quoteStatus;
    const feeInput = form.querySelector('[data-quote-field="fee"]');
    const button = submitter;
    button.disabled = true;
    try {
      const quotedFeeMinor = status === 'quoted' ? minorValue(feeInput.value) : null;
      await request(`/api/admin/delivery/quote-requests/${encodeURIComponent(form.dataset.requestId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          quotedFeeMinor,
          estimate: form.querySelector('[data-quote-field="estimate"]').value.trim(),
          responseNote: form.querySelector('[data-quote-field="note"]').value.trim()
        })
      });
      await loadData();
      setStatus(status === 'quoted'
        ? 'Delivery quote saved. Contact the customer to share it.'
        : 'Quote request marked declined.');
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  window.addEventListener('rafa-delivery-opened', () => {
    loadData();
  });
  window.addEventListener('rafa-delivery-search', (event) => {
    state.search = String(event.detail?.q || '').trim().toLowerCase();
    renderZones();
    renderProducts();
    renderQuoteRequests();
  });
  window.addEventListener('rafa-admin-signed-out', () => {
    state.zones = [];
    state.products = [];
    state.quoteRequests = [];
    setStatus('Sign in to manage delivery settings.');
  });

  renderShell();
})();
