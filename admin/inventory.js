'use strict';

(() => {
  const root = document.getElementById('catalogueInventoryPanel');
  if (!root) return;

  const configuredBase = document.querySelector('meta[name="rafa-api-base"]')?.content.trim();
  const apiBase = (configuredBase || (
    ['localhost', '127.0.0.1'].includes(window.location.hostname)
      ? `${window.location.protocol}//${window.location.hostname}:3001`
      : ''
  )).replace(/\/$/, '');
  const state = {
    authenticated: false,
    canRead: false,
    canWrite: false,
    items: [],
    page: 1,
    total: 0,
    requestSequence: 0,
    selectedVariant: null
  };

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function status(message, kind = '') {
    const element = root.querySelector('#inventoryStatus');
    element.textContent = message;
    element.dataset.kind = kind;
  }

  function errorMessage(result, statusCode) {
    return result?.message || result?.error?.message || result?.error ||
      `Request failed (${statusCode}).`;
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
    const result = response.status === 204 ? null : await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(errorMessage(result, response.status));
    return result;
  }

  function renderShell() {
    root.innerHTML = `
      <section class="inventory-view" aria-label="Apparel inventory">
        <div class="inventory-toolbar">
          <label>Search product or SKU
            <input id="inventorySearch" type="search" maxlength="100" autocomplete="off">
          </label>
          <label>Availability
            <select id="inventoryAvailability">
              <option value="all">All variants</option>
              <option value="low_stock">Low stock</option>
              <option value="out_of_stock">Out of stock</option>
              <option value="in_stock">In stock</option>
            </select>
          </label>
          <button class="catalogue-button" id="inventoryRefresh" type="button">Refresh</button>
        </div>
        <div class="inventory-summary" aria-label="Inventory summary">
          <article><span>Variants tracked</span><strong id="inventoryVariantCount">0</strong></article>
          <article><span>Low stock</span><strong id="inventoryLowStockCount">0</strong></article>
          <article><span>Unavailable</span><strong id="inventoryOutOfStockCount">0</strong></article>
        </div>
        <p class="inventory-status" id="inventoryStatus" role="status" aria-live="polite"></p>
        <div class="inventory-table-wrap">
          <table class="inventory-table">
            <thead><tr>
              <th>Product / variant</th><th>SKU</th><th>On hand</th><th>Reserved</th>
              <th>Available</th><th>Low-stock alert at</th><th>Last movement</th><th>Actions</th>
            </tr></thead>
            <tbody id="inventoryRows"></tbody>
          </table>
        </div>
        <nav class="inventory-pagination" aria-label="Inventory pages">
          <span id="inventoryPageStatus">Page 1</span>
          <button class="catalogue-button" id="inventoryPrevious" type="button" disabled>Previous</button>
          <button class="catalogue-button" id="inventoryNext" type="button" disabled>Next</button>
        </nav>
      </section>
      <dialog class="catalogue-dialog inventory-dialog" id="inventoryMovementDialog" aria-labelledby="inventoryMovementTitle">
        <form class="catalogue-dialog-form" id="inventoryMovementForm">
          <header class="catalogue-dialog-header">
            <div><h2 id="inventoryMovementTitle">Record stock movement</h2><p id="inventoryMovementVariant"></p></div>
            <button class="catalogue-button" type="button" data-inventory-close="inventoryMovementDialog">Close</button>
          </header>
          <div class="catalogue-dialog-content">
            <label class="catalogue-field">Movement type
              <select id="inventoryMovementType">
                <option value="opening">Opening stock</option>
                <option value="received">Received</option>
                <option value="sold">Sold</option>
                <option value="returned">Returned</option>
                <option value="adjusted">Adjustment</option>
              </select>
            </label>
            <label class="catalogue-field" id="inventoryQuantityLabel">Quantity<input id="inventoryQuantity" type="number" min="1" max="2000000000" step="1" required value="1"></label>
            <p class="inventory-form-help" id="inventoryMovementHelp">Enter units received. Every movement is retained in the stock ledger.</p>
            <label class="catalogue-field">Reason / reference<input id="inventoryMovementNote" maxlength="500" required></label>
            <p class="catalogue-form-status" id="inventoryMovementStatus" role="status" aria-live="polite"></p>
          </div>
          <footer class="catalogue-sticky-save">
            <span></span><div class="catalogue-form-actions">
              <button class="catalogue-button" type="button" data-inventory-close="inventoryMovementDialog">Cancel</button>
              <button class="catalogue-button catalogue-button--primary" type="submit">Record movement</button>
            </div>
          </footer>
        </form>
      </dialog>
      <dialog class="catalogue-dialog inventory-dialog" id="inventoryReconcileDialog" aria-labelledby="inventoryReconcileTitle">
        <form class="catalogue-dialog-form" id="inventoryReconcileForm">
          <header class="catalogue-dialog-header">
            <div><h2 id="inventoryReconcileTitle">Reconcile stock count</h2><p id="inventoryReconcileVariant"></p></div>
            <button class="catalogue-button" type="button" data-inventory-close="inventoryReconcileDialog">Close</button>
          </header>
          <div class="catalogue-dialog-content">
            <label class="catalogue-field">Physical count
              <input id="inventoryCountedQuantity" type="number" min="0" max="2000000000" step="1" required>
            </label>
            <p class="inventory-form-help" id="inventoryCurrentQuantity"></p>
            <label class="catalogue-field">Count note<input id="inventoryReconcileNote" maxlength="500" required></label>
            <p class="catalogue-form-status" id="inventoryReconcileStatus" role="status" aria-live="polite"></p>
          </div>
          <footer class="catalogue-sticky-save">
            <span></span><div class="catalogue-form-actions">
              <button class="catalogue-button" type="button" data-inventory-close="inventoryReconcileDialog">Cancel</button>
              <button class="catalogue-button catalogue-button--primary" type="submit">Save count</button>
            </div>
          </footer>
        </form>
      </dialog>
      <dialog class="catalogue-dialog inventory-dialog" id="inventoryHistoryDialog" aria-labelledby="inventoryHistoryTitle">
        <div class="catalogue-dialog-form">
          <header class="catalogue-dialog-header">
            <div><h2 id="inventoryHistoryTitle">Movement history</h2><p id="inventoryHistoryVariant"></p></div>
            <button class="catalogue-button" type="button" data-inventory-close="inventoryHistoryDialog">Close</button>
          </header>
          <div class="catalogue-dialog-content">
            <p class="catalogue-form-status" id="inventoryHistoryStatus" role="status" aria-live="polite"></p>
            <div class="inventory-history-wrap"><table class="inventory-history-table">
              <thead><tr><th>Date</th><th>Type</th><th>Change</th><th>Reason</th></tr></thead>
              <tbody id="inventoryHistoryRows"></tbody>
            </table></div>
          </div>
        </div>
      </dialog>`;
    bindEvents();
  }

  function availabilityQuery() {
    const params = new URLSearchParams({
      q: root.querySelector('#inventorySearch').value.trim(),
      availability: root.querySelector('#inventoryAvailability').value,
      page: String(state.page),
      limit: '50'
    });
    return params.toString();
  }

  async function loadInventory() {
    if (!state.authenticated || !state.canRead) {
      status('Your account does not have permission to read apparel inventory.', 'error');
      return;
    }
    const sequence = ++state.requestSequence;
    status('Loading inventory…');
    try {
      const result = await request(`/api/admin/inventory?${availabilityQuery()}`);
      if (sequence !== state.requestSequence) return;
      if (!result || !Array.isArray(result.items) || !result.meta || !result.summary ||
          ![result.meta.page, result.meta.total, result.meta.pages,
            result.summary.variants, result.summary.lowStock, result.summary.outOfStock]
            .every((value) => Number.isSafeInteger(value) && value >= 0)) {
        throw new Error('The inventory service returned an invalid response.');
      }
      state.items = result.items;
      state.total = result.meta.total;
      state.page = result.meta.page;
      root.querySelector('#inventoryVariantCount').textContent =
        result.summary.variants.toLocaleString('en-KE');
      root.querySelector('#inventoryLowStockCount').textContent =
        result.summary.lowStock.toLocaleString('en-KE');
      root.querySelector('#inventoryOutOfStockCount').textContent =
        result.summary.outOfStock.toLocaleString('en-KE');
      renderItems(result.meta || {});
      status(`${state.total.toLocaleString('en-KE')} variant${state.total === 1 ? '' : 's'} found.`);
    } catch (error) {
      if (sequence !== state.requestSequence) return;
      state.items = [];
      renderItems({});
      status(error.message, 'error');
    }
  }

  function itemLabel(item) {
    const attributes = Array.isArray(item.attributes)
      ? item.attributes.map((attribute) => `${attribute.name}: ${attribute.value}`).join(' · ')
      : '';
    return `${item.product_name} · ${item.sku}${attributes ? ` · ${attributes}` : ''}`;
  }

  function renderItems(meta) {
    const rows = root.querySelector('#inventoryRows');
    rows.replaceChildren();
    if (!state.items.length) {
      const row = node('tr');
      const cell = node('td', 'inventory-empty', 'No apparel variants match this inventory view.');
      cell.colSpan = 8;
      row.append(cell);
      rows.append(row);
    }
    state.items.forEach((item) => {
      const row = node('tr');
      const productCell = node('td');
      const product = node('strong', 'inventory-product', item.product_name);
      const variant = node('small', 'inventory-subtext',
        (item.attributes || []).map((attribute) => `${attribute.name}: ${attribute.value}`).join(' · ') ||
        item.product_status);
      productCell.append(product, variant);
      row.append(productCell);
      row.append(node('td', 'inventory-sku', item.sku));

      const onHand = Number(item.quantity_on_hand);
      const quantityCell = node('td');
      const quantity = node('span', 'inventory-quantity', Number.isInteger(onHand) ? onHand.toLocaleString('en-KE') : '—');
      quantity.dataset.lowStock = String(Boolean(item.is_low_stock));
      quantityCell.append(quantity);
      row.append(quantityCell);
      const reserved = Number(item.reserved_quantity || 0);
      row.append(node('td', 'inventory-quantity', Number.isInteger(reserved)
        ? reserved.toLocaleString('en-KE')
        : '—'));
      const available = Number(item.available_quantity ?? (onHand - reserved));
      const availableCell = node('td');
      const availableQuantity = node('span', 'inventory-quantity',
        Number.isInteger(available) ? available.toLocaleString('en-KE') : '—');
      availableQuantity.dataset.lowStock = String(Boolean(item.is_low_stock));
      availableCell.append(availableQuantity);
      row.append(availableCell);

      const thresholdCell = node('td');
      const thresholdInput = document.createElement('input');
      thresholdInput.type = 'number';
      thresholdInput.min = '0';
      thresholdInput.max = '2000000000';
      thresholdInput.step = '1';
      thresholdInput.value = String(item.reorder_threshold);
      thresholdInput.className = 'inventory-threshold-input';
      thresholdInput.setAttribute('aria-label', `Low-stock alert threshold for ${item.sku}`);
      thresholdInput.dataset.inventoryThreshold = item.variant_id;
      const saveThreshold = node('button', 'inventory-mini-button', 'Save');
      saveThreshold.type = 'button';
      saveThreshold.dataset.inventoryAction = 'threshold';
      saveThreshold.dataset.variantId = item.variant_id;
      thresholdCell.append(thresholdInput, saveThreshold);
      row.append(thresholdCell);

      const lastMovement = item.latest_movement_at
        ? new Date(item.latest_movement_at).toLocaleDateString('en-KE')
        : 'No movements';
      row.append(node('td', 'inventory-subtext', lastMovement));
      const actions = node('td', 'inventory-row-actions');
      for (const [action, label] of [
        ['movement', 'Adjust stock'],
        ['reconcile', 'Count'],
        ['history', 'History']
      ]) {
        const button = node('button', 'inventory-mini-button', label);
        button.type = 'button';
        button.dataset.inventoryAction = action;
        button.dataset.variantId = item.variant_id;
        actions.append(button);
      }
      actions.querySelectorAll('button').forEach((button) => {
        button.disabled = !state.canWrite;
      });
      saveThreshold.disabled = !state.canWrite;
      row.append(actions);
      rows.append(row);
    });

    const page = Number(meta.page || state.page);
    const pages = Number(meta.pages || 0);
    root.querySelector('#inventoryPageStatus').textContent =
      pages ? `Page ${page} of ${pages}` : 'Page 1';
    root.querySelector('#inventoryPrevious').disabled = page <= 1;
    root.querySelector('#inventoryNext').disabled = !pages || page >= pages;
  }

  function selectedVariant(id) {
    return state.items.find((item) => item.variant_id === id) || null;
  }

  function openMovement(item) {
    state.selectedVariant = item;
    root.querySelector('#inventoryMovementVariant').textContent = itemLabel(item);
    root.querySelector('#inventoryMovementForm').reset();
    updateMovementHelp();
    root.querySelector('#inventoryMovementDialog').showModal();
  }

  function openReconciliation(item) {
    state.selectedVariant = item;
    root.querySelector('#inventoryReconcileVariant').textContent = itemLabel(item);
    root.querySelector('#inventoryCurrentQuantity').textContent =
      `System stock on hand: ${item.quantity_on_hand}. A variance is recorded as an adjustment; the original movement history is retained.`;
    root.querySelector('#inventoryCountedQuantity').value = String(item.quantity_on_hand);
    root.querySelector('#inventoryReconcileNote').value = '';
    root.querySelector('#inventoryReconcileStatus').textContent = '';
    root.querySelector('#inventoryReconcileDialog').showModal();
  }

  function updateMovementHelp() {
    const type = root.querySelector('#inventoryMovementType').value;
    const quantity = root.querySelector('#inventoryQuantity');
    const label = root.querySelector('#inventoryQuantityLabel');
    const help = root.querySelector('#inventoryMovementHelp');
    if (type === 'adjusted') {
      quantity.min = '-2000000000';
      quantity.value = '1';
      label.firstChild.textContent = 'Change in stock (+/-)';
      help.textContent = 'Use a positive number to add stock or a negative number to reduce it.';
    } else {
      quantity.min = '1';
      quantity.value = '1';
      label.firstChild.textContent = 'Quantity';
      help.textContent = type === 'sold'
        ? 'Enter units sold. The ledger records this as a stock decrease.'
        : 'Enter units added. Every movement is retained in the stock ledger.';
    }
  }

  async function submitMovement(event) {
    event.preventDefault();
    const item = state.selectedVariant;
    const movementType = root.querySelector('#inventoryMovementType').value;
    const amount = Number(root.querySelector('#inventoryQuantity').value);
    const note = root.querySelector('#inventoryMovementNote').value.trim();
    const quantityDelta = movementType === 'sold' ? -amount : amount;
    if (!item || !Number.isSafeInteger(quantityDelta) || quantityDelta === 0 ||
        Math.abs(quantityDelta) > 2000000000 || !note) {
      root.querySelector('#inventoryMovementStatus').textContent =
        'Enter a non-zero whole-number change and a reason.';
      return;
    }
    try {
      await request('/api/admin/inventory/movements', {
        method: 'POST',
        body: JSON.stringify({
          variantId: item.variant_id,
          movementType,
          quantityDelta,
          note
        })
      });
      root.querySelector('#inventoryMovementDialog').close();
      status('Stock movement recorded.', 'success');
      await loadInventory();
    } catch (error) {
      root.querySelector('#inventoryMovementStatus').textContent = error.message;
    }
  }

  async function submitReconciliation(event) {
    event.preventDefault();
    const item = state.selectedVariant;
    const countedQuantity = Number(root.querySelector('#inventoryCountedQuantity').value);
    const note = root.querySelector('#inventoryReconcileNote').value.trim();
    if (!item || !Number.isSafeInteger(countedQuantity) || countedQuantity < 0 ||
        countedQuantity > 2000000000 || !note) {
      root.querySelector('#inventoryReconcileStatus').textContent =
        'Enter a non-negative whole-number count and a note.';
      return;
    }
    try {
      const result = await request(
        `/api/admin/inventory/variants/${encodeURIComponent(item.variant_id)}/reconcile`,
        { method: 'POST', body: JSON.stringify({ countedQuantity, note }) }
      );
      root.querySelector('#inventoryReconcileDialog').close();
      status(result.difference
        ? `Count reconciled with a ${result.difference > 0 ? '+' : ''}${result.difference} unit adjustment.`
        : 'Count reconciled; no stock adjustment was needed.', 'success');
      await loadInventory();
    } catch (error) {
      root.querySelector('#inventoryReconcileStatus').textContent = error.message;
    }
  }

  async function saveThreshold(variantId, input) {
    const reorderThreshold = Number(input.value);
    if (!Number.isSafeInteger(reorderThreshold) || reorderThreshold < 0 ||
        reorderThreshold > 2000000000) {
      status('Low-stock threshold must be a non-negative whole number.', 'error');
      return;
    }
    try {
      await request(
        `/api/admin/inventory/variants/${encodeURIComponent(variantId)}/reorder-threshold`,
        { method: 'PUT', body: JSON.stringify({ reorderThreshold }) }
      );
      status('Low-stock threshold saved.', 'success');
      await loadInventory();
    } catch (error) {
      status(error.message, 'error');
    }
  }

  async function showHistory(item) {
    state.selectedVariant = item;
    root.querySelector('#inventoryHistoryVariant').textContent = itemLabel(item);
    const rows = root.querySelector('#inventoryHistoryRows');
    rows.replaceChildren();
    root.querySelector('#inventoryHistoryStatus').textContent = 'Loading movement history…';
    root.querySelector('#inventoryHistoryDialog').showModal();
    try {
      const result = await request(
        `/api/admin/inventory/variants/${encodeURIComponent(item.variant_id)}/movements`
      );
      if (!result || !Array.isArray(result.items)) {
        throw new Error('Movement history returned an invalid response.');
      }
      rows.replaceChildren();
      if (!result.items.length) {
        const row = node('tr');
        const cell = node('td', 'inventory-empty', 'No movements recorded yet.');
        cell.colSpan = 4;
        row.append(cell);
        rows.append(row);
      }
      result.items.forEach((movement) => {
        const row = node('tr');
        row.append(node('td', '', new Date(movement.created_at).toLocaleString('en-KE')));
        row.append(node('td', '', movement.movement_type));
        const delta = Number(movement.quantity_delta);
        row.append(node('td', '', `${delta > 0 ? '+' : ''}${delta}`));
        row.append(node('td', '', movement.note));
        rows.append(row);
      });
      root.querySelector('#inventoryHistoryStatus').textContent =
        `${result.items.length} movement${result.items.length === 1 ? '' : 's'} shown.`;
    } catch (error) {
      root.querySelector('#inventoryHistoryStatus').textContent = error.message;
    }
  }

  function bindEvents() {
    let searchTimer;
    root.querySelector('#inventorySearch').addEventListener('input', () => {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        state.page = 1;
        loadInventory();
      }, 250);
    });
    root.querySelector('#inventoryAvailability').addEventListener('change', () => {
      state.page = 1;
      loadInventory();
    });
    root.querySelector('#inventoryRefresh').addEventListener('click', loadInventory);
    root.querySelector('#inventoryPrevious').addEventListener('click', () => {
      if (state.page > 1) {
        state.page -= 1;
        loadInventory();
      }
    });
    root.querySelector('#inventoryNext').addEventListener('click', () => {
      if (state.page < Math.ceil(state.total / 50)) {
        state.page += 1;
        loadInventory();
      }
    });
    root.querySelector('#inventoryRows').addEventListener('click', (event) => {
      const button = event.target.closest('[data-inventory-action]');
      if (!button) return;
      const item = selectedVariant(button.dataset.variantId);
      if (!item) return;
      if (button.dataset.inventoryAction === 'threshold') {
        return saveThreshold(
          item.variant_id,
          button.closest('tr').querySelector('[data-inventory-threshold]')
        );
      }
      if (button.dataset.inventoryAction === 'movement') openMovement(item);
      if (button.dataset.inventoryAction === 'reconcile') openReconciliation(item);
      if (button.dataset.inventoryAction === 'history') showHistory(item);
    });
    root.querySelector('#inventoryMovementType').addEventListener('change', updateMovementHelp);
    root.querySelector('#inventoryMovementForm').addEventListener('submit', submitMovement);
    root.querySelector('#inventoryReconcileForm').addEventListener('submit', submitReconciliation);
    root.querySelectorAll('[data-inventory-close]').forEach((button) => {
      button.addEventListener('click', () =>
        root.querySelector(`#${button.dataset.inventoryClose}`).close());
    });
  }

  renderShell();
  window.addEventListener('rafa-admin-authenticated', (event) => {
    const user = event.detail?.user;
    state.authenticated = Boolean(user);
    const permissions = new Set(user?.permissions || []);
    state.canRead = permissions.has('apparel.inventory.read');
    state.canWrite = permissions.has('apparel.inventory.write');
  });
  window.addEventListener('rafa-admin-signed-out', () => {
    state.requestSequence += 1;
    state.authenticated = false;
    state.canRead = false;
    state.canWrite = false;
    state.items = [];
    state.total = 0;
    state.selectedVariant = null;
    root.querySelector('#inventoryRows').replaceChildren();
    root.querySelector('#inventoryVariantCount').textContent = '0';
    root.querySelector('#inventoryLowStockCount').textContent = '0';
    root.querySelector('#inventoryOutOfStockCount').textContent = '0';
    status('Sign in to view apparel inventory.');
    root.querySelector('#inventoryMovementDialog').close();
    root.querySelector('#inventoryReconcileDialog').close();
    root.querySelector('#inventoryHistoryDialog').close();
  });
  window.addEventListener('rafa-apparel-inventory-opened', loadInventory);
})();
