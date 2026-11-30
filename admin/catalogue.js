'use strict';

(() => {
  const root = document.getElementById('apparelCatalogueView');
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
    canManagePrices: false,
    canReadInventory: false,
    canReadOrders: false,
    canWriteOrders: false,
    canManageReturns: false,
    authSequence: 0,
    categories: [],
    collections: [],
    assets: [],
    mediaError: '',
    products: [],
    selectedIds: new Set(),
    page: 1,
    listRequestSequence: 0,
    total: 0,
    editorProduct: null,
    editorVariants: [],
    taxonomyEditing: null,
    savedFilters: [],
    columns: new Set(['sku', 'categories', 'variants', 'price', 'stock', 'status', 'updated'])
  };

  const columnTitles = [
    ['sku', 'SKU'],
    ['categories', 'Categories'],
    ['variants', 'Variants'],
    ['price', 'Price range'],
    ['stock', 'Stock'],
    ['status', 'Status'],
    ['updated', 'Updated']
  ];

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function apiErrorMessage(result, status) {
    return result?.message || result?.error?.message || result?.error ||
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
    const result = response.status === 204 ? null : await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(apiErrorMessage(result, response.status));
    return result;
  }

  function setStatus(message, kind = '') {
    const status = root.querySelector('#catalogueStatus');
    status.textContent = message;
    status.dataset.kind = kind;
  }

  function slugify(value) {
    return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }

  function formatMoney(minor) {
    if (!Number.isSafeInteger(Number(minor))) return '—';
    return `KES ${(Number(minor) / 100).toLocaleString('en-KE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })}`;
  }

  function renderShell() {
    root.innerHTML = `
      <header class="catalogue-heading">
        <div>
          <p class="catalogue-eyebrow">COMMERCE · APPAREL</p>
          <h1 id="catalogueTitle">Product catalogue</h1>
          <p id="catalogueDescription">Manage products, variants, SKUs, categories, collections, and publishing.</p>
        </div>
        <div class="catalogue-actions" id="catalogueProductActions">
          <button class="catalogue-button" type="button" id="catalogueRefresh">Refresh</button>
          <button class="catalogue-button" type="button" id="catalogueExport">Export current page</button>
          <button class="catalogue-button" type="button" id="catalogueManageTaxonomy" hidden>Manage categories &amp; collections</button>
          <button class="catalogue-button catalogue-button--primary" type="button" id="catalogueNew">New product</button>
        </div>
      </header>
      <nav class="catalogue-tabs" aria-label="Apparel sections">
        <button class="catalogue-tab active" type="button" data-catalogue-tab="products" aria-pressed="true">Products</button>
        <button class="catalogue-tab" type="button" id="catalogueInventoryTab" data-catalogue-tab="inventory" aria-pressed="false" hidden>Inventory</button>
        <button class="catalogue-tab" type="button" id="catalogueOrdersTab" data-catalogue-tab="orders" aria-pressed="false" hidden>Orders</button>
      </nav>
      <p class="catalogue-status" id="catalogueStatus" role="status" aria-live="polite"></p>
      <div id="catalogueProductsPanel">
      <div class="catalogue-toolbar">
        <label class="catalogue-search">Search name, SKU, or barcode
          <input id="catalogueSearch" type="search" maxlength="100" autocomplete="off">
        </label>
        <label>Status
          <select id="catalogueStatusFilter">
            <option value="all">All active</option><option value="draft">Draft</option>
            <option value="review">Review</option><option value="scheduled">Scheduled</option>
            <option value="published">Published</option><option value="archived">Archived</option>
          </select>
        </label>
        <label>Category<select id="catalogueCategoryFilter"><option value="">All categories</option></select></label>
        <label>Sort by
          <select id="catalogueSort"><option value="updated_at">Recently updated</option>
            <option value="name">Name</option><option value="created_at">Date created</option>
            <option value="status">Status</option>
          </select>
        </label>
        <label>Order<select id="catalogueOrder"><option value="desc">Descending</option><option value="asc">Ascending</option></select></label>
        <details class="catalogue-columns">
          <summary>Columns</summary>
          <div class="catalogue-columns-panel" id="catalogueColumnOptions"></div>
        </details>
        <div class="catalogue-saved-filter">
          <label>Saved filter name<input id="catalogueFilterName" type="text" maxlength="40"></label>
          <button class="catalogue-button" id="catalogueSaveFilter" type="button">Save filter</button>
          <label>Saved<select id="catalogueSavedFilters"><option value="">Choose…</option></select></label>
          <button class="catalogue-button" id="catalogueLoadFilter" type="button">Load</button>
        </div>
      </div>
      <div class="catalogue-bulk-toolbar" id="catalogueBulkToolbar" hidden>
        <strong id="catalogueSelectedCount">0 selected on this page</strong>
        <label>Bulk action<select id="catalogueBulkAction">
          <option value="">Choose action…</option><option value="publish">Publish</option>
          <option value="archive">Archive</option><option value="category">Assign category</option>
          <option value="price">Adjust prices</option>
        </select></label>
        <label id="catalogueBulkCategoryField" hidden>Category<select id="catalogueBulkCategory"></select></label>
        <label id="catalogueBulkPercentField" hidden>Price change (%)<input id="catalogueBulkPercent" type="number" min="-100" max="1000" step="0.1" value="0"></label>
        <button class="catalogue-button catalogue-button--primary" id="catalogueApplyBulk" type="button">Apply</button>
      </div>
      <div class="catalogue-table-wrap">
        <table class="catalogue-table" aria-label="Apparel product catalogue">
          <thead><tr>
            <th><input id="catalogueSelectAll" type="checkbox" aria-label="Select all products on this page"></th>
            <th>Image</th><th>Product</th><th data-column="sku">SKU</th><th data-column="categories">Categories</th>
            <th data-column="variants">Variants</th><th data-column="price">Price range</th>
            <th data-column="stock">Stock</th><th data-column="status">Status</th>
            <th data-column="updated">Updated</th><th>Actions</th>
          </tr></thead>
          <tbody id="catalogueRows"><tr><td class="catalogue-empty" colspan="11">Sign in to load products.</td></tr></tbody>
        </table>
      </div>
      <nav class="catalogue-pagination" aria-label="Catalogue pages">
        <span id="cataloguePageStatus">Page 1</span>
        <button class="catalogue-button" type="button" id="cataloguePrevious" disabled>Previous</button>
        <button class="catalogue-button" type="button" id="catalogueNext" disabled>Next</button>
      </nav>
      </div>
      <div id="catalogueInventoryPanel" hidden></div>
      <div id="catalogueOrdersPanel" hidden></div>
      <dialog class="catalogue-dialog" id="catalogueEditorDialog" aria-labelledby="catalogueEditorTitle">
        <form class="catalogue-dialog-form" id="catalogueEditorForm">
          <header class="catalogue-dialog-header">
            <div><h2 id="catalogueEditorTitle">New product</h2><p>Changes are saved to the protected catalogue API.</p></div>
            <button class="catalogue-button" type="button" id="catalogueEditorClose" aria-label="Close product editor">Close</button>
          </header>
          <div class="catalogue-dialog-content">
            <div class="catalogue-form-grid">
              <label class="catalogue-field">Product name<input id="catalogueName" required maxlength="160" autocomplete="off"></label>
              <label class="catalogue-field">URL slug<input id="catalogueSlug" required maxlength="120" pattern="[a-z0-9]+(?:-[a-z0-9]+)*"></label>
              <label class="catalogue-field catalogue-field--wide">Description<textarea id="catalogueDescription" maxlength="5000"></textarea></label>
              <label class="catalogue-field">Lifecycle
                <select id="catalogueLifecycle">
                  <option value="draft">Draft</option><option value="review">Review</option>
                  <option value="scheduled">Scheduled</option><option value="published">Published</option>
                </select>
              </label>
              <label class="catalogue-field" id="catalogueScheduleField" hidden>Publish date and time
                <input id="catalogueScheduledAt" type="datetime-local">
              </label>
            </div>
            <fieldset class="catalogue-section">
              <legend>Categories and collections</legend>
              <p class="catalogue-section-help">Select where this product appears in the catalogue.</p>
              <strong>Categories</strong><div class="catalogue-checklist" id="catalogueCategoryChecks"></div>
              <strong>Collections</strong><div class="catalogue-checklist" id="catalogueCollectionChecks"></div>
            </fieldset>
            <fieldset class="catalogue-section">
              <legend>Variants and SKUs</legend>
              <p class="catalogue-section-help">Generate a grid from option values, then edit each variant and disable combinations you do not sell.</p>
              <div class="catalogue-generator">
                <label class="catalogue-field">Product code<input id="catalogueProductCode" maxlength="32" value="RAFA"></label>
                <label class="catalogue-field">SKU rule<input id="catalogueSkuPattern" maxlength="64" value="{product}-{color}-{size}"></label>
                <label class="catalogue-field">Option 1 name<input id="catalogueAxisOneName" maxlength="40" value="Color"></label>
                <label class="catalogue-field">Option 1 values<input id="catalogueAxisOneValues" placeholder="Black, Blue, Cream"></label>
                <label class="catalogue-field">Option 2 name<input id="catalogueAxisTwoName" maxlength="40" value="Size"></label>
                <label class="catalogue-field">Option 2 values<input id="catalogueAxisTwoValues" placeholder="S, M, L"></label>
                <button class="catalogue-button" type="button" id="catalogueGenerateVariants">Preview variant grid</button>
              </div>
              <div class="catalogue-variant-wrap">
                <table class="catalogue-variant-table">
                  <thead><tr><th>Options</th><th>SKU</th><th>Barcode</th><th>Variant image</th><th>Active</th><th class="catalogue-price-column">Price (KES)</th></tr></thead>
                  <tbody id="catalogueVariantRows"><tr><td colspan="6" class="catalogue-empty">Generate variants to begin.</td></tr></tbody>
                </table>
              </div>
            </fieldset>
            <fieldset class="catalogue-section">
              <legend>Product media</legend>
              <label class="catalogue-field">Images from the media library
                <select id="catalogueMediaAssets" multiple size="5"></select>
              </label>
              <p class="catalogue-section-help">Upload and manage images in CMS → Sections &amp; media. Choose optional variant images in the variants table.</p>
            </fieldset>
          </div>
          <footer class="catalogue-sticky-save">
            <span class="catalogue-form-status" id="catalogueFormStatus" role="status" aria-live="polite"></span>
            <div class="catalogue-form-actions">
              <button class="catalogue-button" type="button" id="catalogueEditorCancel">Cancel</button>
              <button class="catalogue-button catalogue-button--primary" type="submit" id="catalogueSaveProduct">Save product</button>
            </div>
          </footer>
        </form>
      </dialog>
      <dialog class="catalogue-dialog catalogue-taxonomy-dialog" id="catalogueTaxonomyDialog" aria-labelledby="catalogueTaxonomyTitle">
        <form class="catalogue-dialog-form" id="catalogueTaxonomyForm">
          <header class="catalogue-dialog-header">
            <div><h2 id="catalogueTaxonomyTitle">Manage categories &amp; collections</h2><p>Changes are audited and affect product assignment options.</p></div>
            <button class="catalogue-button" type="button" id="catalogueTaxonomyClose" aria-label="Close taxonomy manager">Close</button>
          </header>
          <div class="catalogue-dialog-content">
            <p class="catalogue-form-status" id="catalogueTaxonomyStatus" role="status" aria-live="polite"></p>
            <div class="catalogue-taxonomy-lists">
              <section><h3>Categories</h3><div id="catalogueManagedCategories"></div></section>
              <section><h3>Collections</h3><div id="catalogueManagedCollections"></div></section>
            </div>
            <fieldset class="catalogue-section">
              <legend id="catalogueTaxonomyEditorTitle">Create category</legend>
              <div class="catalogue-form-grid">
                <label class="catalogue-field">Type
                  <select id="catalogueTaxonomyType"><option value="categories">Category</option><option value="collections">Collection</option></select>
                </label>
                <label class="catalogue-field">Display order<input id="catalogueTaxonomyOrder" type="number" min="-100000" max="100000" step="1" value="0"></label>
                <label class="catalogue-field">Name<input id="catalogueTaxonomyName" required maxlength="100"></label>
                <label class="catalogue-field">Slug<input id="catalogueTaxonomySlug" required maxlength="120" pattern="[a-z0-9]+(?:-[a-z0-9]+)*"></label>
                <label class="catalogue-field catalogue-field--wide">Description<textarea id="catalogueTaxonomyDescription" maxlength="1200"></textarea></label>
              </div>
              <div class="catalogue-taxonomy-form-actions">
                <button class="catalogue-button" type="button" id="catalogueTaxonomyNew">New item</button>
                <button class="catalogue-button catalogue-button--primary" type="submit" id="catalogueTaxonomySave">Create category</button>
              </div>
            </fieldset>
          </div>
        </form>
      </dialog>`;
    renderColumnOptions();
    renderSavedFilterOptions();
    bindEvents();
  }

  function renderColumnOptions() {
    const container = root.querySelector('#catalogueColumnOptions');
    columnTitles.forEach(([key, title]) => {
      const label = node('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = state.columns.has(key);
      checkbox.dataset.catalogueColumn = key;
      label.append(checkbox, document.createTextNode(title));
      container.append(label);
    });
  }

  function renderSavedFilterOptions() {
    const select = root.querySelector('#catalogueSavedFilters');
    select.replaceChildren(new Option('Choose…', ''));
    state.savedFilters.forEach((filter, index) => {
      select.append(new Option(filter.name, String(index)));
    });
  }

  function readSavedFilters() {
    try {
      const saved = JSON.parse(window.localStorage.getItem('rafa-apparel-catalogue-filters') || '[]');
      return Array.isArray(saved) ? saved.filter((item) =>
        item && typeof item.name === 'string' && item.filters
      ).slice(0, 20) : [];
    } catch (error) {
      console.warn('Unable to read saved catalogue filters.', error);
      return [];
    }
  }

  function readColumns() {
    try {
      const saved = JSON.parse(window.localStorage.getItem('rafa-apparel-catalogue-columns') || 'null');
      return Array.isArray(saved)
        ? new Set(saved.filter((key) => columnTitles.some(([column]) => column === key)))
        : state.columns;
    } catch (error) {
      console.warn('Unable to read catalogue column preferences.', error);
      return state.columns;
    }
  }

  function applyColumns() {
    columnTitles.forEach(([key]) => {
      const visible = state.columns.has(key);
      root.querySelectorAll(`[data-column="${key}"]`).forEach((cell) => {
        cell.hidden = !visible;
      });
      const checkbox = root.querySelector(`[data-catalogue-column="${key}"]`);
      if (checkbox) checkbox.checked = visible;
    });
    try {
      window.localStorage.setItem('rafa-apparel-catalogue-columns', JSON.stringify([...state.columns]));
    } catch (error) {
      console.warn('Unable to save catalogue column preferences.', error);
    }
  }

  function currentFilters() {
    return {
      q: root.querySelector('#catalogueSearch').value.trim(),
      status: root.querySelector('#catalogueStatusFilter').value,
      categoryId: root.querySelector('#catalogueCategoryFilter').value,
      sort: root.querySelector('#catalogueSort').value,
      order: root.querySelector('#catalogueOrder').value
    };
  }

  function queryString(filters, page = state.page) {
    const params = new URLSearchParams({ page: String(page), limit: '25' });
    Object.entries(filters).forEach(([key, value]) => {
      if (value) params.set(key, value);
    });
    return params.toString();
  }

  function renderTaxonomy() {
    const filter = root.querySelector('#catalogueCategoryFilter');
    const selected = filter.value;
    filter.replaceChildren(new Option('All categories', ''));
    state.categories.forEach((category) => filter.append(new Option(category.name, category.id)));
    if (state.categories.some((category) => category.id === selected)) filter.value = selected;

    const bulk = root.querySelector('#catalogueBulkCategory');
    bulk.replaceChildren(new Option('Choose…', ''));
    state.categories.forEach((category) => bulk.append(new Option(category.name, category.id)));
  }

  function renderTaxonomyManagement() {
    for (const [type, selector, items] of [
      ['categories', '#catalogueManagedCategories', state.categories],
      ['collections', '#catalogueManagedCollections', state.collections]
    ]) {
      const container = root.querySelector(selector);
      container.replaceChildren();
      if (!items.length) {
        container.append(node('p', 'catalogue-muted', `No ${type} yet.`));
        continue;
      }
      items.forEach((item) => {
        const row = node('div', 'catalogue-taxonomy-item');
        const details = node('div');
        details.append(node('strong', '', item.name));
        details.append(node('small', '', `${item.slug} · order ${item.display_order}`));
        row.append(details);
        const actions = node('div', 'catalogue-taxonomy-item-actions');
        const edit = actionButton('Edit', 'edit', item.id);
        edit.dataset.taxonomyType = type;
        const archive = actionButton('Archive', 'archive', item.id, 'catalogue-button--danger');
        archive.dataset.taxonomyType = type;
        actions.append(edit, archive);
        row.append(actions);
        container.append(row);
      });
    }
  }

  function resetTaxonomyForm(type = 'categories') {
    state.taxonomyEditing = null;
    root.querySelector('#catalogueTaxonomyForm').reset();
    root.querySelector('#catalogueTaxonomyType').value = type;
    root.querySelector('#catalogueTaxonomyType').disabled = false;
    root.querySelector('#catalogueTaxonomySlug').dataset.manuallyEdited = 'false';
    root.querySelector('#catalogueTaxonomyOrder').value = '0';
    root.querySelector('#catalogueTaxonomyEditorTitle').textContent =
      `Create ${type === 'categories' ? 'category' : 'collection'}`;
    root.querySelector('#catalogueTaxonomySave').textContent =
      `Create ${type === 'categories' ? 'category' : 'collection'}`;
    root.querySelector('#catalogueTaxonomyStatus').textContent = '';
  }

  function editTaxonomyItem(type, item) {
    state.taxonomyEditing = { type, id: item.id };
    root.querySelector('#catalogueTaxonomyType').value = type;
    root.querySelector('#catalogueTaxonomyType').disabled = true;
    root.querySelector('#catalogueTaxonomyName').value = item.name;
    root.querySelector('#catalogueTaxonomySlug').value = item.slug;
    root.querySelector('#catalogueTaxonomySlug').dataset.manuallyEdited = 'true';
    root.querySelector('#catalogueTaxonomyDescription').value = item.description || '';
    root.querySelector('#catalogueTaxonomyOrder').value = String(item.display_order || 0);
    root.querySelector('#catalogueTaxonomyEditorTitle').textContent =
      `Edit ${type === 'categories' ? 'category' : 'collection'}`;
    root.querySelector('#catalogueTaxonomySave').textContent = 'Save changes';
    root.querySelector('#catalogueTaxonomyName').focus();
  }

  function setTaxonomyStatus(message, kind = '') {
    const status = root.querySelector('#catalogueTaxonomyStatus');
    status.textContent = message;
    status.dataset.kind = kind;
  }

  async function openTaxonomyManager() {
    try {
      await loadTaxonomy();
      renderTaxonomyManagement();
      resetTaxonomyForm();
      const dialog = root.querySelector('#catalogueTaxonomyDialog');
      dialog.showModal();
      dialog.querySelector('.catalogue-dialog-content').scrollTop = 0;
    } catch (error) {
      setStatus(error.message, 'error');
    }
  }

  async function loadTaxonomy() {
    const authSequence = state.authSequence;
    const result = await request('/api/admin/products/taxonomy');
    if (authSequence !== state.authSequence || !state.authenticated) return;
    state.categories = result.categories || [];
    state.collections = result.collections || [];
    renderTaxonomy();
  }

  async function loadMedia() {
    if (!state.authenticated) return;
    const authSequence = state.authSequence;
    try {
      const result = await request('/api/admin/media?page=1&limit=50&status=all');
      if (authSequence !== state.authSequence || !state.authenticated) return;
      state.assets = result.items || [];
      state.mediaError = '';
    } catch (error) {
      if (authSequence !== state.authSequence || !state.authenticated) return;
      state.assets = [];
      state.mediaError = error.message;
      console.warn('Product image picker could not load media assets.', error);
    }
  }

  async function loadProducts() {
    if (!state.authenticated || !state.canRead) return;
    const requestSequence = ++state.listRequestSequence;
    setStatus('Loading products…');
    try {
      const result = await request(`/api/admin/products?${queryString(currentFilters())}`);
      if (requestSequence !== state.listRequestSequence) return;
      state.products = result.items || [];
      state.total = result.meta?.total || 0;
      state.page = result.meta?.page || state.page;
      state.selectedIds.clear();
      renderProducts();
      setStatus(`${state.total} product${state.total === 1 ? '' : 's'} found.`);
    } catch (error) {
      if (requestSequence !== state.listRequestSequence) return;
      root.querySelector('#catalogueRows').replaceChildren(
        emptyRow('Products could not be loaded. Check the Development database migration and your permissions.')
      );
      setStatus(error.message, 'error');
    }
  }

  function emptyRow(message) {
    const row = node('tr');
    const cell = node('td', 'catalogue-empty', message);
    cell.colSpan = 11;
    row.append(cell);
    return row;
  }

  function productPriceRange(product) {
    const amounts = (product.variants || [])
      .filter((variant) => variant.is_active && Number.isSafeInteger(Number(variant.priceMinor)))
      .map((variant) => Number(variant.priceMinor));
    if (!amounts.length) return 'Not priced';
    const low = Math.min(...amounts);
    const high = Math.max(...amounts);
    return low === high ? formatMoney(low) : `${formatMoney(low)} – ${formatMoney(high)}`;
  }

  function addCell(row, key, content) {
    const cell = node('td');
    if (key) {
      cell.dataset.column = key;
      cell.hidden = !state.columns.has(key);
    }
    if (content instanceof Node) cell.append(content);
    else cell.textContent = content;
    row.append(cell);
    return cell;
  }

  function actionButton(label, action, productId, className = '') {
    const button = node('button', className, label);
    button.type = 'button';
    button.dataset.productAction = action;
    button.dataset.productId = productId;
    return button;
  }

  function renderProducts() {
    const rows = root.querySelector('#catalogueRows');
    rows.replaceChildren();
    if (!state.products.length) {
      rows.append(emptyRow('No products match these filters. Create a product or adjust the search.'));
    }
    state.products.forEach((product) => {
      const row = node('tr');
      const selectCell = node('td');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = state.selectedIds.has(product.id);
      checkbox.setAttribute('aria-label', `Select ${product.name}`);
      checkbox.dataset.productSelect = product.id;
      selectCell.append(checkbox);
      row.append(selectCell);

      const imageCell = node('td');
      const imageUrl = product.media?.[0]?.image_url;
      if (imageUrl) {
        const image = node('img', 'catalogue-thumbnail');
        image.src = imageUrl;
        image.alt = product.media[0].image_alt || '';
        image.loading = 'lazy';
        image.referrerPolicy = 'no-referrer';
        imageCell.append(image);
      } else {
        imageCell.append(node('span', 'catalogue-thumbnail-placeholder', '—'));
      }
      row.append(imageCell);

      const identity = node('div', 'catalogue-product-name');
      identity.append(node('strong', '', product.name));
      identity.append(node('small', '', product.slug));
      addCell(row, '', identity);
      const skus = (product.variants || []).map((variant) => variant.sku).slice(0, 3).join(', ');
      addCell(row, 'sku', skus || '—');
      addCell(row, 'categories', (product.categories || []).map((category) => category.name).join(', ') || 'Uncategorized');
      addCell(row, 'variants', String((product.variants || []).filter((variant) => variant.is_active).length));
      addCell(row, 'price', productPriceRange(product));
      const stock = node('span', 'catalogue-muted', '—');
      stock.title = 'Inventory movements and stock totals are introduced in Stage 6.';
      addCell(row, 'stock', stock);
      const status = node('span', 'catalogue-pill', product.status);
      status.dataset.status = product.status;
      addCell(row, 'status', status);
      addCell(row, 'updated', product.updated_at
        ? new Date(product.updated_at).toLocaleDateString()
        : '—');
      const actions = node('div', 'catalogue-row-actions');
      if (state.canWrite) {
        if (product.status === 'archived') {
          actions.append(actionButton('Duplicate', 'duplicate', product.id));
        } else {
          actions.append(actionButton('Edit', 'edit', product.id));
          actions.append(actionButton('Duplicate', 'duplicate', product.id));
          if (product.status !== 'published') {
            actions.append(actionButton('Quick publish', 'publish', product.id));
          } else {
            actions.append(actionButton('Set draft', 'draft', product.id));
          }
          actions.append(actionButton('Archive', 'archive', product.id, 'catalogue-button--danger'));
        }
      } else {
        actions.append(node('span', 'catalogue-muted', 'Read only'));
      }
      addCell(row, '', actions);
      rows.append(row);
    });
    root.querySelector('#catalogueSelectAll').checked = false;
    updateBulkToolbar();
    applyColumns();
    const pages = Math.max(1, Math.ceil(state.total / 25));
    root.querySelector('#cataloguePageStatus').textContent = `Page ${state.page} of ${pages}`;
    root.querySelector('#cataloguePrevious').disabled = state.page <= 1;
    root.querySelector('#catalogueNext').disabled = state.page >= pages;
  }

  function updateBulkToolbar() {
    const toolbar = root.querySelector('#catalogueBulkToolbar');
    toolbar.hidden = state.selectedIds.size === 0;
    root.querySelector('#catalogueSelectedCount').textContent =
      `${state.selectedIds.size} selected on this page`;
  }

  function checkedIds(container) {
    return [...container.querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value);
  }

  function renderCheckList(container, items, selectedIds, name) {
    container.replaceChildren();
    if (!items.length) {
      container.append(node('span', 'catalogue-muted', `No ${name} are configured.`));
      return;
    }
    items.forEach((item) => {
      const label = node('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = item.id;
      checkbox.checked = selectedIds.includes(item.id);
      label.append(checkbox, document.createTextNode(item.name));
      container.append(label);
    });
  }

  function productAxes(product) {
    const variants = product?.variants || [];
    const names = [...new Set(variants.flatMap((variant) =>
      Object.keys(variant.attributes || {})))].slice(0, 2);
    return names.map((name) => ({
      name,
      values: [...new Set(variants.map((variant) => variant.attributes?.[name]).filter(Boolean))]
    }));
  }

  function openEditor(product = null, duplicate = false) {
    state.editorProduct = product ? structuredClone(product) : null;
    if (duplicate && state.editorProduct) {
      const source = state.editorProduct;
      const suffix = Date.now().toString(36).slice(-5);
      source.name = `Copy of ${source.name}`;
      source.slug = `${slugify(source.name).slice(0, 105)}-${suffix}`;
      source.status = 'draft';
      source.scheduled_at = null;
      source.id = undefined;
      source.variants = source.variants.map((variant, index) => ({
        ...variant,
        id: undefined,
        sku: `${slugify(source.slug).toUpperCase().slice(0, 48)}-${index + 1}`,
        barcode: '',
        is_active: true
      }));
    }
    const current = state.editorProduct || {
      name: '',
      slug: '',
      description: '',
      status: 'draft',
      variants: [],
      categories: [],
      collections: [],
      media: []
    };
    state.editorVariants = (current.variants || []).map((variant) => ({
      id: variant.id,
      sku: variant.sku,
      barcode: variant.barcode || '',
      isActive: variant.is_active !== false,
      attributes: variant.attributes || {},
      imageAssetId: variant.image_asset_id || null,
      priceMinor: variant.priceMinor
    }));

    root.querySelector('#catalogueEditorTitle').textContent = current.id
      ? 'Edit product' : duplicate ? 'Duplicate product' : 'New product';
    root.querySelector('#catalogueName').value = current.name || '';
    root.querySelector('#catalogueSlug').value = current.slug || '';
    root.querySelector('#catalogueSlug').dataset.manuallyEdited = 'false';
    root.querySelector('#catalogueDescription').value = current.description || '';
    root.querySelector('#catalogueLifecycle').value = current.status || 'draft';
    const scheduledAt = current.scheduled_at
      ? new Date(current.scheduled_at).toISOString().slice(0, 16)
      : '';
    root.querySelector('#catalogueScheduledAt').value = scheduledAt;
    toggleScheduleField();
    const axes = productAxes(current);
    const code = current.variants?.[0]?.sku?.split('-')[0] || slugify(current.name).slice(0, 16).toUpperCase();
    root.querySelector('#catalogueProductCode').value = code || 'RAFA';
    root.querySelector('#catalogueAxisOneName').value = axes[0]?.name || 'Color';
    root.querySelector('#catalogueAxisOneValues').value = axes[0]?.values.join(', ') || '';
    root.querySelector('#catalogueAxisTwoName').value = axes[1]?.name || 'Size';
    root.querySelector('#catalogueAxisTwoValues').value = axes[1]?.values.join(', ') || '';
    renderCheckList(
      root.querySelector('#catalogueCategoryChecks'),
      state.categories,
      (current.categories || []).map((category) => category.id),
      'categories'
    );
    renderCheckList(
      root.querySelector('#catalogueCollectionChecks'),
      state.collections,
      (current.collections || []).map((collection) => collection.id),
      'collections'
    );
    const mediaSelect = root.querySelector('#catalogueMediaAssets');
    mediaSelect.replaceChildren(...state.assets.map((asset) =>
      new Option(`${asset.original_name} · ${asset.alt_text || 'No alt text'}`, asset.id)));
    const selectedMediaIds = (current.media || []).map((media) => media.asset_id);
    [...mediaSelect.options].forEach((option) => { option.selected = selectedMediaIds.includes(option.value); });
    root.querySelectorAll('.catalogue-price-column').forEach((element) => {
      element.hidden = !state.canManagePrices;
    });
    const priceNote = state.canManagePrices
      ? 'Price edits are audited and require price permission.'
      : 'Prices are read-only for your role.';
    root.querySelector('#catalogueFormStatus').textContent = state.mediaError
      ? `${priceNote} The image library could not be loaded: ${state.mediaError}`
      : priceNote;
    renderVariantRows();
    const dialog = root.querySelector('#catalogueEditorDialog');
    dialog.showModal();
    dialog.querySelector('.catalogue-dialog-content').scrollTop = 0;
  }

  function renderVariantRows() {
    const body = root.querySelector('#catalogueVariantRows');
    body.replaceChildren();
    if (!state.editorVariants.length) {
      const row = node('tr');
      const cell = node('td', 'catalogue-empty', 'Generate variants to begin.');
      cell.colSpan = 6;
      row.append(cell);
      body.append(row);
      return;
    }
    state.editorVariants.forEach((variant, index) => {
      const row = node('tr');
      const options = Object.entries(variant.attributes || {})
        .map(([name, value]) => `${name}: ${value}`).join(' · ');
      row.append(node('td', '', options || 'Standard'));
      row.append(inputCell('sku', variant.sku, index, 'text', 64));
      row.append(inputCell('barcode', variant.barcode || '', index, 'text', 64));
      const activeCell = node('td');
      const imageCell = node('td');
      const imageSelect = document.createElement('select');
      imageSelect.setAttribute('aria-label', `Image for variant ${variant.sku}`);
      imageSelect.dataset.variantField = 'imageAssetId';
      imageSelect.dataset.variantIndex = String(index);
      imageSelect.append(new Option('No image', ''));
      state.assets.forEach((asset) =>
        imageSelect.append(new Option(asset.original_name, asset.id)));
      imageSelect.value = variant.imageAssetId || '';
      imageCell.append(imageSelect);
      row.append(imageCell);
      const active = document.createElement('input');
      active.type = 'checkbox';
      active.checked = variant.isActive;
      active.dataset.variantField = 'isActive';
      active.dataset.variantIndex = String(index);
      active.setAttribute('aria-label', `Enable ${variant.sku}`);
      activeCell.append(active);
      row.append(activeCell);
      const priceCell = node('td');
      priceCell.className = 'catalogue-price-column';
      priceCell.hidden = !state.canManagePrices;
      if (state.canManagePrices) {
        const priceInput = document.createElement('input');
        priceInput.type = 'number';
        priceInput.min = '0';
        priceInput.step = '0.01';
        priceInput.inputMode = 'decimal';
        priceInput.value = variant.priceMinor === undefined
          ? '' : (Number(variant.priceMinor) / 100).toFixed(2);
        priceInput.dataset.variantField = 'priceMinor';
        priceInput.dataset.variantIndex = String(index);
        priceInput.setAttribute('aria-label', `Price in Kenyan shillings for ${variant.sku}`);
        priceCell.append(priceInput);
      } else {
        priceCell.textContent = variant.priceMinor === undefined
          ? 'Managed by price-permission role' : formatMoney(variant.priceMinor);
      }
      row.append(priceCell);
      body.append(row);
    });
  }

  function inputCell(field, value, index, type, maxLength) {
    const cell = node('td');
    const input = document.createElement('input');
    input.type = type;
    input.value = value || '';
    input.maxLength = maxLength;
    input.required = field === 'sku';
    input.dataset.variantField = field;
    input.dataset.variantIndex = String(index);
    input.setAttribute('aria-label', `${field === 'sku' ? 'SKU' : 'Barcode'} for variant ${index + 1}`);
    cell.append(input);
    return cell;
  }

  function toggleScheduleField() {
    const scheduled = root.querySelector('#catalogueLifecycle').value === 'scheduled';
    root.querySelector('#catalogueScheduleField').hidden = !scheduled;
    root.querySelector('#catalogueScheduledAt').required = scheduled;
  }

  function editorPayload() {
    const current = state.editorProduct || {};
    const status = root.querySelector('#catalogueLifecycle').value;
    const scheduledValue = root.querySelector('#catalogueScheduledAt').value;
    return {
      ...(current.id ? { id: current.id } : {}),
      name: root.querySelector('#catalogueName').value.trim(),
      slug: root.querySelector('#catalogueSlug').value.trim(),
      description: root.querySelector('#catalogueDescription').value.trim(),
      status,
      scheduledAt: status === 'scheduled' && scheduledValue
        ? new Date(scheduledValue).toISOString() : null,
      categoryIds: checkedIds(root.querySelector('#catalogueCategoryChecks')),
      collectionIds: checkedIds(root.querySelector('#catalogueCollectionChecks')),
      variants: state.editorVariants.map((variant) => {
        const result = {
          ...(variant.id ? { id: variant.id } : {}),
          sku: variant.sku.trim(),
          barcode: variant.barcode.trim(),
          isActive: variant.isActive,
          attributes: variant.attributes,
          imageAssetId: variant.imageAssetId || null
        };
        if (state.canManagePrices && variant.priceMinor !== undefined &&
            variant.priceMinor !== '') {
          result.priceMinor = Number(variant.priceMinor);
        }
        return result;
      }),
      media: [...root.querySelector('#catalogueMediaAssets').selectedOptions]
        .map((option, position) => {
          const asset = state.assets.find((item) => item.id === option.value);
          return {
            assetId: option.value,
            variantId: null,
            position,
            altText: asset?.alt_text || ''
          };
        })
    };
  }

  async function saveEditor(event) {
    event.preventDefault();
    const form = root.querySelector('#catalogueEditorForm');
    if (!form.reportValidity()) return;
    const button = root.querySelector('#catalogueSaveProduct');
    button.disabled = true;
    setFormStatus('Saving…');
    const payload = editorPayload();
    try {
      const path = payload.id ? `/api/admin/products/${payload.id}` : '/api/admin/products';
      const result = await request(path, {
        method: payload.id ? 'PUT' : 'POST',
        body: JSON.stringify(payload)
      });
      root.querySelector('#catalogueEditorDialog').close();
      setStatus(`${result.item.name} saved.`, 'success');
      await loadProducts();
    } catch (error) {
      setFormStatus(`${error.message} Product changes were not saved.`, 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function saveTaxonomy(event) {
    event.preventDefault();
    const form = root.querySelector('#catalogueTaxonomyForm');
    if (!form.reportValidity()) return;
    const type = root.querySelector('#catalogueTaxonomyType').value;
    const payload = {
      type,
      name: root.querySelector('#catalogueTaxonomyName').value.trim(),
      slug: root.querySelector('#catalogueTaxonomySlug').value.trim(),
      description: root.querySelector('#catalogueTaxonomyDescription').value.trim(),
      displayOrder: Number(root.querySelector('#catalogueTaxonomyOrder').value)
    };
    const editing = state.taxonomyEditing;
    const path = editing
      ? `/api/admin/products/taxonomy/${editing.id}`
      : '/api/admin/products/taxonomy';
    setTaxonomyStatus('Saving…');
    const button = root.querySelector('#catalogueTaxonomySave');
    button.disabled = true;
    try {
      const result = await request(path, {
        method: editing ? 'PUT' : 'POST',
        body: JSON.stringify(payload)
      });
      await loadTaxonomy();
      renderTaxonomyManagement();
      resetTaxonomyForm(type);
      setTaxonomyStatus(
        `${result.item.name} ${editing ? 'updated' : 'created'}.`,
        'success'
      );
      await loadProducts();
    } catch (error) {
      setTaxonomyStatus(`${error.message} No taxonomy changes were saved.`, 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function archiveTaxonomy(type, id) {
    const items = type === 'categories' ? state.categories : state.collections;
    const item = items.find((entry) => entry.id === id);
    if (!item || !window.confirm(`Archive “${item.name}”? It will no longer be available for product assignments.`)) {
      return;
    }
    try {
      await request(`/api/admin/products/taxonomy/${type}/${id}`, { method: 'DELETE' });
      await loadTaxonomy();
      renderTaxonomyManagement();
      if (state.taxonomyEditing?.id === id) resetTaxonomyForm(type);
      await loadProducts();
      setTaxonomyStatus(`${item.name} archived.`, 'success');
    } catch (error) {
      setTaxonomyStatus(error.message, 'error');
    }
  }

  function setFormStatus(message, kind = '') {
    const status = root.querySelector('#catalogueFormStatus');
    status.textContent = message;
    status.dataset.kind = kind;
  }

  function valuesFromInput(selector) {
    return root.querySelector(selector).value.split(',')
      .map((value) => value.trim()).filter(Boolean);
  }

  async function generateVariants() {
    const axes = [
      {
        name: root.querySelector('#catalogueAxisOneName').value.trim(),
        values: valuesFromInput('#catalogueAxisOneValues')
      },
      {
        name: root.querySelector('#catalogueAxisTwoName').value.trim(),
        values: valuesFromInput('#catalogueAxisTwoValues')
      }
    ].filter((axis) => axis.name && axis.values.length);
    try {
      const result = await request('/api/admin/products/variant-preview', {
        method: 'POST',
        body: JSON.stringify({
          productCode: root.querySelector('#catalogueProductCode').value,
          skuPattern: root.querySelector('#catalogueSkuPattern').value,
          axes
        })
      });
      const existing = new Map(state.editorVariants.map((variant) => [
        JSON.stringify(Object.fromEntries(Object.entries(variant.attributes).sort())),
        variant
      ]));
      state.editorVariants = result.items.map((generated) => {
        const previous = existing.get(JSON.stringify(Object.fromEntries(
          Object.entries(generated.attributes).sort()
        )));
        return previous ? { ...generated, ...previous, attributes: generated.attributes } : generated;
      });
      renderVariantRows();
      setFormStatus(`${state.editorVariants.length} variants generated. Review SKUs and prices before saving.`);
    } catch (error) {
      setFormStatus(error.message, 'error');
    }
  }

  function toPayload(product, changes = {}) {
    const payload = {
      name: product.name,
      slug: product.slug,
      description: product.description || '',
      status: product.status,
      scheduledAt: product.scheduled_at || null,
      categoryIds: (product.categories || []).map((category) => category.id),
      collectionIds: (product.collections || []).map((collection) => collection.id),
      variants: (product.variants || []).map((variant) => ({
        id: variant.id,
        sku: variant.sku,
        barcode: variant.barcode || '',
        isActive: variant.is_active !== false,
        attributes: variant.attributes || {},
        imageAssetId: variant.image_asset_id || null,
        ...(state.canManagePrices && variant.priceMinor !== undefined
          ? { priceMinor: Number(variant.priceMinor) }
          : {})
      })),
      media: (product.media || []).map((media, position) => ({
        assetId: media.asset_id,
        variantId: media.variant_id || null,
        position: media.position ?? position,
        altText: media.alt_text || ''
      })),
      ...changes
    };
    return payload;
  }

  async function saveProduct(product, changes) {
    const payload = toPayload(product, changes);
    const result = await request(`/api/admin/products/${product.id}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    return result.item;
  }

  async function handleProductAction(action, id) {
    const product = state.products.find((item) => item.id === id);
    if (!product) return;
    try {
      if (action === 'edit') {
        if (state.assets.length === 0) await loadMedia();
        openEditor(product);
        return;
      }
      if (action === 'duplicate') {
        if (state.assets.length === 0) await loadMedia();
        openEditor(product, true);
        return;
      }
      if (action === 'archive') {
        if (!window.confirm(`Archive “${product.name}”? It will remain in product history but disappear from the public catalogue.`)) return;
        await request(`/api/admin/products/${id}`, { method: 'DELETE' });
        setStatus(`${product.name} archived.`, 'success');
      } else if (action === 'publish') {
        await saveProduct(product, { status: 'published', scheduledAt: null });
        setStatus(`${product.name} published.`, 'success');
      } else if (action === 'draft') {
        await saveProduct(product, { status: 'draft', scheduledAt: null });
        setStatus(`${product.name} moved to draft.`, 'success');
      }
      await loadProducts();
    } catch (error) {
      setStatus(error.message, 'error');
    }
  }

  function csvCell(value) {
    let text = String(value ?? '');
    if (/^[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  function exportCurrentPage() {
    const headings = ['Name', 'Slug', 'SKUs', 'Categories', 'Variants', 'Price range', 'Status'];
    const lines = [headings.map(csvCell).join(',')];
    state.products.forEach((product) => lines.push([
      product.name,
      product.slug,
      (product.variants || []).map((variant) => variant.sku).join('; '),
      (product.categories || []).map((category) => category.name).join('; '),
      (product.variants || []).filter((variant) => variant.is_active).length,
      productPriceRange(product),
      product.status
    ].map(csvCell).join(',')));
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `rafa-products-page-${state.page}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 0);
    setStatus(`Exported ${state.products.length} products from this page.`, 'success');
  }

  async function applyBulkAction() {
    const ids = [...state.selectedIds];
    const action = root.querySelector('#catalogueBulkAction').value;
    if (!ids.length || !action) return setStatus('Select products and a bulk action first.', 'error');
    if (action === 'price' && !state.canManagePrices) {
      return setStatus('Bulk price adjustment requires apparel price permission.', 'error');
    }
    if (action === 'category' && !root.querySelector('#catalogueBulkCategory').value) {
      return setStatus('Choose a category before assigning it.', 'error');
    }
    const products = state.products.filter((product) => ids.includes(product.id));
    const failures = [];
    let succeeded = 0;
    for (const product of products) {
      try {
        if (action === 'archive') {
          await request(`/api/admin/products/${product.id}`, { method: 'DELETE' });
        } else if (action === 'publish') {
          await saveProduct(product, { status: 'published', scheduledAt: null });
        } else if (action === 'category') {
          const categoryId = root.querySelector('#catalogueBulkCategory').value;
          const categoryIds = new Set((product.categories || []).map((category) => category.id));
          categoryIds.add(categoryId);
          await saveProduct(product, { categoryIds: [...categoryIds] });
        } else if (action === 'price') {
          const percent = Number(root.querySelector('#catalogueBulkPercent').value);
          if (!Number.isFinite(percent) || percent < -100 || percent > 1000) {
            throw new Error('Enter a price adjustment from -100% to 1000%.');
          }
          const variants = product.variants.map((variant) => ({
            ...variant,
            priceMinor: Math.max(0, Math.round(Number(variant.priceMinor || 0) * (1 + percent / 100)))
          }));
          await saveProduct(product, { variants: toPayload(product).variants.map((variant) => {
            const adjusted = variants.find((item) => item.id === variant.id);
            return { ...variant, priceMinor: adjusted?.priceMinor ?? variant.priceMinor };
          }) });
        }
        succeeded += 1;
      } catch (error) {
        failures.push(`${product.name}: ${error.message}`);
      }
    }
    state.selectedIds.clear();
    await loadProducts();
    setStatus(
      failures.length
        ? `${succeeded} products updated; ${failures.length} failed. ${failures.join(' ')}`
        : `${succeeded} products updated.`,
      failures.length ? 'error' : 'success'
    );
  }

  function bindEvents() {
    root.querySelector('.catalogue-tabs').addEventListener('click', (event) => {
      const tab = event.target.closest('[data-catalogue-tab]');
      if (tab && !tab.hidden) setCatalogueTab(tab.dataset.catalogueTab);
    });
    const search = root.querySelector('#catalogueSearch');
    let searchTimer;
    search.addEventListener('input', () => {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        state.page = 1;
        loadProducts();
      }, 250);
    });
    ['#catalogueStatusFilter', '#catalogueCategoryFilter', '#catalogueSort', '#catalogueOrder']
      .forEach((selector) => root.querySelector(selector).addEventListener('change', () => {
        state.page = 1;
        loadProducts();
      }));
    root.querySelector('#catalogueRefresh').addEventListener('click', () => {
      loadTaxonomy().then(loadProducts).catch((error) => setStatus(error.message, 'error'));
    });
    root.querySelector('#catalogueManageTaxonomy').addEventListener('click', openTaxonomyManager);
    root.querySelector('#catalogueTaxonomyClose').addEventListener('click', () =>
      root.querySelector('#catalogueTaxonomyDialog').close());
    root.querySelector('#catalogueTaxonomyNew').addEventListener('click', () =>
      resetTaxonomyForm(root.querySelector('#catalogueTaxonomyType').value));
    root.querySelector('#catalogueTaxonomyType').addEventListener('change', (event) =>
      resetTaxonomyForm(event.currentTarget.value));
    root.querySelector('#catalogueTaxonomyName').addEventListener('input', (event) => {
      const slug = root.querySelector('#catalogueTaxonomySlug');
      if (slug.dataset.manuallyEdited !== 'true') slug.value = slugify(event.currentTarget.value);
    });
    root.querySelector('#catalogueTaxonomySlug').addEventListener('input', (event) => {
      event.currentTarget.dataset.manuallyEdited = 'true';
    });
    root.querySelector('#catalogueTaxonomyForm').addEventListener('submit', saveTaxonomy);
    ['#catalogueManagedCategories', '#catalogueManagedCollections'].forEach((selector) => {
      root.querySelector(selector).addEventListener('click', (event) => {
        const button = event.target.closest('[data-product-action]');
        if (!button) return;
        if (button.dataset.productAction === 'edit') {
          const items = button.dataset.taxonomyType === 'categories'
            ? state.categories : state.collections;
          const item = items.find((entry) => entry.id === button.dataset.productId);
          if (item) editTaxonomyItem(button.dataset.taxonomyType, item);
        }
        if (button.dataset.productAction === 'archive') {
          archiveTaxonomy(button.dataset.taxonomyType, button.dataset.productId);
        }
      });
    });
    root.querySelector('#catalogueNew').addEventListener('click', async () => {
      if (state.assets.length === 0) await loadMedia();
      openEditor();
    });
    root.querySelector('#catalogueExport').addEventListener('click', exportCurrentPage);
    root.querySelector('#cataloguePrevious').addEventListener('click', () => {
      if (state.page > 1) {
        state.page -= 1;
        loadProducts();
      }
    });
    root.querySelector('#catalogueNext').addEventListener('click', () => {
      if (state.page < Math.ceil(state.total / 25)) {
        state.page += 1;
        loadProducts();
      }
    });
    root.querySelector('#catalogueSelectAll').addEventListener('change', (event) => {
      state.products.forEach((product) => {
        if (event.currentTarget.checked) state.selectedIds.add(product.id);
        else state.selectedIds.delete(product.id);
      });
      renderProducts();
    });
    root.querySelector('#catalogueRows').addEventListener('change', (event) => {
      const checkbox = event.target.closest('[data-product-select]');
      if (!checkbox) return;
      if (checkbox.checked) state.selectedIds.add(checkbox.dataset.productSelect);
      else state.selectedIds.delete(checkbox.dataset.productSelect);
      updateBulkToolbar();
    });
    root.querySelector('#catalogueRows').addEventListener('click', (event) => {
      const button = event.target.closest('[data-product-action]');
      if (button) handleProductAction(button.dataset.productAction, button.dataset.productId);
    });
    root.querySelector('#catalogueBulkAction').addEventListener('change', (event) => {
      root.querySelector('#catalogueBulkCategoryField').hidden = event.currentTarget.value !== 'category';
      root.querySelector('#catalogueBulkPercentField').hidden = event.currentTarget.value !== 'price';
    });
    root.querySelector('#catalogueApplyBulk').addEventListener('click', applyBulkAction);
    root.querySelector('#catalogueColumnOptions').addEventListener('change', (event) => {
      const checkbox = event.target.closest('[data-catalogue-column]');
      if (!checkbox) return;
      if (checkbox.checked) state.columns.add(checkbox.dataset.catalogueColumn);
      else state.columns.delete(checkbox.dataset.catalogueColumn);
      applyColumns();
    });
    root.querySelector('#catalogueSaveFilter').addEventListener('click', () => {
      const name = root.querySelector('#catalogueFilterName').value.trim();
      if (!name) return setStatus('Enter a name for this saved filter.', 'error');
      state.savedFilters = state.savedFilters.filter((filter) => filter.name !== name);
      state.savedFilters.push({ name, filters: currentFilters() });
      state.savedFilters = state.savedFilters.slice(-20);
      try {
        window.localStorage.setItem('rafa-apparel-catalogue-filters', JSON.stringify(state.savedFilters));
      } catch (error) {
        return setStatus(`Could not save filter in this browser: ${error.message}`, 'error');
      }
      renderSavedFilterOptions();
      setStatus(`Saved filter “${name}”.`, 'success');
    });
    root.querySelector('#catalogueLoadFilter').addEventListener('click', () => {
      const filter = state.savedFilters[Number(root.querySelector('#catalogueSavedFilters').value)];
      if (!filter) return setStatus('Choose a saved filter first.', 'error');
      root.querySelector('#catalogueSearch').value = filter.filters.q || '';
      root.querySelector('#catalogueStatusFilter').value = filter.filters.status || 'all';
      root.querySelector('#catalogueCategoryFilter').value = filter.filters.categoryId || '';
      root.querySelector('#catalogueSort').value = filter.filters.sort || 'updated_at';
      root.querySelector('#catalogueOrder').value = filter.filters.order || 'desc';
      state.page = 1;
      loadProducts();
    });
    root.querySelector('#catalogueName').addEventListener('input', (event) => {
      const slug = root.querySelector('#catalogueSlug');
      if (slug.dataset.manuallyEdited !== 'true') slug.value = slugify(event.currentTarget.value);
    });
    root.querySelector('#catalogueSlug').addEventListener('input', (event) => {
      event.currentTarget.dataset.manuallyEdited = 'true';
    });
    root.querySelector('#catalogueLifecycle').addEventListener('change', toggleScheduleField);
    root.querySelector('#catalogueGenerateVariants').addEventListener('click', generateVariants);
    root.querySelector('#catalogueVariantRows').addEventListener('input', (event) => {
      const input = event.target.closest('[data-variant-field]');
      if (!input) return;
      const variant = state.editorVariants[Number(input.dataset.variantIndex)];
      if (variant) {
        if (input.dataset.variantField === 'priceMinor') {
          variant.priceMinor = input.value === ''
            ? '' : Math.round(Number(input.value) * 100);
        } else {
          variant[input.dataset.variantField] = input.value;
        }
      }
    });
    root.querySelector('#catalogueVariantRows').addEventListener('change', (event) => {
      const input = event.target.closest('[data-variant-field]');
      if (!input) return;
      const variant = state.editorVariants[Number(input.dataset.variantIndex)];
      if (!variant) return;
      if (input.dataset.variantField === 'isActive') variant.isActive = input.checked;
      if (input.dataset.variantField === 'imageAssetId') {
        variant.imageAssetId = input.value || null;
      }
    });
    root.querySelector('#catalogueEditorForm').addEventListener('submit', saveEditor);
    root.querySelector('#catalogueEditorClose').addEventListener('click', () =>
      root.querySelector('#catalogueEditorDialog').close());
    root.querySelector('#catalogueEditorCancel').addEventListener('click', () =>
      root.querySelector('#catalogueEditorDialog').close());
  }

  async function openCatalogue(event) {
    root.hidden = false;
    if (event?.detail?.search !== undefined) {
      root.querySelector('#catalogueSearch').value = event.detail.search;
    }
    if (!state.authenticated) {
      setStatus('Sign in with an account that has apparel catalogue access.');
      return;
    }
    if (!state.canRead) {
      if (state.canReadOrders) {
        setCatalogueTab('orders');
      } else if (state.canReadInventory) {
        setCatalogueTab('inventory');
      } else {
        setStatus('Your account does not have permission to read apparel products.', 'error');
      }
      return;
    }
    try {
      await Promise.all([loadTaxonomy(), loadMedia()]);
      await loadProducts();
    } catch (error) {
      setStatus(error.message, 'error');
    }
  }

  function setCatalogueTab(tabName) {
    const inventoryActive = tabName === 'inventory';
    const ordersActive = tabName === 'orders';
    const productsActive = !inventoryActive && !ordersActive;
    root.querySelectorAll('[data-catalogue-tab]').forEach((tab) => {
      const active = tab.dataset.catalogueTab === tabName;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-pressed', String(active));
    });
    root.querySelector('#catalogueTitle').textContent =
      inventoryActive ? 'Inventory' : ordersActive ? 'Orders' : 'Product catalogue';
    root.querySelector('#catalogueDescription').textContent = inventoryActive
      ? 'Track stock movements, adjust quantities, reconcile counts, and manage low-stock thresholds.'
      : ordersActive
        ? 'Create staff-entered orders, confirm offline payments, fulfil deliveries, and manage returns.'
        : 'Manage products, variants, SKUs, categories, collections, and publishing.';
    root.querySelector('#catalogueProductActions').hidden = !productsActive;
    root.querySelector('#catalogueStatus').hidden = !productsActive;
    root.querySelector('#catalogueProductsPanel').hidden = !productsActive;
    root.querySelector('#catalogueInventoryPanel').hidden = !inventoryActive;
    root.querySelector('#catalogueOrdersPanel').hidden = !ordersActive;
    if (inventoryActive) {
      window.dispatchEvent(new CustomEvent('rafa-apparel-inventory-opened'));
    }
    if (ordersActive) {
      window.dispatchEvent(new CustomEvent('rafa-apparel-orders-opened'));
    }
  }

  renderShell();
  state.savedFilters = readSavedFilters();
  state.columns = readColumns();
  renderSavedFilterOptions();
  applyColumns();
  window.addEventListener('rafa-admin-authenticated', (event) => {
    state.authSequence += 1;
    state.listRequestSequence += 1;
    const user = event.detail?.user;
    state.authenticated = Boolean(user);
    const permissions = new Set(user?.permissions || []);
    state.canRead = permissions.has('apparel.products.read');
    state.canWrite = permissions.has('apparel.products.write');
    state.canManagePrices = permissions.has('apparel.prices.write');
    state.canReadInventory = permissions.has('apparel.inventory.read');
    state.canReadOrders = permissions.has('apparel.orders.read') ||
      permissions.has('apparel.orders.write');
    state.canWriteOrders = permissions.has('apparel.orders.write');
    state.canManageReturns = permissions.has('apparel.returns.manage');
    root.querySelector('#catalogueNew').hidden = !state.canWrite;
    root.querySelector('#catalogueManageTaxonomy').hidden = !state.canWrite;
    root.querySelector('#catalogueInventoryTab').hidden = !state.canReadInventory;
    root.querySelector('#catalogueOrdersTab').hidden = !state.canReadOrders;
    if (!state.canReadOrders && !state.canReadInventory) setCatalogueTab('products');
  });
  window.addEventListener('rafa-product-catalog-opened', openCatalogue);
  window.addEventListener('rafa-product-catalog-search', (event) => {
    root.querySelector('#catalogueSearch').value = event.detail?.q || '';
    state.page = 1;
    loadProducts();
  });
  window.addEventListener('rafa-admin-signed-out', () => {
    state.authSequence += 1;
    state.listRequestSequence += 1;
    state.authenticated = false;
    state.canRead = false;
    state.canWrite = false;
    state.canManagePrices = false;
    state.canReadInventory = false;
    state.canReadOrders = false;
    state.canWriteOrders = false;
    state.canManageReturns = false;
    state.products = [];
    state.categories = [];
    state.collections = [];
    state.assets = [];
    state.mediaError = '';
    state.selectedIds.clear();
    root.querySelector('#catalogueRows').replaceChildren(emptyRow('Sign in to load products.'));
    root.querySelector('#catalogueMediaAssets').replaceChildren();
    root.querySelector('#catalogueEditorDialog').close();
    root.querySelector('#catalogueTaxonomyDialog').close();
    root.hidden = true;
    setCatalogueTab('products');
    root.querySelector('#catalogueNew').hidden = true;
    root.querySelector('#catalogueManageTaxonomy').hidden = true;
    root.querySelector('#catalogueInventoryTab').hidden = true;
    root.querySelector('#catalogueOrdersTab').hidden = true;
  });
})();
