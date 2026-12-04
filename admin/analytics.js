(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const descriptions = {
    Overview: 'Permission-filtered operational trends across RAFA.',
    Commerce: 'Inquiry, quote, booking, and apparel order performance.',
    Website: 'Consent-based aggregate page views. No visitor-level tracking is collected.',
    Finance: 'Booking value, received payments, and outstanding balances in KES.',
    Operations: 'Booking status and scheduling patterns.',
    Inventory: 'Current stock levels and inventory movement.',
    Chat: 'Chat analytics are intentionally unavailable to preserve private conversations.',
    Administration: 'Aggregate audit activity and administrator role distribution.',
    Marketing: 'Marketing attribution is not available until consent-based campaign data exists.'
  };
  const colorSet = ['#f36b21', '#4b8c76', '#4d79a5', '#9c6eb5', '#d2a13c', '#d85f66'];
  const apiBase = (document.querySelector('meta[name="rafa-api-base"]')?.content.trim() ||
    (['localhost', '127.0.0.1'].includes(window.location.hostname)
      ? `${window.location.protocol}//${window.location.hostname}:3001`
      : '')).replace(/\/$/, '');
  const state = {
    activeModule: 'Overview',
    days: 30,
    data: null,
    loaded: false,
    loading: false,
    requestId: 0,
    authenticated: false,
    hasLiveData: false
  };

  function zeroSeries(length = Math.min(state.days, 365), hasAccess = true) {
    return Array.from({ length }, (_, index) => ({
      label: `Day ${index + 1}`,
      inquiries: hasAccess ? 0 : null,
      bookings: hasAccess ? 0 : null,
      cashMinor: hasAccess ? 0 : null,
      receivedMinor: hasAccess ? 0 : null,
      unitsDelta: hasAccess ? 0 : null,
      actions: hasAccess ? 0 : null,
      pageViews: hasAccess ? 0 : null
    }));
  }

  function createZeroData(hasAccess = true) {
    const zero = hasAccess ? 0 : null;
    const accessible = {
      inquiries: hasAccess,
      quotes: hasAccess,
      bookings: hasAccess,
      bookingFinance: hasAccess,
      orders: hasAccess,
      customers: hasAccess,
      inventory: hasAccess,
      audit: hasAccess,
      users: hasAccess,
      website: hasAccess
    };
    const daily = zeroSeries(Math.min(state.days, 365), hasAccess);
    return {
      range: { days: state.days, from: '', to: '' },
      access: accessible,
      overview: {
        metrics: [
          { key: 'inquiries', value: zero },
          { key: 'quotes', value: zero },
          { key: 'bookings', value: zero },
          { key: 'customers', value: zero },
          { key: 'apparelOrders', value: zero }
        ],
        daily,
        inquiryTypes: [
          { name: 'Events', value: zero },
          { name: 'Desserts', value: zero },
          { name: 'General', value: zero },
          { name: 'Apparel', value: zero }
        ]
      },
      commerce: {
        funnel: [
          { stage: 'Inquiries', value: zero },
          { stage: 'Quoted', value: zero },
          { stage: 'Booked', value: zero }
        ],
        inquiryStatuses: [
          { name: 'New', value: zero },
          { name: 'Contacted', value: zero },
          { name: 'Quote sent', value: zero },
          { name: 'Confirmed', value: zero },
          { name: 'Completed', value: zero },
          { name: 'Lost', value: zero },
          { name: 'Declined', value: zero }
        ],
        monthly: Array.from({ length: Math.max(1, Math.ceil(state.days / 30)) }, (_, index) => ({
          label: `Period ${index + 1}`,
          bookings: zero,
          apparelOrders: zero
        }))
      },
      finance: {
        metrics: [
          { key: 'bookedMinor', value: zero },
          { key: 'receivedMinor', value: zero },
          { key: 'outstandingMinor', value: zero }
        ],
        daily,
        waterfall: [
          { label: 'Agreed booking value', value: zero },
          { label: 'Payments received', value: zero },
          { label: 'Balance due', value: zero }
        ]
      },
      operations: {
        bookingStatuses: [
          { name: 'Scheduled', value: zero },
          { name: 'Confirmed', value: zero },
          { name: 'Completed', value: zero },
          { name: 'Cancelled', value: zero }
        ],
        bookingHeatmap: Array.from({ length: 7 }, (_, weekday) =>
          [8, 10, 12, 14, 16, 18, 20].map((hour) => ({
            weekday: weekday + 1,
            hour,
            value: zero
          }))
        ).flat()
      },
      inventory: {
        metrics: { variants: zero, lowStock: zero, outOfStock: zero, unitsAvailable: zero },
        treemap: [],
        movement: daily
      },
      administration: {
        timeline: daily,
        actions: [],
        roles: [
          { name: 'Admin', value: zero },
          { name: 'Manager', value: zero },
          { name: 'Inquiry staff', value: zero },
          { name: 'Catalogue staff', value: zero },
          { name: 'Viewer', value: zero }
        ]
      },
      website: {
        daily,
        pages: ['/', '/apparels.html', '/contact.html', '/cart.html'].map((name) => ({ name, value: zero })),
        hourly: Array.from({ length: 24 }, (_, hour) => ({ hour, value: zero }))
      }
    };
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[character]);
  }

  function numeric(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function number(value) {
    return Math.max(0, numeric(value));
  }

  function formatNumber(value) {
    return new Intl.NumberFormat('en-KE', { maximumFractionDigits: 0 }).format(number(value));
  }

  function formatKesMinor(value) {
    return new Intl.NumberFormat('en-KE', {
      style: 'currency',
      currency: 'KES',
      maximumFractionDigits: 0
    }).format(number(value) / 100);
  }

  function status(message, kind = '') {
    const element = $('#analyticsStatus');
    element.textContent = message;
    element.dataset.kind = kind;
  }

  function chartCard(title, subtitle, content, className = '') {
    return `<article class="analytics-card ${className}">
      <header><div><h2>${escapeHtml(title)}</h2><p>${escapeHtml(subtitle)}</p></div></header>
      ${content}
    </article>`;
  }

  function emptyChart(message) {
    return `<p class="analytics-empty">${escapeHtml(message)}</p>`;
  }

  function metricCards(items) {
    return items.map(({ label, value, format = 'number', restricted = false, hint = '' }) => {
      const displayed = restricted ? 'Restricted' : value === null || value === undefined
        ? '—'
        : format === 'kes' ? formatKesMinor(value) : formatNumber(value);
      return `<article class="analytics-metric">
        <span>${escapeHtml(label)}</span>
        <strong>${escapeHtml(displayed)}</strong>
        <small>${escapeHtml(hint || (restricted ? 'Permission required' : 'Selected period'))}</small>
      </article>`;
    }).join('');
  }

  function bars(items, { labelKey = 'name', valueKey = 'value', format = 'number' } = {}) {
    if (!items.length) {
      return `<div class="analytics-bars">
        <div class="analytics-bar-row"><span>Awaiting records</span>
          <div class="analytics-bar-track" role="img" aria-label="Awaiting records: 0"><i data-bar-width="0"></i></div>
          <strong>0</strong>
        </div>
        <p class="analytics-zero-note">Values are 0 until real records are available.</p>
      </div>`;
    }
    const values = items.map((item) => item[valueKey] === null ? 0 : number(item[valueKey]));
    const max = Math.max(1, ...values);
    return `<div class="analytics-bars">${items.map((item) => {
      const rawValue = item[valueKey];
      const width = rawValue === null ? 0 : number(rawValue) / max * 100;
      const label = item[labelKey] ?? '';
      const output = rawValue === null ? 'Restricted' :
        format === 'kes' ? formatKesMinor(rawValue) : formatNumber(rawValue);
      return `<div class="analytics-bar-row">
        <span title="${escapeHtml(label)}">${escapeHtml(label)}</span>
        <div class="analytics-bar-track" role="img" aria-label="${escapeHtml(label)}: ${escapeHtml(output)}">
          <i data-bar-width="${width.toFixed(2)}"></i>
        </div><strong>${escapeHtml(output)}</strong>
      </div>`;
    }).join('')}</div>`;
  }

  function lineChart(items, series) {
    if (!items.length) {
      items = Array.from({ length: 7 }, (_, index) => ({
        label: `Day ${index + 1}`,
        ...Object.fromEntries(series.map(({ key }) => [key, 0]))
      }));
    }
    const width = 720;
    const height = 220;
    const padX = 12;
    const padY = 16;
    const allValues = series.flatMap(({ key }) =>
      items.map((item) => item[key]).filter((value) => value !== null && value !== undefined).map(numeric)
    );
    if (!allValues.length) {
      const gridLines = [0.25, 0.5, 0.75, 1].map((part) => {
        const lineY = height - padY - (height - 2 * padY) * part;
        return `<line x1="0" x2="${width}" y1="${lineY}" y2="${lineY}"></line>`;
      }).join('');
      return `<div class="analytics-line-wrap">
        <svg viewBox="0 0 ${width} ${height + 12}" role="img" aria-label="No accessible chart values">
          <g class="analytics-line-grid">${gridLines}</g>
          <line class="analytics-zero-baseline" x1="0" x2="${width}" y1="${height - padY}" y2="${height - padY}"></line>
          <text class="analytics-zero-label" x="8" y="${height - padY - 5}">0</text>
        </svg><p class="analytics-zero-note">Chart is ready; values are unavailable for this account.</p>
      </div>`;
    }
    const min = Math.min(0, ...allValues);
    const max = Math.max(1, ...allValues);
    const count = items.length;
    const x = (index) => count <= 1 ? width / 2 : padX + index * (width - 2 * padX) / (count - 1);
    const y = (value) => height - padY - (numeric(value) - min) / (max - min) * (height - 2 * padY);
    const grid = [0.25, 0.5, 0.75, 1].map((part) => {
      const lineY = height - padY - (height - 2 * padY) * part;
      return `<line x1="0" x2="${width}" y1="${lineY}" y2="${lineY}"></line>`;
    }).join('');
    const lines = series.map(({ key, label }, index) => {
      const points = items.map((item, itemIndex) =>
        item[key] === null || item[key] === undefined ? null : `${x(itemIndex)},${y(item[key])}`
      ).filter(Boolean).join(' ');
      if (!points) return '';
      return `<polyline points="${points}" stroke="${colorSet[index % colorSet.length]}"></polyline>`;
    }).join('');
    const labels = items.filter((_, index) =>
      index === 0 || index === count - 1 || index % Math.ceil(count / 5) === 0
    ).map((item) => {
      const index = items.indexOf(item);
      const label = item.label || String(item.date || item.month || '').slice(5);
      return `<text x="${x(index)}" y="${height}" text-anchor="middle">${escapeHtml(label)}</text>`;
    }).join('');
    const legend = series.map(({ key, label }, index) => {
      const permitted = items.some((item) => item[key] !== null && item[key] !== undefined);
      if (!permitted) return '';
      return `<span><i style="background:${colorSet[index % colorSet.length]}"></i>${escapeHtml(label)}</span>`;
    }).join('');
    return `<div class="analytics-line-wrap">
      <svg viewBox="0 0 ${width} ${height + 12}" role="img" aria-label="${escapeHtml(series.map((item) => item.label).join(', '))} over time">
        <g class="analytics-line-grid">${grid}</g><g class="analytics-line-series">${lines}</g><g class="analytics-line-labels">${labels}</g>
      </svg><div class="analytics-legend">${legend}</div>
    </div>`;
  }

  function donut(items, restricted = false) {
    const visible = items.filter((item) => item.value !== null && item.value !== undefined);
    const valuesRestricted = restricted || items.some((item) => item.value === null || item.value === undefined);
    const total = visible.reduce((sum, item) => sum + number(item.value), 0);
    let offset = 0;
    const stops = total ? visible.filter((item) => number(item.value) > 0).map((item, index) => {
      const start = offset / total * 100;
      offset += number(item.value);
      const end = offset / total * 100;
      return `${colorSet[index % colorSet.length]} ${start}% ${end}%`;
    }) : [];
    const background = total
      ? `conic-gradient(${stops.join(',')})`
      : 'conic-gradient(var(--line) 0deg 360deg)';
    return `<div class="analytics-donut-layout">
      <div class="analytics-donut" role="img" aria-label="${valuesRestricted && !visible.length ? 'Category values restricted' : `${formatNumber(total)} records across ${visible.length} categories`}" style="background:${background}"><strong>${valuesRestricted && !visible.length ? '—' : formatNumber(total)}</strong><span>${valuesRestricted && !visible.length ? 'Restricted' : 'Total'}</span></div>
      <ul class="analytics-donut-legend">${visible.length ? visible.map((item, index) => `<li>
        <i style="background:${colorSet[index % colorSet.length]}"></i><span>${escapeHtml(item.name)}</span><strong>${formatNumber(item.value)}</strong>
      </li>`).join('') : `<li class="analytics-zero-note">${valuesRestricted ? 'Category values require additional permission.' : 'No categories yet · 0 records'}</li>`}</ul>
    </div>`;
  }

  function stackedBar(items, restricted = false) {
    const visible = items.filter((item) => item.value !== null && item.value !== undefined);
    const valuesRestricted = restricted || items.some((item) => item.value === null || item.value === undefined);
    const total = visible.reduce((sum, item) => sum + number(item.value), 0);
    return `<div class="analytics-stacked" role="img" aria-label="${formatNumber(total)} inquiries by status">
      <div>${total ? visible.map((item, index) => {
        const percent = total ? number(item.value) / total * 100 : 0;
        return `<i style="width:${percent.toFixed(2)}%;background:${colorSet[index % colorSet.length]}" title="${escapeHtml(item.name)}: ${formatNumber(item.value)}"></i>`;
      }).join('') : ''}</div>
      <ul>${visible.length ? visible.map((item, index) => `<li>
        <i style="background:${colorSet[index % colorSet.length]}"></i><span>${escapeHtml(item.name)}</span><strong>${formatNumber(item.value)}</strong>
      </li>`).join('') : `<li class="analytics-zero-note">${valuesRestricted ? 'Status values require additional permission.' : 'No statuses yet · 0 inquiries'}</li>`}</ul>
    </div>`;
  }

  function heatmap(items, restricted = false) {
    if (!items.length) {
      items = Array.from({ length: 7 }, (_, weekday) =>
        [8, 10, 12, 14, 16, 18, 20].map((hour) => ({ weekday: weekday + 1, hour, value: 0 }))
      ).flat();
    }
    const lookup = new Map(items.map((item) => [`${item.weekday}:${item.hour}`, number(item.value)]));
    const max = Math.max(1, ...items.map((item) => number(item.value)));
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const hours = [8, 10, 12, 14, 16, 18, 20];
    return `<div class="analytics-heatmap" role="group" aria-label="Bookings by weekday and hour${restricted ? ', values restricted' : ''}">
      <div class="analytics-heatmap-row analytics-heatmap-head"><span></span>${hours.map((hour) => `<span>${hour}:00</span>`).join('')}</div>
      ${days.map((day, dayIndex) => `<div class="analytics-heatmap-row"><strong>${day}</strong>${hours.map((hour) => {
        const value = lookup.get(`${dayIndex + 1}:${hour}`) || 0;
        const alpha = value ? (0.18 + value / max * 0.72).toFixed(2) : '0.04';
        const label = restricted ? 'Restricted' : `${value} bookings`;
        return `<span class="analytics-heat-cell" style="--heat-alpha:${alpha}" title="${day}, ${hour}:00 — ${label}" aria-label="${day}, ${hour}:00: ${label}">${restricted ? '—' : value}</span>`;
      }).join('')}</div>`).join('')}
    </div>${restricted ? '<p class="analytics-zero-note">Values require booking or calendar permission.</p>' : ''}`;
  }

  function treemap(items, restricted = false) {
    const entries = items.filter((item) => number(item.value) > 0);
    if (!entries.length) {
      return `<div class="analytics-treemap"><div class="analytics-zero-tile">
        <strong>${restricted ? 'Stock details restricted' : 'No stock data yet'}</strong><span>${restricted ? 'Permission required' : '0 units'}</span>
      </div></div>`;
    }
    const max = Math.max(...entries.map((item) => number(item.value)));
    return `<div class="analytics-treemap">${entries.map((item, index) => `<div style="--tile-grow:${Math.max(1, Math.round(number(item.value) / max * 5))};--tile-color:${colorSet[index % colorSet.length]}">
      <strong>${escapeHtml(item.name)}</strong><span>${formatNumber(item.value)} units</span>
    </div>`).join('')}</div>`;
  }

  function available(data, key) {
    return Boolean(data?.access?.[key]);
  }

  function renderOverview(data) {
    const metrics = data.overview?.metrics || [];
    const values = new Map(metrics.map((item) => [item.key, item.value]));
    $('#analyticsMetrics').innerHTML = metricCards([
      { label: 'Inquiries', value: values.get('inquiries'), restricted: !available(data, 'inquiries') },
      { label: 'Quotes', value: values.get('quotes'), restricted: !available(data, 'quotes') },
      { label: 'Bookings', value: values.get('bookings'), restricted: !available(data, 'bookings') },
      { label: 'Active customers', value: values.get('customers'), restricted: !available(data, 'customers'), hint: 'Current total' },
      { label: 'Apparel orders', value: values.get('apparelOrders'), restricted: !available(data, 'orders') }
    ]);
    const daily = data.overview?.daily || [];
    $('#analyticsContent').innerHTML = [
      chartCard('Business activity', `${state.days}-day daily trend`, lineChart(daily, [
        { key: 'inquiries', label: 'Inquiries' },
        { key: 'bookings', label: 'Bookings' }
      ]), 'analytics-card-wide'),
      chartCard('Inquiry mix', 'New inquiries by type', available(data, 'inquiries')
        ? donut(data.overview?.inquiryTypes || [])
        : donut([{ name: 'Permission required', value: null }], true)),
      chartCard('Payments received', 'KES · daily confirmed payments',
        lineChart(daily, [{ key: 'cashMinor', label: 'Payments received' }]), 'analytics-card-wide')
    ].join('');
  }

  function renderCommerce(data) {
    $('#analyticsMetrics').innerHTML = '';
    const funnel = data.commerce?.funnel || [];
    const months = data.commerce?.monthly || [];
    $('#analyticsContent').innerHTML = [
      chartCard('Inquiry-to-booking funnel', 'Counts are based on inquiries created during this period', funnel.length
        ? bars(funnel.map((item) => ({
          name: item.stage,
          value: item.value === null ? null : number(item.value)
        })))
        : emptyChart('No funnel data for this period.')),
      chartCard('Inquiry status', 'Inquiries created in the selected period',
        available(data, 'inquiries')
          ? stackedBar(data.commerce?.inquiryStatuses || [])
          : stackedBar([{ name: 'Permission required', value: null }], true)),
      chartCard('Monthly activity', 'Bookings and apparel orders created', lineChart(months, [
        { key: 'bookings', label: 'Bookings' },
        { key: 'apparelOrders', label: 'Apparel orders' }
      ]), 'analytics-card-wide')
    ].join('');
  }

  function renderFinance(data) {
    const metrics = data.finance?.metrics || [];
    const values = new Map(metrics.map((item) => [item.key, item.value]));
    $('#analyticsMetrics').innerHTML = metricCards([
      { label: 'Agreed booking value', value: values.get('bookedMinor'), format: 'kes', restricted: !available(data, 'bookingFinance') },
      { label: 'Payments received', value: values.get('receivedMinor'), format: 'kes', restricted: !available(data, 'bookingFinance') && !available(data, 'orders') },
      { label: 'Booking balance due', value: values.get('outstandingMinor'), format: 'kes', restricted: !available(data, 'bookingFinance') }
    ]);
    $('#analyticsContent').innerHTML = [
      chartCard('Confirmed receipts', 'Booking and apparel payments · KES',
        lineChart(data.finance?.daily || [], [{ key: 'receivedMinor', label: 'Payments received' }]), 'analytics-card-wide'),
      chartCard('Cash position', 'Period totals · KES', bars((data.finance?.waterfall || []).map((item) => ({
        name: item.label,
        value: item.value,
        format: 'kes'
      })), { format: 'kes' }))
    ].join('');
  }

  function renderOperations(data) {
    $('#analyticsMetrics').innerHTML = '';
    const permitted = available(data, 'bookings');
    $('#analyticsContent').innerHTML = [
      chartCard('Booking status', 'Bookings created during the selected period', permitted
        ? donut(data.operations?.bookingStatuses || [])
        : donut([{ name: 'Permission required', value: null }], true)),
      chartCard('Booking schedule', 'Bookings by weekday and start hour', heatmap(permitted
        ? data.operations?.bookingHeatmap || []
        : [], !permitted), 'analytics-card-wide')
    ].join('');
  }

  function renderInventory(data) {
    const metrics = data.inventory?.metrics || {};
    const permitted = available(data, 'inventory');
    $('#analyticsMetrics').innerHTML = metricCards([
      { label: 'Variants tracked', value: metrics.variants, restricted: !permitted, hint: 'Current total' },
      { label: 'Low stock', value: metrics.lowStock, restricted: !permitted, hint: 'At or below reorder point' },
      { label: 'Out of stock', value: metrics.outOfStock, restricted: !permitted },
      { label: 'Units on hand', value: metrics.unitsAvailable, restricted: !permitted, hint: 'Current total' }
    ]);
    $('#analyticsContent').innerHTML = [
      chartCard('Stock by product', 'Units currently on hand', treemap(data.inventory?.treemap || [], !permitted), 'analytics-card-wide'),
      chartCard('Inventory movement', `${state.days}-day net unit changes`, lineChart(data.inventory?.movement || [], [{ key: 'unitsDelta', label: 'Net units' }]), 'analytics-card-wide')
    ].join('');
  }

  function renderAdministration(data) {
    $('#analyticsMetrics').innerHTML = '';
    $('#analyticsContent').innerHTML = [
      chartCard('Audit activity', `${state.days}-day daily audit log volume`, lineChart(data.administration?.timeline || [], [{ key: 'actions', label: 'Audit actions' }]), 'analytics-card-wide'),
      chartCard('Most frequent actions', 'Top recorded actions', available(data, 'audit')
        ? bars(data.administration?.actions || [])
        : bars([{ name: 'Permission required', value: null }])),
      chartCard('Administrator roles', 'Active administrator accounts', available(data, 'users')
        ? donut(data.administration?.roles || [])
        : donut([{ name: 'Permission required', value: null }], true))
    ].join('');
  }

  function renderWebsite(data) {
    $('#analyticsMetrics').innerHTML = '';
    const permitted = available(data, 'website');
    $('#analyticsContent').innerHTML = [
        chartCard('Page views', `${state.days}-day consent-based aggregate totals`, lineChart(data.website?.daily || [], [{ key: 'pageViews', label: 'Page views' }]), 'analytics-card-wide'),
        chartCard('Most viewed pages', 'Allow-listed public pages', permitted
          ? bars(data.website?.pages || [])
          : bars([{ name: 'Permission required', value: null }])),
        chartCard('Views by hour', 'UTC hour totals', permitted ? bars(data.website?.hourly || [], {
          labelKey: 'hour',
          valueKey: 'value'
        }) : bars([{ hour: 'Permission required', value: null }], { labelKey: 'hour' }))
      ].join('');
    if (permitted && !(data.website?.pages || []).length) {
      $('#analyticsContent').insertAdjacentHTML('beforeend',
        '<p class="analytics-privacy-note">Website totals begin after a visitor chooses to allow analytics. No visitor-level identifiers are collected.</p>');
    }
  }

  function renderUnavailable(moduleName) {
    $('#analyticsMetrics').innerHTML = '';
    const chat = moduleName === 'Chat';
    const message = chat
      ? 'Chat reports are deferred. Private direct-message content and metadata are not queried for analytics.'
      : 'Marketing attribution data is not collected yet. No sample or inferred statistics are displayed.';
    $('#analyticsContent').innerHTML = chartCard(
      `${escapeHtml(moduleName)} analytics are not available`,
      'No data source is currently configured',
      emptyChart(message)
    );
  }

  function render(data) {
    $('#analyticsTitle').textContent = state.activeModule;
    $('#analyticsDescription').textContent = descriptions[state.activeModule];
    $$('.analytics-modules button').forEach((button) => {
      if (button.dataset.analyticsModule === state.activeModule) {
        button.setAttribute('aria-current', 'page');
      } else {
        button.removeAttribute('aria-current');
      }
    });
    if (state.activeModule === 'Overview') renderOverview(data);
    else if (state.activeModule === 'Commerce') renderCommerce(data);
    else if (state.activeModule === 'Finance') renderFinance(data);
    else if (state.activeModule === 'Operations') renderOperations(data);
    else if (state.activeModule === 'Inventory') renderInventory(data);
    else if (state.activeModule === 'Administration') renderAdministration(data);
    else if (state.activeModule === 'Website') renderWebsite(data);
    else renderUnavailable(state.activeModule);
    animateBars();
  }

  function animateBars() {
    if (!state.hasLiveData) return;
    window.requestAnimationFrame(() => {
      $$('.analytics-bar-track i[data-bar-width]').forEach((bar) => {
        bar.style.width = `${number(bar.dataset.barWidth)}%`;
      });
    });
  }

  async function load(force = false) {
    if (!state.authenticated || (state.loading && !force)) return;
    const requestId = ++state.requestId;
    state.loading = true;
    status('Loading analytics…');
    try {
      const response = await fetch(`${apiBase}/api/admin/analytics?days=${state.days}`, {
        credentials: 'include',
        cache: 'no-store'
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = result.error?.message || result.message || result.error;
        const error = new Error(typeof message === 'string' ? message : `Request failed (${response.status}).`);
        error.status = response.status;
        throw error;
      }
      if (requestId !== state.requestId) return;
      if (!result.data || typeof result.data !== 'object') {
        throw new Error('The analytics response was incomplete.');
      }
      state.data = result.data;
      state.loaded = true;
      state.hasLiveData = true;
      status(`Updated for ${result.data.range?.from || 'selected period'} to ${result.data.range?.to || 'today'}.`, 'success');
      render(state.data);
    } catch (error) {
      if (requestId !== state.requestId) return;
      console.error('Unable to load admin analytics:', error);
      state.loaded = false;
      state.hasLiveData = false;
      state.data = createZeroData(error.status !== 403);
      render(state.data);
      status(error.status === 403
        ? 'Your account does not have permission to view these analytics.'
        : 'Live data is unavailable. Charts remain visible at zero until data can be loaded.', 'error');
    } finally {
      if (requestId === state.requestId) state.loading = false;
    }
  }

  $$('.analytics-modules button').forEach((button) => {
    button.addEventListener('click', () => {
      state.activeModule = button.dataset.analyticsModule;
      if (state.data) render(state.data);
      else renderUnavailable(state.activeModule);
    });
  });
  $('#analyticsPeriod').addEventListener('change', (event) => {
    state.days = Number(event.currentTarget.value);
    state.loaded = false;
    state.hasLiveData = false;
    state.data = createZeroData();
    render(state.data);
    status('Loading live data…');
    load(true);
  });
  window.addEventListener('rafa-admin-authenticated', () => {
    state.authenticated = true;
    load();
  });
  window.addEventListener('rafa-admin-signed-out', () => {
    state.authenticated = false;
    state.data = null;
    state.loaded = false;
    state.hasLiveData = false;
    $('#analyticsMetrics').replaceChildren();
    $('#analyticsContent').replaceChildren();
    status('Sign in to view analytics.');
  });
  window.addEventListener('rafa-analytics-opened', (event) => {
    const moduleName = event.detail?.module;
    if (Object.prototype.hasOwnProperty.call(descriptions, moduleName)) {
      state.activeModule = moduleName;
      if (state.data) render(state.data);
    }
    if (state.authenticated && !state.loaded) load();
  });

  state.data = createZeroData();
  render(state.data);
  status('Charts are ready at zero. Live records will update them automatically.', 'loading');
})();
