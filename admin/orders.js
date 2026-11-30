'use strict';

(() => {
  const root = document.getElementById('catalogueOrdersPanel');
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
    canManageReturns: false,
    orders: [],
    options: [],
    page: 1,
    total: 0,
    requestSequence: 0,
    orderSequence: 0,
    activeOrder: null,
    createRequestId: null,
    returnRequestId: null,
    itemRowCount: 0,
    pendingAction: null,
    pendingReturn: null
  };

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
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
      if (options.requestId) headers.set('X-Request-ID', options.requestId);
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

  function status(message, kind = '') {
    const element = root.querySelector('#ordersStatus');
    element.textContent = message;
    element.dataset.kind = kind;
  }

  function formatMoney(minor) {
    const amount = Number(minor);
    if (!Number.isSafeInteger(amount)) return '—';
    return `KES ${(amount / 100).toLocaleString('en-KE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })}`;
  }

  function formatDate(value, includeTime = false) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return date.toLocaleString('en-KE', includeTime
      ? { dateStyle: 'medium', timeStyle: 'short' }
      : { dateStyle: 'medium' });
  }

  function makeRequestId() {
    if (!globalThis.crypto?.randomUUID) {
      throw new Error('This browser cannot create a secure order request ID. Update the browser and retry.');
    }
    return globalThis.crypto.randomUUID();
  }

  function renderShell() {
    root.innerHTML = `
      <section class="orders-view" aria-label="Apparel orders">
        <div class="orders-toolbar">
          <label>Search order or customer
            <input id="ordersSearch" type="search" maxlength="100" autocomplete="off">
          </label>
          <label>Order status
            <select id="ordersStatusFilter">
              <option value="all">All orders</option>
              <option value="pending_payment">Pending payment</option>
              <option value="paid">Paid</option>
              <option value="packed">Packed</option>
              <option value="shipped">Shipped</option>
              <option value="delivered">Delivered</option>
              <option value="cancelled">Cancelled</option>
              <option value="returned">Returned</option>
            </select>
          </label>
          <button class="catalogue-button" id="ordersRefresh" type="button">Refresh</button>
          <button class="catalogue-button catalogue-button--primary" id="ordersNew" type="button">New manual order</button>
        </div>
        <p class="orders-policy-note">Website checkouts and staff-entered orders appear here together. M-Pesa orders are confirmed by Daraja; manual payment references are recorded by staff.</p>
        <p class="orders-status" id="ordersStatus" role="status" aria-live="polite"></p>
        <div class="orders-table-wrap">
          <table class="orders-table">
            <thead><tr><th>Order</th><th>Source</th><th>Customer</th><th>Items</th><th>Total</th><th>Status</th><th>Created</th><th>Actions</th></tr></thead>
            <tbody id="ordersRows"></tbody>
          </table>
        </div>
        <nav class="orders-pagination" aria-label="Order pages">
          <span id="ordersPageStatus">Page 1</span>
          <button class="catalogue-button" id="ordersPrevious" type="button" disabled>Previous</button>
          <button class="catalogue-button" id="ordersNext" type="button" disabled>Next</button>
        </nav>
      </section>
      <dialog class="catalogue-dialog orders-dialog" id="ordersCreateDialog" aria-labelledby="ordersCreateTitle">
        <form class="catalogue-dialog-form" id="ordersCreateForm">
          <header class="catalogue-dialog-header">
            <div><h2 id="ordersCreateTitle">Create manual order</h2><p>Prices and available stock are checked again by the server.</p></div>
            <button class="catalogue-button" type="button" data-orders-close="ordersCreateDialog">Close</button>
          </header>
          <div class="catalogue-dialog-content">
            <p class="orders-policy-note">This creates an order and reserves stock. It does not charge the customer. Confirm payment only after receiving it offline.</p>
            <div class="orders-form-grid">
              <label class="catalogue-field">Customer name<input id="ordersCustomerName" maxlength="160" required></label>
              <label class="catalogue-field">Phone<input id="ordersCustomerPhone" type="tel" maxlength="32" required></label>
              <label class="catalogue-field">Email (optional)<input id="ordersCustomerEmail" type="email" maxlength="254"></label>
              <label class="catalogue-field orders-field-wide">Delivery address<input id="ordersDeliveryAddress" maxlength="1000" required></label>
              <label class="catalogue-field orders-field-wide">Delivery notes<textarea id="ordersDeliveryNotes" maxlength="500"></textarea></label>
            </div>
            <div class="orders-item-heading"><h3>Items</h3><button class="catalogue-button" type="button" id="ordersAddItem">Add variant</button></div>
            <div class="orders-item-rows" id="ordersItemRows"></div>
            <p class="orders-subtotal" id="ordersCreateSubtotal">Items subtotal: KES 0.00 · delivery not included</p>
            <p class="catalogue-form-status" id="ordersCreateStatus" role="status" aria-live="polite"></p>
          </div>
          <footer class="catalogue-sticky-save">
            <span></span><div class="catalogue-form-actions">
              <button class="catalogue-button" type="button" data-orders-close="ordersCreateDialog">Cancel</button>
              <button class="catalogue-button catalogue-button--primary" type="submit" id="ordersCreateSubmit">Create order</button>
            </div>
          </footer>
        </form>
      </dialog>
      <dialog class="catalogue-dialog orders-dialog" id="ordersDetailDialog" aria-labelledby="ordersDetailTitle">
        <div class="catalogue-dialog-form">
          <header class="catalogue-dialog-header">
            <div><h2 id="ordersDetailTitle">Order details</h2><p id="ordersDetailSummary"></p></div>
            <button class="catalogue-button" type="button" data-orders-close="ordersDetailDialog">Close</button>
          </header>
          <div class="catalogue-dialog-content">
            <div class="orders-detail-actions" id="ordersDetailActions"></div>
            <section class="orders-detail-section"><h3>Items</h3><div class="orders-detail-table-wrap">
              <table class="orders-detail-table"><thead><tr><th>Product</th><th>SKU</th><th>Qty</th><th>Unit price</th><th>Line total</th></tr></thead><tbody id="ordersDetailItems"></tbody></table>
            </div><p class="orders-subtotal" id="ordersDetailSubtotal"></p></section>
            <section class="orders-detail-section"><h3>Returns</h3><div id="ordersReturns"></div></section>
            <section class="orders-detail-section"><h3>Order history</h3><ol class="orders-timeline" id="ordersTimeline"></ol></section>
          </div>
        </div>
      </dialog>
      <dialog class="catalogue-dialog orders-dialog" id="ordersActionDialog" aria-labelledby="ordersActionTitle">
        <form class="catalogue-dialog-form" id="ordersActionForm">
          <header class="catalogue-dialog-header">
            <div><h2 id="ordersActionTitle">Update order</h2><p id="ordersActionHelp"></p></div>
            <button class="catalogue-button" type="button" data-orders-close="ordersActionDialog">Close</button>
          </header>
          <div class="catalogue-dialog-content">
            <label class="catalogue-field" id="ordersActionReferenceLabel">Reference<input id="ordersActionReference" maxlength="120"></label>
            <label class="catalogue-field" id="ordersActionNoteLabel">Reason / note<textarea id="ordersActionNote" maxlength="500"></textarea></label>
            <p class="catalogue-form-status" id="ordersActionStatus" role="status" aria-live="polite"></p>
          </div>
          <footer class="catalogue-sticky-save">
            <span></span><div class="catalogue-form-actions">
              <button class="catalogue-button" type="button" data-orders-close="ordersActionDialog">Cancel</button>
              <button class="catalogue-button catalogue-button--primary" type="submit" id="ordersActionSubmit">Save update</button>
            </div>
          </footer>
        </form>
      </dialog>
      <dialog class="catalogue-dialog orders-dialog" id="ordersReturnDialog" aria-labelledby="ordersReturnTitle">
        <form class="catalogue-dialog-form" id="ordersReturnForm">
          <header class="catalogue-dialog-header">
            <div><h2 id="ordersReturnTitle">Record return</h2><p>Only enter items physically returned by the customer.</p></div>
            <button class="catalogue-button" type="button" data-orders-close="ordersReturnDialog">Close</button>
          </header>
          <div class="catalogue-dialog-content">
            <label class="catalogue-field">Return reason<textarea id="ordersReturnReason" maxlength="500" required></textarea></label>
            <p class="orders-policy-note">Return approval only restores stock. Any customer refund must be handled separately and recorded in the review note.</p>
            <div class="orders-return-items" id="ordersReturnItems"></div>
            <p class="catalogue-form-status" id="ordersReturnStatus" role="status" aria-live="polite"></p>
          </div>
          <footer class="catalogue-sticky-save">
            <span></span><div class="catalogue-form-actions">
              <button class="catalogue-button" type="button" data-orders-close="ordersReturnDialog">Cancel</button>
              <button class="catalogue-button catalogue-button--primary" type="submit" id="ordersReturnSubmit">Submit return</button>
            </div>
          </footer>
        </form>
      </dialog>`;
    root.insertAdjacentHTML('beforeend', `
      <dialog class="catalogue-dialog orders-dialog" id="ordersReviewDialog" aria-labelledby="ordersReviewTitle">
        <form class="catalogue-dialog-form" id="ordersReviewForm">
          <header class="catalogue-dialog-header">
            <div><h2 id="ordersReviewTitle">Review return</h2><p id="ordersReviewHelp"></p></div>
            <button class="catalogue-button" type="button" data-orders-close="ordersReviewDialog">Close</button>
          </header>
          <div class="catalogue-dialog-content">
            <label class="catalogue-field">Decision note<textarea id="ordersReviewNote" maxlength="500" required></textarea></label>
            <p class="catalogue-form-status" id="ordersReviewStatus" role="status" aria-live="polite"></p>
          </div>
          <footer class="catalogue-sticky-save">
            <span></span><div class="catalogue-form-actions">
              <button class="catalogue-button" type="button" data-orders-close="ordersReviewDialog">Cancel</button>
              <button class="catalogue-button catalogue-button--primary" type="submit" id="ordersReviewSubmit">Confirm</button>
            </div>
          </footer>
        </form>
      </dialog>`);
    bindEvents();
  }

  function listQuery() {
    return new URLSearchParams({
      q: root.querySelector('#ordersSearch').value.trim(),
      status: root.querySelector('#ordersStatusFilter').value,
      page: String(state.page),
      limit: '50'
    }).toString();
  }

  async function loadOptions() {
    const result = await request('/api/admin/orders/options');
    if (!result || !Array.isArray(result.items)) {
      throw new Error('The order options service returned an invalid response.');
    }
    state.options = result.items.filter((item) =>
      typeof item.variant_id === 'string' &&
      Number.isSafeInteger(Number(item.available_quantity)) &&
      Number.isSafeInteger(Number(item.unit_price_minor))
    );
    return state.options;
  }

  async function loadOrders() {
    if (!state.authenticated || !state.canRead) {
      status('Your account does not have permission to read apparel orders.', 'error');
      return;
    }
    const sequence = ++state.requestSequence;
    status('Loading orders…');
    try {
      const result = await request(`/api/admin/orders?${listQuery()}`);
      if (sequence !== state.requestSequence) return;
      if (!result || !Array.isArray(result.items) || !result.meta ||
          ![result.meta.page, result.meta.total, result.meta.pages]
            .every((value) => Number.isSafeInteger(value) && value >= 0)) {
        throw new Error('The order service returned an invalid response.');
      }
      state.orders = result.items;
      state.total = result.meta.total;
      state.page = result.meta.page;
      renderOrders(result.meta);
      status(`${state.total.toLocaleString('en-KE')} order${state.total === 1 ? '' : 's'} found.`);
    } catch (error) {
      if (sequence !== state.requestSequence) return;
      state.orders = [];
      renderOrders({});
      status(error.message, 'error');
    }
  }

  function renderOrders(meta = {}) {
    const rows = root.querySelector('#ordersRows');
    rows.replaceChildren();
    if (!state.orders.length) {
      const row = node('tr');
      const cell = node('td', 'orders-empty', 'No apparel orders match this view.');
      cell.colSpan = 8;
      row.append(cell);
      rows.append(row);
    }
    state.orders.forEach((order) => {
      const row = node('tr');
      row.append(node('td', 'orders-number', order.order_number || '—'));
      row.append(node('td', '', order.order_source === 'website' ? 'Website' : 'Manual'));
      const customer = node('td');
      customer.append(node('strong', '', order.customer_name || '—'));
      customer.append(node('small', 'orders-secondary', order.customer_phone || ''));
      row.append(customer);
      row.append(node('td', '', String(order.item_count ?? '—')));
      const total = node('td');
      total.append(node('strong', '', formatMoney(order.total_minor ?? order.subtotal_minor)));
      if (Number(order.delivery_fee_minor || 0) || Number(order.handling_fee_minor || 0)) {
        total.append(node('small', 'orders-secondary',
          `Delivery ${formatMoney(
            Number(order.delivery_fee_minor || 0) +
            Number(order.handling_fee_minor || 0) -
            Number(order.delivery_discount_minor || 0)
          )}`));
      }
      row.append(total);
      row.append(statusBadge(order.status));
      row.append(node('td', '', formatDate(order.created_at)));
      const actionCell = node('td');
      const open = node('button', 'inventory-mini-button', 'Open');
      open.type = 'button';
      open.dataset.orderOpen = order.id;
      actionCell.append(open);
      row.append(actionCell);
      rows.append(row);
    });
    const page = Number(meta.page || state.page);
    const pages = Number(meta.pages || 0);
    root.querySelector('#ordersPageStatus').textContent =
      pages ? `Page ${page} of ${pages}` : 'Page 1';
    root.querySelector('#ordersPrevious').disabled = page <= 1;
    root.querySelector('#ordersNext').disabled = !pages || page >= pages;
  }

  function statusBadge(value) {
    const labels = {
      pending_payment: 'Pending payment',
      paid: 'Paid',
      packed: 'Packed',
      shipped: 'Shipped',
      delivered: 'Delivered',
      cancelled: 'Cancelled',
      returned: 'Returned'
    };
    const badge = node('span', 'orders-badge', labels[value] || value || 'Unknown');
    badge.dataset.status = value || '';
    return badge;
  }

  async function openCreateDialog() {
    if (!state.canWrite) return;
    const form = root.querySelector('#ordersCreateForm');
    form.reset();
    root.querySelector('#ordersCreateStatus').textContent = '';
    state.createRequestId = null;
    state.itemRowCount = 0;
    try {
      await loadOptions();
      if (!state.options.some((item) => Number(item.available_quantity) > 0)) {
        status('No published variants currently have available stock. Add catalogue stock before creating an order.', 'error');
        return;
      }
      root.querySelector('#ordersItemRows').replaceChildren();
      addItemRow();
      root.querySelector('#ordersCreateDialog').showModal();
    } catch (error) {
      status(error.message, 'error');
    }
  }

  function addItemRow() {
    const rows = root.querySelector('#ordersItemRows');
    const row = node('div', 'orders-item-row');
    row.dataset.rowId = String(state.itemRowCount++);
    const select = document.createElement('select');
    select.setAttribute('aria-label', 'Product variant');
    select.required = true;
    const selected = new Set(Array.from(rows.querySelectorAll('select')).map((element) => element.value).filter(Boolean));
    select.append(new Option('Choose available variant…', ''));
    state.options.filter((item) => Number(item.available_quantity) > 0).forEach((item) => {
      const option = new Option(
        `${item.product_name} · ${item.sku} · ${item.available_quantity} available · ${formatMoney(item.unit_price_minor)}`,
        item.variant_id
      );
      option.disabled = selected.has(item.variant_id);
      select.append(option);
    });
    const quantity = document.createElement('input');
    quantity.type = 'number';
    quantity.min = '1';
    quantity.max = '100';
    quantity.step = '1';
    quantity.value = '1';
    quantity.required = true;
    quantity.setAttribute('aria-label', 'Quantity');
    const remove = node('button', 'inventory-mini-button', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove order item');
    remove.addEventListener('click', () => {
      row.remove();
      updateSubtotal();
    });
    select.addEventListener('change', updateSubtotal);
    quantity.addEventListener('input', updateSubtotal);
    row.append(select, quantity, remove);
    rows.append(row);
    updateSubtotal();
  }

  function updateSubtotal() {
    let total = 0;
    root.querySelectorAll('.orders-item-row').forEach((row) => {
      const item = state.options.find((option) => option.variant_id === row.querySelector('select').value);
      const quantity = Number(row.querySelector('input').value);
      if (item && Number.isSafeInteger(quantity) && quantity > 0) {
        total += Number(item.unit_price_minor) * quantity;
      }
    });
    root.querySelector('#ordersCreateSubtotal').textContent =
      `Items subtotal: ${formatMoney(total)} · delivery not included`;
  }

  function selectedOrderItems() {
    const items = [];
    root.querySelectorAll('.orders-item-row').forEach((row) => {
      const variantId = row.querySelector('select').value;
      const quantity = Number(row.querySelector('input').value);
      if (variantId && Number.isSafeInteger(quantity) && quantity > 0) {
        items.push({ variantId, quantity });
      }
    });
    return items;
  }

  async function submitCreate(event) {
    event.preventDefault();
    const items = selectedOrderItems();
    if (!items.length || new Set(items.map((item) => item.variantId)).size !== items.length) {
      root.querySelector('#ordersCreateStatus').textContent =
        'Choose one or more distinct variants and enter a quantity for each.';
      return;
    }
    const body = {
      customerName: root.querySelector('#ordersCustomerName').value.trim(),
      customerPhone: root.querySelector('#ordersCustomerPhone').value.trim(),
      customerEmail: root.querySelector('#ordersCustomerEmail').value.trim(),
      deliveryAddress: root.querySelector('#ordersDeliveryAddress').value.trim(),
      deliveryNotes: root.querySelector('#ordersDeliveryNotes').value.trim(),
      items
    };
    const submit = root.querySelector('#ordersCreateSubmit');
    submit.disabled = true;
    root.querySelector('#ordersCreateStatus').textContent = 'Creating order and reserving stock…';
    try {
      if (!state.createRequestId) state.createRequestId = makeRequestId();
      const result = await request('/api/admin/orders', {
        method: 'POST',
        body: JSON.stringify(body),
        requestId: state.createRequestId
      });
      state.createRequestId = null;
      root.querySelector('#ordersCreateDialog').close();
      status(`Order ${result.order?.order_number || ''} created; stock is reserved.`, 'success');
      await loadOrders();
      if (result.order?.id) await openOrder(result.order.id);
    } catch (error) {
      root.querySelector('#ordersCreateStatus').textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  }

  async function openOrder(orderId) {
    const sequence = ++state.orderSequence;
    state.activeOrder = null;
    root.querySelector('#ordersDetailTitle').textContent = 'Loading order…';
    root.querySelector('#ordersDetailSummary').textContent = '';
    root.querySelector('#ordersDetailDialog').showModal();
    try {
      const result = await request(`/api/admin/orders/${encodeURIComponent(orderId)}`);
      if (sequence !== state.orderSequence) return;
      if (!result?.order || !Array.isArray(result.items) ||
          !Array.isArray(result.events) || !Array.isArray(result.returns)) {
        throw new Error('The order service returned an invalid detail response.');
      }
      state.activeOrder = result;
      renderOrderDetail();
    } catch (error) {
      root.querySelector('#ordersDetailTitle').textContent = 'Order unavailable';
      root.querySelector('#ordersDetailSummary').textContent = error.message;
    }
  }

  function renderOrderDetail() {
    const result = state.activeOrder;
    if (!result) return;
    const order = result.order;
    root.querySelector('#ordersDetailTitle').textContent = `${order.order_number} · ${order.customer_name}`;
    root.querySelector('#ordersDetailSummary').textContent =
      `${order.customer_phone} · ${order.delivery_address} · ${order.order_source === 'website' ? 'Website' : 'Manual'} · ${order.payment_source === 'mpesa' ? `M-Pesa${order.payment_phone ? ` · ${order.payment_phone}` : ''}${order.payment_reference ? ` · Receipt ${order.payment_reference}` : ''}` : 'Offline payment'} · ${order.status.replace(/_/g, ' ')}`;
    renderOrderActions(order);

    const itemRows = root.querySelector('#ordersDetailItems');
    itemRows.replaceChildren();
    result.items.forEach((item) => {
      const row = node('tr');
      const product = node('td');
      product.append(node('strong', '', item.productName));
      const attributes = Array.isArray(item.attributes)
        ? item.attributes.map((attribute) => `${attribute.name}: ${attribute.value}`).join(' · ')
        : '';
      if (attributes) product.append(node('small', 'orders-secondary', attributes));
      row.append(product);
      row.append(node('td', '', item.sku));
      row.append(node('td', '', String(item.quantity)));
      row.append(node('td', '', formatMoney(item.unitPriceMinor)));
      row.append(node('td', '', formatMoney(item.lineTotalMinor)));
      itemRows.append(row);
    });
    root.querySelector('#ordersDetailSubtotal').textContent =
      `Items ${formatMoney(order.subtotal_minor)} · Delivery ${formatMoney(order.delivery_fee_minor || 0)} · Handling ${formatMoney(order.handling_fee_minor || 0)} · Discount ${formatMoney(order.delivery_discount_minor || 0)} · Total ${formatMoney(order.total_minor ?? order.subtotal_minor)} · ${order.currency}`;
    renderReturns();
    renderTimeline();
  }

  function renderOrderActions(order) {
    const actions = root.querySelector('#ordersDetailActions');
    actions.replaceChildren();
    const actionSet = {
      pending_payment: [
        ...(order.payment_source === 'mpesa' ? [] : [['confirm_payment', 'Confirm offline payment']]),
        ['cancel', 'Cancel order']
      ],
      paid: [['pack', 'Mark packed'], ['cancel', 'Cancel order']],
      packed: [['ship', 'Mark shipped']],
      shipped: [['deliver', 'Mark delivered']],
      delivered: state.canManageReturns ? [['return', 'Record return']] : [],
      cancelled: [],
      returned: []
    };
    (actionSet[order.status] || []).forEach(([action, label]) => {
      if (action === 'return' ? !state.canManageReturns : !state.canWrite) return;
      const button = node('button', 'catalogue-button', label);
      button.type = 'button';
      button.dataset.orderAction = action;
      actions.append(button);
    });
    if (order.payment_reference) {
      actions.append(node('p', 'orders-reference', `Payment reference: ${order.payment_reference}`));
    }
    if (order.tracking_reference) {
      actions.append(node('p', 'orders-reference', `Delivery reference: ${order.tracking_reference}`));
    }
    if (order.refund_reference) {
      actions.append(node('p', 'orders-reference', `Manual refund reference: ${order.refund_reference}`));
    }
  }

  function renderReturns() {
    const result = state.activeOrder;
    const container = root.querySelector('#ordersReturns');
    container.replaceChildren();
    if (!result.returns.length) {
      container.append(node('p', 'orders-secondary', 'No returns recorded.'));
      return;
    }
    result.returns.forEach((returnRow) => {
      const card = node('article', 'orders-return-card');
      const heading = node('div', 'orders-return-heading');
      heading.append(node('strong', '', returnRow.returnNumber));
      heading.append(statusBadge(returnRow.status));
      card.append(heading);
      card.append(node('p', '', returnRow.reason));
      const items = node('ul');
      (returnRow.items || []).forEach((item) => {
        items.append(node('li', '', `${item.productName} · ${item.sku} × ${item.quantity}`));
      });
      card.append(items);
      if (returnRow.decisionNote) card.append(node('p', 'orders-secondary', `Decision: ${returnRow.decisionNote}`));
      if (returnRow.status === 'pending' && state.canManageReturns) {
        const actions = node('div', 'orders-return-actions');
        for (const [decision, label] of [['approve', 'Approve & restock'], ['reject', 'Reject']]) {
          const button = node('button', 'inventory-mini-button', label);
          button.type = 'button';
          button.dataset.returnDecision = decision;
          button.dataset.returnId = returnRow.id;
          actions.append(button);
        }
        card.append(actions);
      }
      container.append(card);
    });
  }

  function renderTimeline() {
    const timeline = root.querySelector('#ordersTimeline');
    timeline.replaceChildren();
    state.activeOrder.events.forEach((event) => {
      const item = node('li');
      const heading = node('strong', '', event.action.replace(/_/g, ' '));
      const detail = node('span', '', `${event.previousStatus || '—'} → ${event.nextStatus || '—'}`);
      const meta = node('small', 'orders-secondary',
        `${formatDate(event.createdAt, true)}${event.reference ? ` · ${event.reference}` : ''}${event.note ? ` · ${event.note}` : ''}`);
      item.append(heading, detail, meta);
      timeline.append(item);
    });
  }

  function openAction(action) {
    const order = state.activeOrder?.order;
    if (!order) return;
    state.pendingAction = action;
    const title = {
      confirm_payment: 'Confirm offline payment',
      pack: 'Mark order packed',
      ship: 'Mark order shipped',
      deliver: 'Mark order delivered',
      cancel: 'Cancel order'
    }[action];
    root.querySelector('#ordersActionTitle').textContent = title;
    root.querySelector('#ordersActionForm').reset();
    root.querySelector('#ordersActionStatus').textContent = '';
    const referenceLabel = root.querySelector('#ordersActionReferenceLabel');
    const noteLabel = root.querySelector('#ordersActionNoteLabel');
    const referenceRequired = ['confirm_payment', 'ship'].includes(action) ||
      (action === 'cancel' && order.status === 'paid');
    referenceLabel.hidden = !referenceRequired;
    root.querySelector('#ordersActionReference').required = referenceRequired;
    noteLabel.hidden = !['confirm_payment', 'cancel'].includes(action);
    root.querySelector('#ordersActionNote').required = ['confirm_payment', 'cancel'].includes(action);
    const help = {
      confirm_payment: 'Enter the receipt/reference for payment already received offline. This does not charge the customer.',
      pack: 'Confirm that the order has been packed.',
      ship: 'Enter a courier tracking number or local delivery reference. Stock will be deducted now.',
      deliver: 'Confirm that the order has reached the customer.',
      cancel: order.status === 'paid'
        ? 'Cancel only after manually refunding the customer. Enter the refund reference and reason.'
        : 'Cancelling releases reserved stock.'
    }[action];
    root.querySelector('#ordersActionHelp').textContent = help;
    root.querySelector('#ordersActionSubmit').textContent = title;
    root.querySelector('#ordersActionDialog').showModal();
  }

  async function submitAction(event) {
    event.preventDefault();
    const order = state.activeOrder?.order;
    if (!order || !state.pendingAction) return;
    const body = {
      action: state.pendingAction,
      reference: root.querySelector('#ordersActionReference').value.trim(),
      note: root.querySelector('#ordersActionNote').value.trim()
    };
    const submit = root.querySelector('#ordersActionSubmit');
    submit.disabled = true;
    root.querySelector('#ordersActionStatus').textContent = 'Saving order update…';
    try {
      const result = await request(`/api/admin/orders/${encodeURIComponent(order.id)}/status`, {
        method: 'PATCH',
        body: JSON.stringify(body),
        requestId: makeRequestId()
      });
      root.querySelector('#ordersActionDialog').close();
      state.pendingAction = null;
      state.activeOrder = result;
      renderOrderDetail();
      await loadOrders();
      status(`Order ${result.order.order_number} updated.`, 'success');
    } catch (error) {
      root.querySelector('#ordersActionStatus').textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  }

  function openReturnDialog() {
    if (!state.canManageReturns || !state.activeOrder) return;
    const form = root.querySelector('#ordersReturnForm');
    form.reset();
    state.returnRequestId = null;
    state.pendingReturn = null;
    root.querySelector('#ordersReturnStatus').textContent = '';
    const rows = root.querySelector('#ordersReturnItems');
    rows.replaceChildren();
    const returned = new Map();
    state.activeOrder.returns.filter((item) => ['pending', 'approved'].includes(item.status))
      .forEach((returnRow) => returnRow.items.forEach((item) => {
        returned.set(item.orderItemId, (returned.get(item.orderItemId) || 0) + Number(item.quantity));
      }));
    state.activeOrder.items.forEach((item) => {
      const remaining = Number(item.quantity) - (returned.get(item.id) || 0);
      if (remaining <= 0) return;
      const row = node('label', 'orders-return-item');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.returnItemId = item.id;
      const text = node('span', '', `${item.productName} · ${item.sku} · ${remaining} remaining`);
      const quantity = document.createElement('input');
      quantity.type = 'number';
      quantity.min = '1';
      quantity.max = String(remaining);
      quantity.value = '1';
      quantity.disabled = true;
      quantity.setAttribute('aria-label', `Return quantity for ${item.sku}`);
      checkbox.addEventListener('change', () => {
        quantity.disabled = !checkbox.checked;
      });
      row.append(checkbox, text, quantity);
      rows.append(row);
    });
    root.querySelector('#ordersReturnDialog').showModal();
  }

  async function submitReturn(event) {
    event.preventDefault();
    const items = [];
    root.querySelectorAll('.orders-return-item').forEach((row) => {
      const checkbox = row.querySelector('input[type="checkbox"]');
      if (!checkbox.checked) return;
      items.push({
        orderItemId: checkbox.dataset.returnItemId,
        quantity: Number(row.querySelector('input[type="number"]').value)
      });
    });
    if (!items.length || items.some((item) => !Number.isSafeInteger(item.quantity) || item.quantity < 1)) {
      root.querySelector('#ordersReturnStatus').textContent = 'Select returned items and valid quantities.';
      return;
    }
    const order = state.activeOrder?.order;
    if (!order) return;
    const submit = root.querySelector('#ordersReturnSubmit');
    submit.disabled = true;
    root.querySelector('#ordersReturnStatus').textContent = 'Recording return…';
    try {
      if (!state.returnRequestId) state.returnRequestId = makeRequestId();
      const result = await request(`/api/admin/orders/${encodeURIComponent(order.id)}/returns`, {
        method: 'POST',
        body: JSON.stringify({
          reason: root.querySelector('#ordersReturnReason').value.trim(),
          items
        }),
        requestId: state.returnRequestId
      });
      state.returnRequestId = null;
      root.querySelector('#ordersReturnDialog').close();
      root.querySelector('#ordersReviewDialog').close();
      state.activeOrder = result;
      renderOrderDetail();
      await loadOrders();
      status('Return recorded for review. Stock will be restored only after approval.', 'success');
    } catch (error) {
      root.querySelector('#ordersReturnStatus').textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  }

  function openReviewDialog(returnId, decision) {
    state.pendingReturn = { returnId, decision };
    root.querySelector('#ordersReviewForm').reset();
    root.querySelector('#ordersReviewTitle').textContent =
      decision === 'approve' ? 'Approve & restock return' : 'Reject return';
    root.querySelector('#ordersReviewHelp').textContent =
      decision === 'approve'
        ? 'Confirm the item was physically received and inspected. Approval will add it back to stock.'
        : 'Enter the reason this return is not accepted.';
    root.querySelector('#ordersReviewSubmit').textContent =
      decision === 'approve' ? 'Approve & restock' : 'Reject return';
    root.querySelector('#ordersReviewStatus').textContent = '';
    root.querySelector('#ordersReviewDialog').showModal();
  }

  async function submitReview(event) {
    event.preventDefault();
    if (!state.pendingReturn) return;
    const { returnId, decision } = state.pendingReturn;
    const decisionNote = root.querySelector('#ordersReviewNote').value.trim();
    const submit = root.querySelector('#ordersReviewSubmit');
    submit.disabled = true;
    root.querySelector('#ordersReviewStatus').textContent = 'Saving return decision…';
    try {
      const result = await request(`/api/admin/returns/${encodeURIComponent(returnId)}/review`, {
        method: 'PATCH',
        body: JSON.stringify({ decision, decisionNote }),
        requestId: makeRequestId()
      });
      root.querySelector('#ordersReviewDialog').close();
      state.pendingReturn = null;
      state.activeOrder = result;
      renderOrderDetail();
      await loadOrders();
      status(decision === 'approve'
        ? 'Return approved and stock restored.'
        : 'Return rejected.', 'success');
    } catch (error) {
      root.querySelector('#ordersReviewStatus').textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  }

  async function openOrders() {
    root.hidden = false;
    root.querySelector('#ordersNew').hidden = !state.canWrite;
    if (!state.authenticated || !state.canRead) {
      status('Sign in with an account that has apparel order access.', 'error');
      return;
    }
    await loadOrders();
  }

  function bindEvents() {
    let searchTimer;
    root.querySelector('#ordersSearch').addEventListener('input', () => {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        state.page = 1;
        loadOrders();
      }, 250);
    });
    root.querySelector('#ordersStatusFilter').addEventListener('change', () => {
      state.page = 1;
      loadOrders();
    });
    root.querySelector('#ordersRefresh').addEventListener('click', loadOrders);
    root.querySelector('#ordersNew').addEventListener('click', openCreateDialog);
    root.querySelector('#ordersAddItem').addEventListener('click', addItemRow);
    root.querySelector('#ordersCreateForm').addEventListener('submit', submitCreate);
    root.querySelector('#ordersActionForm').addEventListener('submit', submitAction);
    root.querySelector('#ordersReturnForm').addEventListener('submit', submitReturn);
    root.querySelector('#ordersReviewForm').addEventListener('submit', submitReview);
    root.querySelector('#ordersPrevious').addEventListener('click', () => {
      if (state.page > 1) {
        state.page -= 1;
        loadOrders();
      }
    });
    root.querySelector('#ordersNext').addEventListener('click', () => {
      if (state.page < Math.ceil(state.total / 50)) {
        state.page += 1;
        loadOrders();
      }
    });
    root.querySelector('#ordersRows').addEventListener('click', (event) => {
      const button = event.target.closest('[data-order-open]');
      if (button) openOrder(button.dataset.orderOpen);
    });
    root.querySelector('#ordersDetailActions').addEventListener('click', (event) => {
      const button = event.target.closest('[data-order-action]');
      if (!button) return;
      if (button.dataset.orderAction === 'return') openReturnDialog();
      else openAction(button.dataset.orderAction);
    });
    root.querySelector('#ordersReturns').addEventListener('click', (event) => {
      const button = event.target.closest('[data-return-decision]');
      if (button) openReviewDialog(button.dataset.returnId, button.dataset.returnDecision);
    });
    root.querySelectorAll('[data-orders-close]').forEach((button) => {
      button.addEventListener('click', () =>
        root.querySelector(`#${button.dataset.ordersClose}`).close());
    });
  }

  renderShell();
  window.addEventListener('rafa-admin-authenticated', (event) => {
    state.requestSequence += 1;
    const user = event.detail?.user;
    const permissions = new Set(user?.permissions || []);
    state.authenticated = Boolean(user);
    state.canRead = permissions.has('apparel.orders.read') ||
      permissions.has('apparel.orders.write');
    state.canWrite = permissions.has('apparel.orders.write');
    state.canManageReturns = permissions.has('apparel.returns.manage');
    root.querySelector('#ordersNew').hidden = !state.canWrite;
  });
  window.addEventListener('rafa-admin-signed-out', () => {
    state.requestSequence += 1;
    state.orderSequence += 1;
    state.authenticated = false;
    state.canRead = false;
    state.canWrite = false;
    state.canManageReturns = false;
    state.orders = [];
    state.options = [];
    state.activeOrder = null;
    state.createRequestId = null;
    state.returnRequestId = null;
    root.querySelector('#ordersRows').replaceChildren();
    root.querySelector('#ordersCreateDialog').close();
    root.querySelector('#ordersDetailDialog').close();
    root.querySelector('#ordersActionDialog').close();
    root.querySelector('#ordersReturnDialog').close();
    status('Sign in to view apparel orders.');
    root.hidden = true;
  });
  window.addEventListener('rafa-apparel-orders-opened', openOrders);
})();
