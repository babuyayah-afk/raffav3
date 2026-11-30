(function () {
  const cartKey = 'rafa-apparel-bag-preview';
  const checkoutStorageKey = 'rafa-apparel-checkout-session';
  const configuredBase = document.querySelector('meta[name="rafa-api-base"]')?.content.trim();
  const apiBase = (configuredBase || (
    ['localhost', '127.0.0.1'].includes(window.location.hostname)
      ? `${window.location.protocol}//${window.location.hostname}:3001`
      : ''
  )).replace(/\/$/, '');
  const $ = (selector) => document.querySelector(selector);
  const cartItems = $('#cartItems');
  const cartEmpty = $('#cartEmpty');
  const cartSummary = $('#cartSummary');
  const checkoutForm = $('#checkoutForm');
  const cartStatus = $('#cartStatus');
  const clearCartButton = $('#clearCart');
  const editCartButton = $('#editCart');
  const mobileCheckoutBar = $('#mobileCheckoutBar');
  const mobileStepAction = $('#mobileStepAction');
  const mobileSummaryToggle = $('#mobileSummaryToggle');
  const mobileSummaryDetails = $('#mobileSummaryDetails');
  const deliveryStage = $('#deliveryStage');
  const paymentStage = $('#paymentStage');
  const reviewStage = $('#reviewStage');
  const deliveryZone = $('#deliveryZone');
  const expressInput = $('input[name="deliveryChoice"][value="express"]');
  const deliveryInputs = Array.from(document.querySelectorAll(
    '#countryRegion, #firstName, #lastName, #checkoutEmail, #checkoutPhone, #deliveryAddress, #deliveryAreaOther, #checkoutCity, #checkoutPostcode'
  ));
  const progressSteps = Array.from(document.querySelectorAll('[data-progress-step]'));
  const stages = { delivery: deliveryStage, payment: paymentStage, review: reviewStage };
  const state = {
    zones: [],
    settings: null,
    mpesaEnabled: false,
    quote: null,
    quoteKey: '',
    quoteSequence: 0,
    currentStage: 'delivery',
    selectedPaymentMethod: '',
    activeCheckout: null,
    pollTimer: null,
    pollCount: 0,
    customQuoteRequestId: null
  };

  function formatPrice(amount) {
    if (!Number.isSafeInteger(Number(amount))) return '—';
    return window.RAFACurrency.format(Number(amount) / 100);
  }

  function setStatus(message) {
    cartStatus.textContent = message;
  }

  function readCart() {
    const saved = window.localStorage.getItem(cartKey);
    if (saved === null) return [];
    const parsed = JSON.parse(saved);
    if (!Array.isArray(parsed)) throw new TypeError('Saved apparel bag must be a list.');
    return parsed.map((item) => {
      const legacyPriceMinor = Number.isFinite(Number(item?.price)) && Number(item.price) >= 0
        ? Math.round(Number(item.price) * 100)
        : null;
      const priceMinor = Number.isSafeInteger(Number(item?.priceMinor))
        ? Number(item.priceMinor)
        : legacyPriceMinor;
      if (!item || typeof item !== 'object' ||
          typeof item.id !== 'string' ||
          typeof item.name !== 'string' ||
          typeof item.size !== 'string' ||
          typeof item.color !== 'string' ||
          !Number.isSafeInteger(priceMinor) ||
          priceMinor < 0 ||
          !Number.isSafeInteger(item.quantity) ||
          item.quantity < 1 ||
          (item.image !== undefined && typeof item.image !== 'string')) {
        throw new TypeError('A saved apparel bag item is incomplete or invalid.');
      }
      return { ...item, variantId: item.variantId || '', priceMinor };
    });
  }

  function saveCart(items) {
    try {
      window.localStorage.setItem(cartKey, JSON.stringify(items));
      window.dispatchEvent(new CustomEvent('rafa:apparel-cart-change'));
      return true;
    } catch (error) {
      console.error('Unable to save the apparel bag:', error);
      setStatus('Your browser could not save that change. Your bag was not updated.');
      return false;
    }
  }

  function itemKey(item) {
    return JSON.stringify([item.variantId || item.id, item.size, item.color]);
  }

  function apiError(payload, status) {
    return payload?.message || payload?.error?.message || payload?.error ||
      `The checkout request failed (${status}).`;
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
      credentials: 'same-origin',
      cache: 'no-store'
    });
    const payload = response.status === 204 ? null : await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(apiError(payload, response.status));
      error.code = payload?.error;
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  function makeRequestId() {
    if (!globalThis.crypto?.randomUUID) {
      throw new Error('This browser cannot create a secure request ID. Update the browser and retry.');
    }
    return globalThis.crypto.randomUUID();
  }

  function readCheckoutSession() {
    try {
      const value = window.sessionStorage.getItem(checkoutStorageKey);
      if (!value) return null;
      const parsed = JSON.parse(value);
      if (!parsed || typeof parsed.orderNumber !== 'string' ||
          !/^[0-9a-f]{64}$/i.test(parsed.accessToken)) {
        throw new TypeError('Saved checkout session is invalid.');
      }
      return parsed;
    } catch (error) {
      console.error('Unable to read the customer checkout session:', error);
      window.sessionStorage.removeItem(checkoutStorageKey);
      return null;
    }
  }

  function writeCheckoutSession(session) {
    try {
      window.sessionStorage.setItem(checkoutStorageKey, JSON.stringify(session));
      return true;
    } catch (error) {
      console.error('Unable to save the customer checkout session:', error);
      return false;
    }
  }

  function clearCheckoutSession() {
    if (state.pollTimer) window.clearTimeout(state.pollTimer);
    state.pollTimer = null;
    state.activeCheckout = null;
    window.sessionStorage.removeItem(checkoutStorageKey);
  }

  function getCurrentMethod() {
    return document.querySelector('input[name="deliveryChoice"]:checked')?.value || 'standard';
  }

  function currentQuoteKey(items) {
    const selectedZoneId = deliveryZone.value;
    return JSON.stringify([
      selectedZoneId,
      getCurrentMethod(),
      items.map((item) => [item.variantId, item.quantity])
    ]);
  }

  function quoteRequestItems(items) {
    if (!items.length || items.some((item) => !/^[0-9a-f-]{36}$/i.test(item.variantId || ''))) {
      throw new Error('This saved bag contains preview-only items. Remove them, then add current products from the catalogue.');
    }
    return items.map(({ variantId, quantity }) => ({ variantId, quantity }));
  }

  function createActionButton(action, label, text, key) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `apparel-cart-action apparel-cart-action--${action}`;
    button.dataset.cartAction = action;
    button.dataset.cartKey = key;
    button.setAttribute('aria-label', label);
    button.textContent = text;
    return button;
  }

  function safeImageUrl(source) {
    if (!source) return '';
    try {
      const url = new URL(source, window.location.href);
      const sameOriginRelative = !/^[a-z][a-z\d+.-]*:/i.test(source) &&
        url.origin === window.location.origin;
      return url.protocol === 'https:' || url.protocol === 'http:' || sameOriginRelative
        ? url.href
        : '';
    } catch {
      return '';
    }
  }

  function createCartItem(item, priceMinor) {
    const key = itemKey(item);
    const row = document.createElement('li');
    row.className = 'apparel-cart-item';
    const media = document.createElement('div');
    media.className = 'apparel-cart-item-media';
    const imageUrl = safeImageUrl(item.image);
    if (imageUrl) {
      const image = document.createElement('img');
      image.alt = item.name;
      image.loading = 'lazy';
      image.decoding = 'async';
      window.RAFAMedia?.prepareImage(image);
      image.src = imageUrl;
      image.addEventListener('error', () => {
        media.classList.add('is-unavailable');
        image.remove();
      });
      media.append(image);
    } else {
      media.classList.add('is-unavailable');
      media.setAttribute('aria-hidden', 'true');
    }

    const details = document.createElement('div');
    details.className = 'apparel-cart-item-details';
    const name = document.createElement('h3');
    name.textContent = item.name;
    const options = document.createElement('p');
    options.textContent = `${item.color} · ${item.size}`;
    const price = document.createElement('p');
    price.className = 'apparel-cart-unit-price';
    price.textContent = `${formatPrice(priceMinor)} each`;
    details.append(name, options, price);

    const controls = document.createElement('div');
    controls.className = 'apparel-cart-item-controls';
    const quantity = document.createElement('div');
    quantity.className = 'apparel-cart-quantity';
    quantity.setAttribute('aria-label', `Quantity: ${item.quantity}`);
    const decrease = createActionButton('decrease', `Remove one ${item.name}`, '−', key);
    decrease.disabled = item.quantity <= 1;
    const value = document.createElement('span');
    value.textContent = String(item.quantity);
    const increase = createActionButton('increase', `Add one ${item.name}`, '+', key);
    increase.disabled = item.quantity === Number.MAX_SAFE_INTEGER;
    quantity.append(decrease, value, increase);
    const remove = createActionButton('remove', `Remove ${item.name} from bag`, 'Remove', key);
    controls.append(quantity, remove);

    const total = document.createElement('strong');
    total.className = 'apparel-cart-line-total';
    total.textContent = formatPrice(priceMinor * item.quantity);
    row.append(media, details, controls, total);
    return row;
  }

  function authoritativeItems(items) {
    if (!state.quote || !Array.isArray(state.quote.items)) {
      return items.map((item) => ({ item, priceMinor: item.priceMinor }));
    }
    const byId = new Map(state.quote.items.map((item) => [item.variantId, item]));
    return items.map((item) => ({
      item,
      priceMinor: byId.get(item.variantId)?.unitPriceMinor ?? item.priceMinor
    }));
  }

  function render() {
    try {
      const items = readCart();
      const itemCount = items.reduce((total, item) => total + item.quantity, 0);
      const authoritative = authoritativeItems(items);
      const previewSubtotal = authoritative.reduce((total, row) =>
        total + row.priceMinor * row.item.quantity, 0);
      cartItems.replaceChildren(...authoritative.map(({ item, priceMinor }) =>
        createCartItem(item, priceMinor)));
      $('#cartSubtotal').textContent = formatPrice(state.quote?.subtotalMinor ?? previewSubtotal);
      $('#cartDelivery').textContent = state.quote
        ? formatPrice(state.quote.deliveryFeeMinor)
        : 'Select an area';
      $('#cartHandling').textContent = state.quote
        ? formatPrice(state.quote.handlingFeeMinor)
        : '—';
      $('#cartDiscount').textContent = state.quote
        ? formatPrice(state.quote.deliveryDiscountMinor)
        : '—';
      $('#cartTotal').textContent = state.quote ? formatPrice(state.quote.totalMinor) : '—';
      $('#mobileItemCount').textContent = `${itemCount} ${itemCount === 1 ? 'item' : 'items'}`;
      $('#mobileSubtotal').textContent = formatPrice(state.quote?.subtotalMinor ?? previewSubtotal);
      $('#mobileDelivery').textContent = state.quote
        ? formatPrice(state.quote.deliveryFeeMinor)
        : 'Select an area';
      $('#mobileSubmitTotal').textContent = state.quote ? formatPrice(state.quote.totalMinor) : '—';
      cartItems.hidden = items.length === 0;
      cartEmpty.hidden = items.length > 0;
      checkoutForm.hidden = items.length === 0;
      cartSummary.hidden = items.length === 0;
      clearCartButton.hidden = items.length === 0;
      clearCartButton.disabled = Boolean(state.activeCheckout);
      editCartButton.disabled = Boolean(state.activeCheckout);
      $('#summaryTerms').textContent = state.quote
        ? `Delivery from ${state.settings?.dispatch_origin || 'Nairobi CBD'} · ${state.quote.deliveryEstimate}.`
        : 'Delivery and handling totals appear after the server validates your area and bag.';
    } catch (error) {
      console.error('Unable to render the apparel bag:', error);
      cartItems.replaceChildren();
      cartItems.hidden = true;
      cartEmpty.hidden = true;
      checkoutForm.hidden = false;
      cartSummary.hidden = true;
      clearCartButton.hidden = false;
      clearCartButton.textContent = 'Clear saved bag';
      setStatus('The saved bag could not be read. Clear it to start a new apparel bag.');
    }
    updateProgress();
  }

  function updateProgress() {
    const keys = ['delivery', 'payment', 'review'];
    const activeIndex = keys.indexOf(state.currentStage);
    progressSteps.forEach((step) => {
      const index = keys.indexOf(step.dataset.progressStep);
      const complete = step.dataset.progressStep === 'cart' || index < activeIndex;
      const current = index === activeIndex;
      step.classList.toggle('is-complete', complete);
      step.classList.toggle('is-current', current);
      if (current) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    });
    Object.entries(stages).forEach(([key, stage]) => { stage.hidden = key !== state.currentStage; });
    mobileCheckoutBar.hidden = state.currentStage === 'review';
    mobileStepAction.textContent = state.currentStage === 'delivery'
      ? 'Continue with M-Pesa'
      : state.currentStage === 'payment'
        ? (state.activeCheckout ? 'Check payment status' : 'Place order & request M-Pesa')
        : 'Order confirmed';
  }

  function setStage(stage, message = '') {
    state.currentStage = stage;
    updateProgress();
    if (message) setStatus(message);
    const target = stage === 'delivery'
      ? $('#shippingTitle')
      : stage === 'payment'
        ? $('#paymentStageTitle')
        : $('#reviewTitle');
    target?.setAttribute('tabindex', '-1');
    target?.focus({ preventScroll: true });
  }

  function validateDelivery({ allowOutsideCountry = false } = {}) {
    const country = $('#countryRegion');
    const inputs = deliveryInputs.filter((input) =>
      input !== $('#deliveryAreaOther') || !$('#customAreaField').hidden);
    const firstInvalid = inputs.find((input) => !input.checkValidity());
    if (firstInvalid) {
      firstInvalid.reportValidity();
      return false;
    }
    if (!allowOutsideCountry && country.value !== 'Kenya') return false;
    return true;
  }

  async function loadDeliveryConfig() {
    try {
      const result = await request('/api/public/delivery/config');
      if (!result || !Array.isArray(result.zones) || !result.settings) {
        throw new Error('Delivery configuration returned an invalid response.');
      }
      state.zones = result.zones;
      state.settings = result.settings;
      state.mpesaEnabled = Boolean(result.payments?.mpesa);
      deliveryZone.replaceChildren(new Option('Choose your area', ''));
      state.zones.forEach((zone) => {
        const option = new Option(
          `${zone.area_name} · ${formatPrice(zone.standard_fee_minor)} standard`,
          zone.id
        );
        deliveryZone.append(option);
      });
      deliveryZone.append(new Option('Outside listed areas · request a quote', 'custom'));
      $('#mpesaAvailability').textContent = state.mpesaEnabled
        ? 'M-Pesa Daraja is ready. Other payment methods are coming soon.'
        : 'M-Pesa checkout is not yet configured. You can request a custom delivery quote; no order will be created.';
      document.querySelector('[data-payment-method="M-Pesa"]').disabled = !state.mpesaEnabled;
      $('#deliveryConfigNotice').textContent = `Dispatch origin: ${state.settings.dispatch_origin}. Delivery fees are calculated by RAFA’s server.`;
      await refreshQuote();
    } catch (error) {
      console.error('Unable to load public delivery configuration:', error);
      deliveryZone.replaceChildren(
        new Option('Delivery areas are temporarily unavailable', ''),
        new Option('Outside listed areas · request a quote', 'custom')
      );
      $('#mpesaAvailability').textContent = 'Checkout rates are temporarily unavailable. Please try again later.';
      document.querySelector('[data-payment-method="M-Pesa"]').disabled = true;
      $('#deliveryQuoteStatus').textContent = error.message;
    }
  }

  async function refreshQuote() {
    const sequence = ++state.quoteSequence;
    const items = readCart();
    state.quote = null;
    state.quoteKey = '';
    $('#requestCustomDelivery').hidden = deliveryZone.value !== 'custom' ||
      !state.settings?.custom_quote_requests_enabled;
    if (deliveryZone.value === 'custom') {
      $('#deliveryQuoteStatus').textContent = 'Your destination is outside the configured zones. Request a custom quote to continue.';
      expressInput.disabled = true;
      render();
      return;
    }
    const zone = state.zones.find((entry) => entry.id === deliveryZone.value);
    if (!zone || !items.length) {
      $('#deliveryQuoteStatus').textContent = items.length
        ? 'Choose a delivery area to get a server-calculated total.'
        : '';
      updateZoneOptions(null);
      render();
      return;
    }
    updateZoneOptions(zone);
    const key = currentQuoteKey(items);
    try {
      const lines = quoteRequestItems(items);
      const result = await request('/api/public/delivery/quote', {
        method: 'POST',
        body: JSON.stringify({ items: lines, zoneId: zone.id, method: getCurrentMethod() })
      });
      if (sequence !== state.quoteSequence || key !== currentQuoteKey(readCart())) return;
      if (!result?.quote || !Number.isSafeInteger(Number(result.quote.totalMinor))) {
        throw new Error('The delivery quote service returned an invalid total.');
      }
      state.quote = result.quote;
      state.quoteKey = key;
      $('#deliveryQuoteStatus').textContent = 'Delivery and handling charges have been confirmed by the server.';
      updateZoneOptions(zone);
      render();
    } catch (error) {
      if (sequence !== state.quoteSequence) return;
      state.quote = null;
      updateZoneOptions(zone);
      $('#deliveryQuoteStatus').textContent = error.message;
      render();
    }
  }

  function updateZoneOptions(zone) {
    const selectedMethod = getCurrentMethod();
    const expressAvailable = Boolean(zone?.express_fee_minor !== null &&
      zone?.express_fee_minor !== undefined);
    expressInput.disabled = !expressAvailable || deliveryZone.value === 'custom';
    const standardFee = $('#standardDeliveryFee');
    const expressFee = $('#expressDeliveryFee');
    const standardEstimate = $('#standardDeliveryEstimate');
    const expressEstimate = $('#expressDeliveryEstimate');
    standardFee.textContent = zone ? formatPrice(zone.standard_fee_minor) : '—';
    expressFee.textContent = expressAvailable ? formatPrice(zone.express_fee_minor) : 'Not available';
    standardEstimate.textContent = zone?.standard_window || 'Schedule to be confirmed';
    expressEstimate.textContent = expressAvailable
      ? (zone.express_window || 'Schedule to be confirmed')
      : 'Not configured for this area';
    if (selectedMethod === 'express' && !expressAvailable) {
      document.querySelector('input[name="deliveryChoice"][value="standard"]').checked = true;
    }
    document.querySelectorAll('.delivery-option').forEach((option) => {
      const input = option.querySelector('input');
      option.classList.toggle('is-selected', input.checked);
    });
    const fee = state.quote?.deliveryFeeMinor;
    $('#mpesaDelivery').textContent = state.quote
      ? `${formatPrice(fee)} ${state.quote.deliveryZoneName} · ${state.quote.deliveryEstimate}`
      : 'Select an area';
    $('#mpesaAmount').textContent = state.quote ? formatPrice(state.quote.totalMinor) : '—';
  }

  function validatePhone(value) {
    const digits = value.replace(/\D/g, '');
    return /^(?:254[17]\d{8}|0[17]\d{8}|[17]\d{8})$/.test(digits);
  }

  function buildCheckoutPayload(items, accessToken) {
    return {
      firstName: $('#firstName').value.trim(),
      lastName: $('#lastName').value.trim(),
      customerEmail: $('#checkoutEmail').value.trim(),
      customerPhone: $('#checkoutPhone').value.trim(),
      paymentPhone: $('#mpesaPhone').value.trim() || $('#checkoutPhone').value.trim(),
      deliveryAddress: $('#deliveryAddress').value.trim(),
      deliveryArea: $('#deliveryZone').selectedOptions[0]?.textContent.split(' · ')[0] || '',
      deliveryCity: $('#checkoutCity').value.trim(),
      deliveryPostcode: $('#checkoutPostcode').value.trim(),
      deliveryNotes: '',
      deliveryZoneId: deliveryZone.value,
      deliveryMethod: getCurrentMethod(),
      accessToken,
      items: quoteRequestItems(items)
    };
  }

  function beginStatusPolling() {
    if (!state.activeCheckout) return;
    if (state.pollTimer) window.clearTimeout(state.pollTimer);
    if (state.pollCount >= 50) {
      $('#mpesaPromptMessage').textContent =
        'Automatic checks are paused. Use “Check payment status” to refresh your order.';
      return;
    }
    state.pollCount += 1;
    state.pollTimer = window.setTimeout(checkOrderStatus, 3500);
  }

  async function checkOrderStatus() {
    if (!state.activeCheckout) return;
    try {
      const result = await request('/api/public/checkout/status', {
        method: 'POST',
        body: JSON.stringify({
          orderNumber: state.activeCheckout.orderNumber,
          accessToken: state.activeCheckout.accessToken
        })
      });
      const order = result?.order;
      if (!order || typeof order.status !== 'string') {
        throw new Error('Order status returned an invalid response.');
      }
      if (order.status === 'paid') {
        showReceipt(order);
        return;
      }
      if (order.status === 'cancelled') {
        $('#mpesaPromptMessage').textContent =
          'This order was cancelled and its stock reservation was released. Contact RAFA if you need help with payment or refund status.';
        $('#retryMpesaPrompt').hidden = true;
        return;
      }
      if (['paid', 'packed', 'shipped', 'delivered', 'returned'].includes(order.status)) {
        showReceipt(order);
        return;
      }
      if (!order.paymentAttemptStatus) {
        $('#mpesaPromptMessage').textContent =
          'No M-Pesa prompt is recorded for this order yet. You can request one now.';
        $('#retryMpesaPrompt').textContent = 'Send M-Pesa prompt';
        $('#retryMpesaPrompt').hidden = false;
        return;
      }
      if (order.paymentAttemptStatus === 'failed') {
        $('#mpesaPromptMessage').textContent =
          'The last M-Pesa attempt did not complete. You can safely request another prompt.';
        $('#retryMpesaPrompt').textContent = 'Send another M-Pesa prompt';
        $('#retryMpesaPrompt').hidden = false;
        return;
      }
      $('#retryMpesaPrompt').hidden = true;
      $('#mpesaPromptMessage').textContent = order.paymentAttemptStatus === 'initiating'
        ? 'We are confirming whether M-Pesa accepted the prompt request. Check your phone; do not request another prompt yet.'
        : `Order ${order.orderNumber} is awaiting verified M-Pesa payment. Approve the prompt on your phone.`;
      beginStatusPolling();
    } catch (error) {
      console.error('Unable to refresh checkout status:', error);
      $('#mpesaPromptMessage').textContent = `${error.message} We will retry the status check.`;
      beginStatusPolling();
    }
  }

  function showReceipt(order) {
    if (state.pollTimer) window.clearTimeout(state.pollTimer);
    state.pollTimer = null;
    const confirmation = $('#receiptConfirmation');
    const heading = document.createElement('strong');
    heading.textContent = `Payment verified · ${order.orderNumber}`;
    const text = document.createElement('p');
    const statusMessage = {
      paid: 'RAFA will prepare your order.',
      packed: 'Your order is packed.',
      shipped: 'Your order has shipped.',
      delivered: 'Your order has been delivered.',
      returned: 'Your order was returned.'
    }[order.status] || 'RAFA will prepare your order.';
    text.textContent = `Daraja confirmed your M-Pesa payment. ${statusMessage}`;
    confirmation.replaceChildren(heading, text);
    const address = [
      $('#deliveryAddress').value.trim(),
      $('#deliveryCity').value.trim(),
      $('#checkoutPostcode').value.trim(),
      $('#countryRegion').value
    ].filter(Boolean).join(', ');
    const details = $('#receiptDetails');
    details.replaceChildren();
    [
      ['Order', order.orderNumber],
      ['Customer', order.customerName || `${$('#firstName').value.trim()} ${$('#lastName').value.trim()}`],
      ['Phone', order.customerPhone || $('#checkoutPhone').value.trim()],
      ['Delivery address', order.deliveryAddress || address],
      ['Delivery area', order.deliveryZoneName || state.quote?.deliveryZoneName || ''],
      ['Items subtotal', formatPrice(order.subtotalMinor)],
      ['Delivery fee', formatPrice(order.deliveryFeeMinor)],
      ['Handling', formatPrice(order.handlingFeeMinor)],
      ['Delivery discount', formatPrice(order.deliveryDiscountMinor)],
      ['Total paid', formatPrice(order.totalMinor)],
      ['M-Pesa receipt', order.paymentReference || 'Verified']
    ].forEach(([label, value]) => {
      const row = document.createElement('div');
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = label;
      description.textContent = value;
      row.append(term, description);
      details.append(row);
    });
    const itemList = $('#receiptItems');
    const receiptItems = Array.isArray(order.items) ? order.items : readCart();
    itemList.replaceChildren(...receiptItems.map((item) => {
      const row = document.createElement('li');
      const textNode = document.createElement('span');
      const price = document.createElement('strong');
      const attributes = Array.isArray(item.attributes)
        ? item.attributes.map((attribute) => attribute.value).join(' · ')
        : [item.color, item.size].filter(Boolean).join(' · ');
      textNode.textContent = `${item.productName || item.name}${attributes ? ` · ${attributes}` : ''} · Qty ${item.quantity}`;
      price.textContent = formatPrice(item.lineTotalMinor ?? item.priceMinor * item.quantity);
      row.append(textNode, price);
      return row;
    }));
    saveCart([]);
    clearCheckoutSession();
    render();
    setStage('review', 'Payment verified and order confirmed.');
  }

  async function submitCheckout() {
    if (!state.quote || state.quoteKey !== currentQuoteKey(readCart())) {
      await refreshQuote();
      if (!state.quote) {
        setStatus('Refresh the delivery quote before placing the order.');
        return;
      }
    }
    const items = readCart();
    const accessToken = state.activeCheckout?.accessToken ||
      Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
        byte.toString(16).padStart(2, '0')).join('');
    const id = state.activeCheckout?.requestId || makeRequestId();
    if (!state.activeCheckout) {
      state.activeCheckout = { orderNumber: '', accessToken, requestId: id };
      if (!writeCheckoutSession(state.activeCheckout)) {
        state.activeCheckout = null;
        setStatus('Your browser could not protect the payment session. No order was created.');
        return;
      }
    }
    const submit = $('#sendMpesaPrompt');
    submit.disabled = true;
    $('#mpesaPromptMessage').textContent = 'Creating your order and contacting M-Pesa…';
    try {
      const result = await request('/api/public/checkout', {
        method: 'POST',
        requestId: id,
        body: JSON.stringify(buildCheckoutPayload(items, accessToken))
      });
      if (!result?.orderNumber) throw new Error('The checkout service did not return an order number.');
      state.activeCheckout = {
        ...state.activeCheckout,
        orderNumber: result.orderNumber,
        accessToken,
        requestId: id
      };
      writeCheckoutSession(state.activeCheckout);
      $('#checkoutOrderNumber').textContent = `Order ${result.orderNumber}`;
      $('#mpesaPromptMessage').textContent = result.message ||
        'Approve the M-Pesa prompt on your phone. Payment will be verified automatically.';
      $('#mpesaPromptSent').hidden = false;
      $('#retryMpesaPrompt').hidden = true;
      $('#sendMpesaPrompt').hidden = true;
      setStatus(`M-Pesa prompt sent for order ${result.orderNumber}.`);
      beginStatusPolling();
    } catch (error) {
      if (error.payload?.orderNumber) {
        state.activeCheckout.orderNumber = error.payload.orderNumber;
        writeCheckoutSession(state.activeCheckout);
        $('#checkoutOrderNumber').textContent = `Order ${error.payload.orderNumber}`;
        $('#mpesaPromptSent').hidden = false;
        $('#sendMpesaPrompt').hidden = true;
        beginStatusPolling();
      }
      $('#mpesaPromptMessage').textContent = error.message;
      setStatus(error.message);
    } finally {
      submit.disabled = false;
    }
  }

  async function retryPayment() {
    if (!state.activeCheckout?.orderNumber) return;
    const id = makeRequestId();
    const button = $('#retryMpesaPrompt');
    button.disabled = true;
    try {
      const result = await request('/api/public/checkout/payment', {
        method: 'POST',
        requestId: id,
        body: JSON.stringify({
          orderNumber: state.activeCheckout.orderNumber,
          accessToken: state.activeCheckout.accessToken,
          paymentPhone: $('#mpesaPhone').value.trim()
        })
      });
      $('#mpesaPromptMessage').textContent = result.message ||
        'A new M-Pesa prompt was sent. Approve it on your phone.';
      button.hidden = true;
      beginStatusPolling();
    } catch (error) {
      $('#mpesaPromptMessage').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  async function requestCustomQuote() {
    if (!validateDelivery({ allowOutsideCountry: true })) {
      setStatus('Complete your contact and delivery details before requesting a quote.');
      return;
    }
    const items = readCart();
    const id = state.customQuoteRequestId || makeRequestId();
    state.customQuoteRequestId = id;
    const button = $('#requestCustomDelivery');
    button.disabled = true;
    try {
      const result = await request('/api/public/delivery/quote-requests', {
        method: 'POST',
        requestId: id,
        body: JSON.stringify({
          customerName: `${$('#firstName').value.trim()} ${$('#lastName').value.trim()}`,
          customerEmail: $('#checkoutEmail').value.trim(),
          customerPhone: $('#checkoutPhone').value.trim(),
          deliveryAddress: [
            $('#deliveryAddress').value.trim(),
            $('#checkoutCity').value.trim(),
            $('#checkoutPostcode').value.trim(),
            $('#countryRegion').value
          ].filter(Boolean).join(', '),
          areaText: $('#deliveryAreaOther').value.trim() || $('#checkoutCity').value.trim(),
          items: quoteRequestItems(items)
        })
      });
      $('#deliveryQuoteStatus').textContent =
        `Quote request ${result.request.requestNumber} received. RAFA will contact you; no order or stock reservation has been created.`;
      button.hidden = true;
      setStatus('Custom delivery quote requested.');
    } catch (error) {
      setStatus(error.message);
      $('#deliveryQuoteStatus').textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  function showRequestStatus(error) {
    console.error('Checkout request failed:', error);
    setStatus(error.message);
  }

  cartItems.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-cart-action]');
    if (!button || state.activeCheckout) return;
    let items;
    try {
      items = readCart();
    } catch {
      render();
      return;
    }
    const index = items.findIndex((item) => itemKey(item) === button.dataset.cartKey);
    if (index < 0) {
      render();
      return;
    }
    const item = items[index];
    if (button.dataset.cartAction === 'increase') {
      if (item.quantity >= 100) return;
      items[index] = { ...item, quantity: item.quantity + 1 };
    } else if (button.dataset.cartAction === 'decrease') {
      if (item.quantity <= 1) return;
      items[index] = { ...item, quantity: item.quantity - 1 };
    } else if (button.dataset.cartAction === 'remove') {
      items.splice(index, 1);
    } else return;
    if (saveCart(items)) {
      state.quote = null;
      render();
      refreshQuote().catch(showRequestStatus);
    }
  });

  clearCartButton.addEventListener('click', () => {
    if (state.activeCheckout) return;
    if (saveCart([])) {
      state.quote = null;
      render();
    }
  });
  editCartButton.addEventListener('click', () => {
    if (state.activeCheckout) return;
    setStage('delivery');
    cartItems.querySelector('[data-cart-action]')?.focus({ preventScroll: true });
  });
  deliveryZone.addEventListener('change', () => {
    const custom = deliveryZone.value === 'custom';
    $('#customAreaField').hidden = !custom;
    $('#deliveryAreaOther').required = custom;
    state.quote = null;
    refreshQuote().catch(showRequestStatus);
  });
  document.querySelectorAll('input[name="deliveryChoice"]').forEach((input) => {
    input.addEventListener('change', () => {
      document.querySelectorAll('.delivery-option').forEach((option) => {
        option.classList.toggle('is-selected', option.contains(input) && input.checked);
      });
      state.quote = null;
      refreshQuote().catch(showRequestStatus);
    });
  });
  $('#countryRegion').addEventListener('change', () => {
    const unsupportedCountry = $('#countryRegion').value !== 'Kenya';
    if (unsupportedCountry) {
      deliveryZone.value = 'custom';
      $('#customAreaField').hidden = false;
      $('#deliveryAreaOther').required = true;
    }
    state.quote = null;
    refreshQuote().catch(showRequestStatus);
  });
  $('#requestCustomDelivery').addEventListener('click', requestCustomQuote);
  $('#sendMpesaPrompt').addEventListener('click', async () => {
    if (!validateDelivery()) {
      setStatus('Complete your Kenyan delivery details before continuing.');
      return;
    }
    if (!validatePhone($('#mpesaPhone').value || $('#checkoutPhone').value)) {
      $('#mpesaPhone').setCustomValidity('Enter a valid Kenyan M-Pesa number.');
      $('#mpesaPhone').reportValidity();
      $('#mpesaPhone').addEventListener('input', () => $('#mpesaPhone').setCustomValidity(''), { once: true });
      return;
    }
    await submitCheckout();
  });
  $('#retryMpesaPrompt').addEventListener('click', retryPayment);
  $('#mobileStepAction').addEventListener('click', () => {
    if (state.currentStage === 'delivery') {
      document.querySelector('[data-payment-method="M-Pesa"]').focus();
      document.querySelector('[data-payment-method="M-Pesa"]').scrollIntoView({
        behavior: 'smooth',
        block: 'center'
      });
    } else if (state.activeCheckout) {
      state.pollCount = 0;
      checkOrderStatus();
    } else {
      $('#sendMpesaPrompt').click();
    }
  });
  $('#mobileSummaryToggle').addEventListener('click', () => {
    const expanded = mobileSummaryToggle.getAttribute('aria-expanded') === 'true';
    mobileSummaryToggle.setAttribute('aria-expanded', String(!expanded));
    mobileSummaryDetails.hidden = expanded;
  });
  document.querySelector('[data-back-to-delivery]')?.addEventListener('click', () => {
    if (!state.activeCheckout) setStage('delivery');
  });
  document.querySelector('[data-payment-method="M-Pesa"]').addEventListener('click', async () => {
    if (!validateDelivery()) {
      setStatus('Complete your delivery details and choose a supported area first.');
      return;
    }
    if (!state.quote || state.quoteKey !== currentQuoteKey(readCart())) {
      await refreshQuote();
    }
    if (!state.quote || !state.mpesaEnabled) {
      setStatus(state.mpesaEnabled
        ? 'A valid delivery quote is required before payment.'
        : 'M-Pesa checkout is not configured yet. No order was created.');
      return;
    }
    state.selectedPaymentMethod = 'M-Pesa';
    $('#mpesaPhone').value = $('#checkoutPhone').value;
    $('#mpesaPanel').hidden = false;
    setStage('payment', 'Review the server-calculated total and request your M-Pesa prompt.');
  });

  window.addEventListener('storage', (event) => {
    if (event.key === cartKey || event.key === null) {
      state.quote = null;
      render();
      refreshQuote().catch(showRequestStatus);
    }
  });
  window.addEventListener('rafa:apparel-cart-change', () => {
    state.quote = null;
    render();
    refreshQuote().catch(showRequestStatus);
  });

  state.activeCheckout = readCheckoutSession();
  if (state.activeCheckout?.orderNumber) {
    state.currentStage = 'payment';
    $('#mpesaPromptSent').hidden = false;
    $('#sendMpesaPrompt').hidden = true;
    $('#checkoutOrderNumber').textContent = `Order ${state.activeCheckout.orderNumber}`;
    $('#mpesaPromptMessage').textContent = 'Restoring your secure checkout status…';
    checkOrderStatus();
  } else if (state.activeCheckout) {
    state.activeCheckout = null;
    clearCheckoutSession();
  }
  render();
  loadDeliveryConfig();
})();
