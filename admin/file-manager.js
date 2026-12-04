(() => {
  const $ = (selector) => document.querySelector(selector);
  let maxFileBytes = 50 * 1024 * 1024;
  let maxBatchFiles = 20;
  let storageConfigured = false;
  const apiBase = (document.querySelector('meta[name="rafa-api-base"]')?.content.trim() ||
    (['localhost', '127.0.0.1'].includes(window.location.hostname)
      ? `${window.location.protocol}//${window.location.hostname}:3001`
      : '')).replace(/\/$/, '');
  const allowedTypes = new Set([
    'image/jpeg', 'image/png', 'image/webp', 'image/avif', 'application/pdf',
    'video/mp4', 'video/webm', 'text/plain', 'text/csv'
  ]);
  let isAuthenticated = false;
  let canManage = false;
  let isLoading = false;
  let hasLoaded = false;
  let folderId = null;
  let collectionId = null;
  let filter = 'all';
  let type = 'all';
  let sort = 'created_at';
  let order = 'desc';
  let page = 1;
  let total = 0;
  let query = '';
  let layout = 'grid';
  let assets = [];
  let folders = [];
  let collections = [];
  let editingCollectionId = null;
  let selectedIds = new Set();
  let activeAsset = null;
  let queue = [];
  let queueRunning = false;
  let searchTimer = null;
  let assetsRequestSequence = 0;

  function setStatus(element, message, state = '') {
    element.textContent = message;
    element.dataset.state = state;
  }

  async function request(path, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = new Headers(options.headers || {});
    if (options.body && !(options.body instanceof FormData)) {
      headers.set('Content-Type', 'application/json');
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      headers.set('X-Requested-With', 'XMLHttpRequest');
    }
    const response = await fetch(`${apiBase}${path}`, {
      ...options,
      headers,
      credentials: 'include',
      cache: 'no-store'
    });
    const result = response.status === 204 ? null : await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result?.message || result?.error || `Request failed (${response.status}).`);
      error.status = response.status;
      error.result = result;
      throw error;
    }
    return result;
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[character]));
  }

  function formatSize(value) {
    const bytes = Number(value) || 0;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Unknown date' :
      new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
  }

  function folderById(id) {
    return folders.find((folder) => folder.id === id);
  }

  function getFolderPath(id) {
    const path = [];
    let current = folderById(id);
    while (current) {
      path.unshift(current);
      current = folderById(current.parent_id);
    }
    return path;
  }

  function setActiveFolderButton() {
    document.querySelectorAll('[data-fm-filter], [data-fm-folder], [data-fm-collection]').forEach((button) => {
      const active = button.dataset.fmFilter
        ? !folderId && !collectionId && button.dataset.fmFilter === filter
        : button.dataset.fmFolder
          ? button.dataset.fmFolder === folderId
          : button.dataset.fmCollection === collectionId;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
  }

  function renderBreadcrumbs() {
    const breadcrumb = $('#fmBreadcrumbs');
    const path = getFolderPath(folderId);
    const activeCollection = collections.find((collection) => collection.id === collectionId);
    const rootLabel = activeCollection?.name ||
      (filter === 'recent' ? 'Recent' : filter === 'starred' ? 'Starred' : 'All assets');
    breadcrumb.replaceChildren();
    const root = document.createElement('button');
    root.type = 'button';
    root.textContent = 'File Manager';
    root.addEventListener('click', () => selectSystemFilter('all'));
    breadcrumb.append(root);
    path.forEach((folder, index) => {
      const separator = document.createElement('span');
      separator.textContent = '/';
      breadcrumb.append(separator);
      const name = document.createElement(index === path.length - 1 ? 'span' : 'button');
      name.textContent = folder.name;
      if (name.tagName === 'BUTTON') {
        name.type = 'button';
        name.addEventListener('click', () => selectFolder(folder.id));
      }
      breadcrumb.append(name);
    });
    if (!path.length) {
      const separator = document.createElement('span');
      separator.textContent = '/';
      const current = document.createElement('span');
      current.textContent = rootLabel;
      breadcrumb.append(separator, current);
    }
  }

  function renderFolders() {
    const list = $('#fmFolders');
    list.replaceChildren();
    const appendFolder = (parentId, depth) => {
      folders.filter((folder) => folder.parent_id === parentId).forEach((folder) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'fm-custom-folder';
        button.dataset.fmFolder = folder.id;
        button.style.paddingLeft = `calc(${8 + depth * 12} * var(--admin-display-px))`;
        button.setAttribute('aria-label', `${folder.name} folder`);
        button.innerHTML = `<span class="fm-folder-caret" aria-hidden="true">›</span><span aria-hidden="true">▰</span><span>${escapeHtml(folder.name)}</span>`;
        button.addEventListener('click', () => selectFolder(folder.id));
        list.append(button);
        appendFolder(folder.id, depth + 1);
      });
    };
    appendFolder(null, 0);
    fillFolderSelect($('#fmMoveFolder'), true);
    fillFolderSelect($('#fmAssetFolder'), true);
    fillFolderSelect($('#fmFolderParent'), false);
    fillCollectionSelect();
    setActiveFolderButton();
    renderBreadcrumbs();
  }

  function renderCollections() {
    const list = $('#fmCollections');
    list.replaceChildren();
    collections.forEach((collection) => {
      const row = document.createElement('div');
      row.className = 'fm-collection-row';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'fm-custom-folder';
      button.dataset.fmCollection = collection.id;
      button.textContent = `▧ ${collection.name}`;
      button.setAttribute('aria-label', `${collection.name} collection`);
      button.addEventListener('click', () => selectCollection(collection.id));
      row.append(button);
      if (canManage) {
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'fm-icon-button';
        edit.textContent = '···';
        edit.setAttribute('aria-label', `Manage ${collection.name} collection`);
        edit.addEventListener('click', () => openCollectionDialog(collection));
        row.append(edit);
      }
      list.append(row);
    });
    fillCollectionSelect();
    setActiveFolderButton();
  }

  function fillCollectionSelect() {
    const select = $('#fmTargetCollection');
    const previous = select.value;
    select.replaceChildren();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Choose collection';
    select.append(placeholder);
    collections.forEach((collection) => {
      const option = document.createElement('option');
      option.value = collection.id;
      option.textContent = collection.name;
      select.append(option);
    });
    if ([...select.options].some((option) => option.value === previous)) {
      select.value = previous;
    } else if (collectionId) {
      select.value = collectionId;
    }
  }

  function fillFolderSelect(select, includeRoot) {
    const previous = select.value;
    select.replaceChildren();
    if (includeRoot) {
      const root = document.createElement('option');
      root.value = '';
      root.textContent = 'All assets';
      select.append(root);
    }
    const append = (parentId, depth) => {
      folders.filter((folder) => folder.parent_id === parentId).forEach((folder) => {
        const option = document.createElement('option');
        option.value = folder.id;
        option.textContent = `${'— '.repeat(depth)}${folder.name}`;
        select.append(option);
        append(folder.id, depth + 1);
      });
    };
    append(null, 0);
    if ([...select.options].some((option) => option.value === previous)) {
      select.value = previous;
    }
  }

  function fileIcon(asset) {
    if (asset.content_type.startsWith('video/')) return '▶';
    if (asset.content_type === 'application/pdf') return 'PDF';
    if (asset.content_type.startsWith('text/')) return 'TXT';
    return '▧';
  }

  function renderAsset(asset) {
    const selected = selectedIds.has(asset.id);
    const preview = asset.content_type.startsWith('image/') && asset.thumbnail_url
      ? `<img src="${escapeHtml(asset.thumbnail_url)}" alt="${escapeHtml(asset.alt_text || asset.display_name)}" loading="lazy">`
      : `<span aria-hidden="true">${fileIcon(asset)}</span>`;
    const card = document.createElement('article');
    card.className = `fm-asset-card${selected ? ' selected' : ''}`;
    card.tabIndex = 0;
    card.setAttribute('aria-label', `${asset.display_name}, ${formatSize(asset.file_size_bytes)}`);
    card.innerHTML = `
      <input class="fm-card-check" type="checkbox" aria-label="Select ${escapeHtml(asset.display_name)}"${selected ? ' checked' : ''}>
      <div class="fm-card-preview">${preview}</div>
      ${asset.is_starred ? '<span class="fm-card-star" aria-label="Starred">★</span>' : ''}
      <div class="fm-card-copy">
        <strong title="${escapeHtml(asset.display_name)}">${escapeHtml(asset.display_name)}</strong>
        <span>${escapeHtml(formatSize(asset.file_size_bytes))} · ${escapeHtml(formatDate(asset.created_at))}</span>
        <span>${escapeHtml(asset.category || asset.file_extension.toUpperCase())}${asset.usage?.length ? ` · Used ${asset.usage.length}×` : ''}</span>
      </div>`;
    card.querySelector('.fm-card-check').addEventListener('click', (event) => {
      event.stopPropagation();
      toggleSelected(asset.id, event.currentTarget.checked);
    });
    card.addEventListener('click', (event) => {
      if (event.target.closest('input')) return;
      openDetails(asset);
    });
    card.addEventListener('keydown', (event) => {
      if (event.target !== card || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault();
      openDetails(asset);
    });
    return card;
  }

  function renderAssets() {
    const container = $('#fmAssets');
    container.replaceChildren();
    container.classList.toggle('is-list', layout === 'list');
    assets.forEach((asset) => container.append(renderAsset(asset)));
    $('#fmEmpty').hidden = isLoading || assets.length > 0;
    $('#fmPageSummary').textContent = total
      ? `${(page - 1) * 36 + 1}–${Math.min(page * 36, total)} of ${total} assets`
      : '0 assets';
    $('#fmPrevious').disabled = page <= 1;
    $('#fmNext').disabled = page * 36 >= total;
    renderBulkToolbar();
    setActiveFolderButton();
  }

  function renderBulkToolbar() {
    const toolbar = $('#fmBulkToolbar');
    toolbar.hidden = selectedIds.size === 0;
    $('#fmSelectedCount').textContent = `${selectedIds.size} selected`;
    [
      '#fmMoveFolder', '#fmMoveSelected', '#fmArchiveSelected',
      '#fmTargetCollection', '#fmAddSelectedToCollection', '#fmRemoveSelectedFromCollection'
    ].forEach((selector) => {
      $(selector).disabled = !canManage;
    });
    $('#fmRemoveSelectedFromCollection').hidden = !collectionId;
    $('#fmAddSelectedToCollection').disabled = !canManage || !$('#fmTargetCollection').value;
  }

  function setLoading(value) {
    isLoading = value;
    $('#fmLoading').hidden = !value;
    $('#fmAssets').hidden = value;
    if (value) $('#fmEmpty').hidden = true;
  }

  async function loadFolders() {
    const result = await request('/api/admin/file-manager/folders');
    folders = result.items || [];
    renderFolders();
  }

  async function loadCollections() {
    const result = await request('/api/admin/file-manager/collections');
    collections = result.items || [];
    if (collectionId && !collections.some((collection) => collection.id === collectionId)) {
      collectionId = null;
    }
    renderCollections();
    renderBreadcrumbs();
  }

  async function loadConfig() {
    const config = await request('/api/admin/file-manager/config');
    maxFileBytes = config.maxFileBytes;
    maxBatchFiles = config.maxUploadCount;
    storageConfigured = Boolean(config.storageConfigured);
    $('#fmChooseFiles').hidden = !canManage || !storageConfigured;
    $('#fmDropzone').hidden = !canManage || !storageConfigured;
    $('#fmUploadLimits').textContent = storageConfigured
      ? `or choose from your device · ${formatSize(maxFileBytes)} max per file · Up to ${maxBatchFiles} files per batch`
      : 'The private Supabase Storage bucket is unavailable; uploads are disabled.';
  }

  async function loadAssets() {
    if (!isAuthenticated) {
      setStatus($('#fmStatus'), 'Sign in with an administrator account to load the asset library.', 'error');
      return;
    }
    const requestSequence = ++assetsRequestSequence;
    setLoading(true);
    setStatus($('#fmStatus'), '');
    const params = new URLSearchParams({
      q: query,
      filter,
      type,
      page: String(page),
      limit: '36',
      sort,
      order
    });
    if (folderId) params.set('folderId', folderId);
    if (collectionId) params.set('collectionId', collectionId);
    const fromDate = $('#fmFromDate').value;
    const toDate = $('#fmToDate').value;
    const minSize = $('#fmMinSize').value;
    const maxSize = $('#fmMaxSize').value;
    if (fromDate) params.set('fromDate', fromDate);
    if (toDate) params.set('toDate', toDate);
    if (minSize !== '') params.set('minSizeMb', minSize);
    if (maxSize !== '') params.set('maxSizeMb', maxSize);
    try {
      const result = await request(`/api/admin/file-manager/assets?${params}`);
      if (requestSequence !== assetsRequestSequence) return;
      assets = result.items || [];
      total = result.total || 0;
      hasLoaded = true;
      renderAssets();
      if (activeAsset) {
        const refreshed = assets.find((asset) => asset.id === activeAsset.id);
        if (refreshed) openDetails(refreshed, false);
        else closeDetails();
      }
      if (!assets.length && !query && filter === 'all' && !folderId) {
        setStatus($('#fmStatus'), 'Your private asset library is ready. Upload a file or create a folder.');
      }
    } catch (error) {
      if (requestSequence !== assetsRequestSequence) return;
      console.error('Unable to load File Manager assets:', error);
      assets = [];
      total = 0;
      renderAssets();
      setStatus($('#fmStatus'), `${error.message} Check media access and try again.`, 'error');
    } finally {
      if (requestSequence === assetsRequestSequence) setLoading(false);
    }
  }

  function selectSystemFilter(nextFilter) {
    filter = nextFilter;
    folderId = null;
    collectionId = null;
    page = 1;
    selectedIds.clear();
    setActiveFolderButton();
    renderBreadcrumbs();
    loadAssets();
  }

  function selectFolder(id) {
    folderId = id;
    collectionId = null;
    filter = 'all';
    page = 1;
    selectedIds.clear();
    setActiveFolderButton();
    renderBreadcrumbs();
    loadAssets();
  }

  function selectCollection(id) {
    collectionId = id;
    folderId = null;
    filter = 'all';
    $('#fmTargetCollection').value = id;
    page = 1;
    selectedIds.clear();
    setActiveFolderButton();
    renderBreadcrumbs();
    loadAssets();
  }

  function toggleSelected(id, isSelected) {
    if (isSelected) selectedIds.add(id);
    else selectedIds.delete(id);
    renderAssets();
  }

  function entityLabel(typeName) {
    const labels = {
      product: 'Product',
      showcase_item: 'Website showcase item',
      showcase_item_draft: 'Website draft',
      site_content: 'Website content',
      event_package: 'Event package',
      dessert_product: 'Dessert product',
      apparel_product: 'Apparel product'
    };
    return labels[typeName] || typeName.replace(/_/g, ' ');
  }

  function renderPreview(asset) {
    const preview = $('#fmPreview');
    if (asset.content_type.startsWith('image/')) {
      preview.innerHTML = `<img src="${escapeHtml(asset.preview_url)}" alt="${escapeHtml(asset.alt_text || asset.display_name)}" loading="lazy">`;
    } else if (asset.content_type.startsWith('video/')) {
      preview.innerHTML = `<video src="${escapeHtml(asset.preview_url)}" controls preload="metadata"></video>`;
    } else if (asset.content_type === 'application/pdf') {
      preview.innerHTML = `<iframe src="${escapeHtml(asset.preview_url)}#toolbar=0" title="Preview of ${escapeHtml(asset.display_name)}" loading="lazy"></iframe>`;
    } else {
      preview.innerHTML = `<a href="${escapeHtml(asset.download_url)}" target="_blank" rel="noopener">Open or download ${escapeHtml(asset.display_name)}</a>`;
    }
    $('#fmFileMeta').innerHTML = `
      <strong>${escapeHtml(asset.display_name)}</strong>
      <span>${escapeHtml(asset.original_name)} · ${escapeHtml(formatSize(asset.file_size_bytes))}</span>
      <span>${escapeHtml(asset.content_type)} · ${escapeHtml(formatDate(asset.created_at))}</span>
      ${asset.width && asset.height ? `<span>${asset.width} × ${asset.height}px</span>` : ''}
      ${asset.duration_seconds ? `<span>${Number(asset.duration_seconds).toFixed(1)}s</span>` : ''}
      <span>Processing: ${escapeHtml(asset.processing_status)}</span>`;
    const usage = $('#fmUsage');
    usage.replaceChildren();
    if (!asset.usage?.length) {
      const empty = document.createElement('p');
      empty.textContent = 'Not currently referenced by website or product content.';
      usage.append(empty);
    } else {
      asset.usage.forEach((reference) => {
        const item = document.createElement('p');
        item.textContent = `${entityLabel(reference.type)} · ${reference.id}`;
        usage.append(item);
      });
    }
    $('#fmDisplayName').value = asset.display_name || '';
    $('#fmAltText').value = asset.alt_text || '';
    $('#fmDescription').value = asset.description || '';
    $('#fmCategory').value = asset.category || '';
    $('#fmTags').value = (asset.tags || []).map((tag) => tag.name).join(', ');
    $('#fmAssetFolder').value = asset.folder_id || '';
    $('#fmStarred').checked = Boolean(asset.is_starred);
    $('#fmEditForm').hidden = !canManage;
    $('#fmSaveDetails').disabled = !canManage;
  }

  function openDetails(asset, focus = true) {
    activeAsset = asset;
    $('#fmDetails').hidden = false;
    $('.fm-workspace').classList.add('has-details');
    renderPreview(asset);
    setStatus($('#fmDetailStatus'), '');
    if (focus) $('#fmCloseDetails').focus();
  }

  function closeDetails() {
    activeAsset = null;
    $('#fmDetails').hidden = true;
    $('.fm-workspace').classList.remove('has-details');
  }

  function updateFoldersAfterChange() {
    return loadFolders().catch((error) => {
      console.error('Unable to refresh File Manager folders:', error);
      setStatus($('#fmStatus'), `Changes were saved, but folders could not refresh: ${error.message}`, 'error');
    });
  }

  function openFolderDialog() {
    if (!canManage) {
      setStatus($('#fmStatus'), 'You do not have permission to create folders.', 'error');
      return;
    }
    fillFolderSelect($('#fmFolderParent'), false);
    $('#fmFolderParent').value = folderId || '';
    $('#fmFolderStatus').textContent = '';
    $('#fmFolderDialog').showModal();
    $('#fmFolderName').focus();
  }

  async function createFolder(event) {
    event.preventDefault();
    if (!canManage) return;
    const button = $('#fmFolderForm button[type="submit"]');
    button.disabled = true;
    setStatus($('#fmFolderStatus'), 'Creating folder…');
    try {
      await request('/api/admin/file-manager/folders', {
        method: 'POST',
        body: JSON.stringify({
          name: $('#fmFolderName').value.trim(),
          parentId: $('#fmFolderParent').value || null
        })
      });
      $('#fmFolderDialog').close();
      $('#fmFolderForm').reset();
      await updateFoldersAfterChange();
      setStatus($('#fmStatus'), 'Folder created.', 'success');
    } catch (error) {
      console.error('Unable to create File Manager folder:', error);
      setStatus($('#fmFolderStatus'), error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  function openCollectionDialog(collection = null) {
    if (!canManage) {
      setStatus($('#fmStatus'), 'You do not have permission to manage collections.', 'error');
      return;
    }
    editingCollectionId = collection?.id || null;
    $('#fmCollectionDialogTitle').textContent = editingCollectionId
      ? 'Manage collection'
      : 'Create collection';
    $('#fmCollectionName').value = collection?.name || '';
    $('#fmCollectionDescription').value = collection?.description || '';
    $('#fmCollectionStatus').textContent = '';
    $('#fmArchiveCollection').hidden = !editingCollectionId;
    $('#fmSaveCollection').textContent = editingCollectionId ? 'Save changes' : 'Create collection';
    $('#fmCollectionDialog').showModal();
    $('#fmCollectionName').focus();
  }

  async function saveCollection(event) {
    event.preventDefault();
    if (!canManage) return;
    const button = $('#fmSaveCollection');
    button.disabled = true;
    setStatus($('#fmCollectionStatus'), editingCollectionId ? 'Saving collection…' : 'Creating collection…');
    try {
      const path = editingCollectionId
        ? `/api/admin/file-manager/collections/${editingCollectionId}`
        : '/api/admin/file-manager/collections';
      const result = await request(path, {
        method: editingCollectionId ? 'PATCH' : 'POST',
        body: JSON.stringify({
          name: $('#fmCollectionName').value.trim(),
          description: $('#fmCollectionDescription').value.trim()
        })
      });
      $('#fmCollectionDialog').close();
      $('#fmCollectionForm').reset();
      await loadCollections();
      if (!editingCollectionId && result.collection?.id) {
        selectCollection(result.collection.id);
      } else {
        renderBreadcrumbs();
      }
      setStatus($('#fmStatus'), 'Collection saved.', 'success');
    } catch (error) {
      console.error('Unable to save File Manager collection:', error);
      setStatus($('#fmCollectionStatus'), error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function archiveCollection() {
    if (!canManage || !editingCollectionId) return;
    const collection = collections.find((entry) => entry.id === editingCollectionId);
    if (!window.confirm(`Archive "${collection?.name || 'this collection'}"? Its assets will remain in the library.`)) {
      return;
    }
    const button = $('#fmArchiveCollection');
    button.disabled = true;
    try {
      await request(`/api/admin/file-manager/collections/${editingCollectionId}`, {
        method: 'DELETE'
      });
      if (collectionId === editingCollectionId) {
        collectionId = null;
        selectedIds.clear();
      }
      editingCollectionId = null;
      $('#fmCollectionDialog').close();
      await loadCollections();
      await loadAssets();
      setStatus($('#fmStatus'), 'Collection archived. Its assets remain in the library.', 'success');
    } catch (error) {
      console.error('Unable to archive File Manager collection:', error);
      setStatus($('#fmCollectionStatus'), error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function addSelectedToCollection() {
    if (!canManage || !selectedIds.size) return;
    const targetId = $('#fmTargetCollection').value || collectionId;
    if (!targetId) {
      setStatus($('#fmStatus'), 'Choose a collection first.', 'error');
      return;
    }
    const button = $('#fmAddSelectedToCollection');
    button.disabled = true;
    try {
      await request(`/api/admin/file-manager/collections/${targetId}/assets`, {
        method: 'POST',
        body: JSON.stringify({ ids: [...selectedIds] })
      });
      selectedIds.clear();
      if (collectionId === targetId) await loadAssets();
      else renderAssets();
      setStatus($('#fmStatus'), 'Selected assets added to the collection.', 'success');
    } catch (error) {
      console.error('Unable to add assets to collection:', error);
      setStatus($('#fmStatus'), error.message, 'error');
    } finally {
      button.disabled = false;
      renderBulkToolbar();
    }
  }

  async function removeSelectedFromCollection() {
    if (!canManage || !collectionId || !selectedIds.size) return;
    const button = $('#fmRemoveSelectedFromCollection');
    button.disabled = true;
    try {
      await request(`/api/admin/file-manager/collections/${collectionId}/assets`, {
        method: 'DELETE',
        body: JSON.stringify({ ids: [...selectedIds] })
      });
      selectedIds.clear();
      await loadAssets();
      setStatus($('#fmStatus'), 'Selected assets removed from this collection.', 'success');
    } catch (error) {
      console.error('Unable to remove assets from collection:', error);
      setStatus($('#fmStatus'), error.message, 'error');
    } finally {
      button.disabled = false;
      renderBulkToolbar();
    }
  }

  function xhrUpload(item) {
    return new Promise((resolve) => {
      const params = new URLSearchParams({
        name: item.file.name,
        displayName: item.file.name,
        folderId: folderId || ''
      });
      const xhr = new XMLHttpRequest();
      item.xhr = xhr;
      item.status = 'uploading';
      item.progress = 0;
      renderQueue();
      xhr.open('POST', `${apiBase}/api/admin/file-manager/upload?${params}`);
      xhr.withCredentials = true;
      xhr.setRequestHeader('Content-Type', item.file.type || 'application/octet-stream');
      xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
      xhr.upload.addEventListener('progress', (event) => {
        if (!event.lengthComputable) return;
        item.progress = Math.round(event.loaded / event.total * 100);
        renderQueue();
      });
      xhr.addEventListener('load', () => {
        const result = (() => {
          try { return JSON.parse(xhr.responseText); } catch { return {}; }
        })();
        if (xhr.status >= 200 && xhr.status < 300) {
          item.status = 'success';
          item.progress = 100;
          item.message = 'Uploaded successfully';
        } else {
          item.status = 'error';
          item.message = result.message || result.error || `Upload failed (${xhr.status}).`;
        }
        item.xhr = null;
        renderQueue();
        resolve(item);
      });
      xhr.addEventListener('error', () => {
        item.status = 'error';
        item.message = 'Network error while uploading. Retry when connected.';
        item.xhr = null;
        renderQueue();
        resolve(item);
      });
      xhr.addEventListener('abort', () => {
        item.status = 'cancelled';
        item.message = 'Upload cancelled';
        item.xhr = null;
        renderQueue();
        resolve(item);
      });
      xhr.send(item.file);
    });
  }

  function renderQueue() {
    const container = $('#fmQueueItems');
    container.replaceChildren();
    const visibleItems = queue.filter((item) => item.status !== 'cleared');
    $('#fmQueue').hidden = visibleItems.length === 0;
    visibleItems.forEach((item) => {
      const row = document.createElement('div');
      row.className = 'fm-queue-item';
      row.dataset.state = item.status;
      const message = item.status === 'uploading'
        ? `${item.progress}% uploaded`
        : item.message || item.status;
      const action = item.status === 'uploading'
        ? '<button class="website-secondary" type="button" data-fm-cancel>Cancel</button>'
        : item.status === 'error'
          ? '<button class="website-secondary" type="button" data-fm-retry>Retry</button>'
          : item.status === 'success' ? '<span aria-hidden="true">✓</span>' : '';
      row.innerHTML = `
        <div><strong title="${escapeHtml(item.file.name)}">${escapeHtml(item.file.name)}</strong>
          <small>${escapeHtml(message)}</small></div>
        <progress max="100" value="${item.progress || 0}" aria-label="Upload progress for ${escapeHtml(item.file.name)}"></progress>
        ${action}`;
      row.querySelector('[data-fm-cancel]')?.addEventListener('click', () => item.xhr?.abort());
      row.querySelector('[data-fm-retry]')?.addEventListener('click', () => runUpload(item));
      container.append(row);
    });
  }

  async function runUpload(item) {
    if (!canManage || item.status === 'uploading') return;
    if (item.file.size > maxFileBytes || !allowedTypes.has(item.file.type)) {
      item.status = 'error';
      item.message = item.file.size > maxFileBytes
        ? `This file exceeds the ${formatSize(maxFileBytes)} limit.`
        : 'Unsupported file type.';
      renderQueue();
      return;
    }
    await xhrUpload(item);
    if (item.status === 'success') {
      setStatus($('#fmStatus'), `${item.file.name} added to the library.`, 'success');
      await loadAssets();
    } else if (item.status === 'error') {
      setStatus($('#fmStatus'), `${item.file.name}: ${item.message}`, 'error');
    }
  }

  async function startQueue() {
    if (queueRunning) return;
    queueRunning = true;
    const pending = queue.filter((item) => item.status === 'queued');
    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        const item = pending[cursor];
        cursor += 1;
        await runUpload(item);
      }
    };
    try {
      await Promise.all([worker(), worker()]);
    } finally {
      queueRunning = false;
    }
  }

  function addFiles(fileList) {
    if (!canManage) {
      setStatus($('#fmStatus'), 'You do not have permission to upload files.', 'error');
      return;
    }
    if (!storageConfigured) {
      setStatus($('#fmStatus'), 'The private Supabase Storage bucket is unavailable for uploads.', 'error');
      return;
    }
    const incoming = [...fileList];
    if (!incoming.length) return;
    const activeCount = queue.filter((item) =>
      item.status === 'queued' || item.status === 'uploading').length;
    if (incoming.length > maxBatchFiles || activeCount + incoming.length > maxBatchFiles) {
      setStatus($('#fmStatus'), `Queue up to ${maxBatchFiles} files at a time. Finish or clear queued files first.`, 'error');
      return;
    }
    const newItems = incoming.map((file) => ({
      id: `${Date.now()}-${Math.random()}`,
      file,
      status: 'queued',
      progress: 0
    }));
    queue.push(...newItems);
    renderQueue();
    startQueue();
  }

  async function saveDetails(event) {
    event.preventDefault();
    if (!canManage || !activeAsset) return;
    const submit = $('#fmSaveDetails');
    submit.disabled = true;
    setStatus($('#fmDetailStatus'), 'Saving details…');
    const tags = $('#fmTags').value.split(',').map((tag) => tag.trim()).filter(Boolean);
    try {
      await request(`/api/admin/file-manager/assets/${activeAsset.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: $('#fmDisplayName').value.trim(),
          altText: $('#fmAltText').value,
          description: $('#fmDescription').value,
          category: $('#fmCategory').value.trim(),
          tags,
          isStarred: $('#fmStarred').checked,
          folderId: $('#fmAssetFolder').value || null
        })
      });
      const assetId = activeAsset.id;
      setStatus($('#fmDetailStatus'), 'Asset details saved.', 'success');
      await loadAssets();
      activeAsset = assets.find((asset) => asset.id === assetId) || null;
      if (activeAsset) openDetails(activeAsset, false);
    } catch (error) {
      console.error('Unable to save media asset details:', error);
      setStatus($('#fmDetailStatus'), error.message, 'error');
    } finally {
      submit.disabled = !canManage;
    }
  }

  async function moveSelected() {
    if (!canManage || !selectedIds.size) return;
    const targetFolderId = $('#fmMoveFolder').value || null;
    const moving = assets.filter((asset) => selectedIds.has(asset.id));
    $('#fmMoveSelected').disabled = true;
    try {
      for (const asset of moving) {
        await request(`/api/admin/file-manager/assets/${asset.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            displayName: asset.display_name,
            altText: asset.alt_text,
            description: asset.description,
            category: asset.category,
            tags: (asset.tags || []).map((tag) => tag.name),
            isStarred: asset.is_starred,
            folderId: targetFolderId
          })
        });
      }
      selectedIds.clear();
      await loadAssets();
      setStatus($('#fmStatus'), `${moving.length} asset${moving.length === 1 ? '' : 's'} moved.`, 'success');
    } catch (error) {
      console.error('Unable to move selected media assets:', error);
      setStatus($('#fmStatus'), `Some assets may have moved. Refresh and verify: ${error.message}`, 'error');
      selectedIds.clear();
      await loadAssets();
    } finally {
      $('#fmMoveSelected').disabled = !canManage;
    }
  }

  function downloadSelected() {
    const selected = assets.filter((asset) => selectedIds.has(asset.id));
    selected.forEach((asset, index) => {
      window.setTimeout(() => {
        const link = document.createElement('a');
        link.href = asset.download_url;
        link.download = asset.original_name;
        link.rel = 'noopener';
        document.body.append(link);
        link.click();
        link.remove();
      }, index * 250);
    });
  }

  async function archiveSelected() {
    if (!canManage || !selectedIds.size) return;
    const selected = assets.filter((asset) => selectedIds.has(asset.id));
    const referenced = selected.filter((asset) => asset.usage?.length);
    const warning = referenced.length
      ? `\n\n${referenced.length} selected asset${referenced.length === 1 ? ' is' : 's are'} currently referenced. Referenced assets cannot be archived until they are reassigned.`
      : '';
    if (!window.confirm(`Archive ${selected.length} selected asset${selected.length === 1 ? '' : 's'}? This does not permanently delete stored files.${warning}`)) {
      return;
    }
    try {
      await request('/api/admin/file-manager/archive', {
        method: 'POST',
        body: JSON.stringify({ ids: [...selectedIds] })
      });
      selectedIds.clear();
      await loadAssets();
      setStatus($('#fmStatus'), `${selected.length} asset${selected.length === 1 ? '' : 's'} archived.`, 'success');
    } catch (error) {
      console.error('Unable to archive selected media assets:', error);
      const usage = error.result?.usage || [];
      const affected = [...new Set(usage.map((entry) => entityLabel(entry.entity_type)))];
      setStatus($('#fmStatus'), usage.length
        ? `Cannot archive referenced assets. Reassign them from ${affected.join(', ')} first.`
        : error.message, 'error');
      selectedIds.clear();
      await loadAssets();
    }
  }

  function setLayout(nextLayout) {
    layout = nextLayout;
    document.querySelectorAll('[data-fm-view]').forEach((button) => {
      const selected = button.dataset.fmView === layout;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    renderAssets();
  }

  async function openFileManager() {
    if (!isAuthenticated) {
      setStatus($('#fmStatus'), 'Sign in with an administrator account to load the asset library.', 'error');
      return;
    }
    query = $('#fmSearch').value.trim();
    if (!hasLoaded) setLoading(true);
    try {
      await loadConfig();
      await loadFolders();
      await loadCollections();
      await loadAssets();
      if (!storageConfigured && $('#fmStatus').dataset.state !== 'error') {
        setStatus($('#fmStatus'), 'The private Supabase Storage bucket is unavailable; uploads are disabled.', 'error');
      }
    } catch (error) {
      console.error('Unable to initialize the File Manager:', error);
      setStatus($('#fmStatus'), `${error.message} Check your media access and try again.`, 'error');
      setLoading(false);
    }
  }

  window.addEventListener('rafa-admin-authenticated', (event) => {
    isAuthenticated = true;
    const user = event.detail?.user || {};
    canManage = Array.isArray(user.permissions)
      ? user.permissions.includes('media.write')
      : ['owner', 'manager'].includes(user.role);
    $('#fmChooseFiles').hidden = !canManage;
    $('#fmNewFolder').hidden = !canManage;
    $('#fmSidebarNewFolder').hidden = !canManage;
    $('#fmNewCollection').hidden = !canManage;
    $('#fmDropzone').hidden = !canManage || !storageConfigured;
    if ($('#fileManagerView') && !$('#fileManagerView').hidden) openFileManager();
  });
  window.addEventListener('rafa-admin-signed-out', () => {
    isAuthenticated = false;
    canManage = false;
    storageConfigured = false;
    $('#fmChooseFiles').hidden = true;
    $('#fmNewFolder').hidden = true;
    $('#fmSidebarNewFolder').hidden = true;
    $('#fmNewCollection').hidden = true;
    $('#fmDropzone').hidden = true;
    assets = [];
    folders = [];
    collections = [];
    folderId = null;
    collectionId = null;
    selectedIds.clear();
    closeDetails();
    renderFolders();
    renderCollections();
    renderAssets();
  });
  window.addEventListener('rafa-file-manager-opened', (event) => {
    if (typeof event.detail?.search === 'string') {
      query = event.detail.search;
      $('#fmSearch').value = query;
    }
    openFileManager();
  });
  window.addEventListener('rafa-file-manager-search', (event) => {
    query = String(event.detail?.q || '');
    $('#fmSearch').value = query;
    page = 1;
    loadAssets();
  });

  document.querySelectorAll('[data-fm-filter]').forEach((button) => {
    button.addEventListener('click', () => selectSystemFilter(button.dataset.fmFilter));
  });
  $('#fmChooseFiles').addEventListener('click', () => $('#fmFileInput').click());
  $('#fmDropBrowse').addEventListener('click', (event) => {
    event.stopPropagation();
    $('#fmFileInput').click();
  });
  $('#fmFileInput').addEventListener('change', (event) => {
    addFiles(event.target.files);
    event.target.value = '';
  });
  $('#fmDropzone').addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    $('#fmFileInput').click();
  });
  $('#fmDropzone').addEventListener('keydown', (event) => {
    if (event.target !== $('#fmDropzone') || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    $('#fmFileInput').click();
  });
  ['dragenter', 'dragover'].forEach((eventName) => {
    $('#fmDropzone').addEventListener(eventName, (event) => {
      event.preventDefault();
      $('#fmDropzone').classList.add('is-dragging');
    });
  });
  ['dragleave', 'drop'].forEach((eventName) => {
    $('#fmDropzone').addEventListener(eventName, (event) => {
      event.preventDefault();
      $('#fmDropzone').classList.remove('is-dragging');
    });
  });
  $('#fmDropzone').addEventListener('drop', (event) => addFiles(event.dataTransfer.files));
  $('#fmNewFolder').addEventListener('click', openFolderDialog);
  $('#fmSidebarNewFolder').addEventListener('click', openFolderDialog);
  $('#fmNewCollection').addEventListener('click', () => openCollectionDialog());
  $('#fmFolderCancel').addEventListener('click', () => $('#fmFolderDialog').close());
  $('#fmFolderForm').addEventListener('submit', createFolder);
  $('#fmCollectionCancel').addEventListener('click', () => $('#fmCollectionDialog').close());
  $('#fmCollectionForm').addEventListener('submit', saveCollection);
  $('#fmArchiveCollection').addEventListener('click', archiveCollection);
  $('#fmCloseDetails').addEventListener('click', closeDetails);
  $('#fmEditForm').addEventListener('submit', saveDetails);
  $('#fmSearch').addEventListener('input', () => {
    query = $('#fmSearch').value.trim();
    page = 1;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(loadAssets, 180);
  });
  ['#fmFromDate', '#fmToDate', '#fmMinSize', '#fmMaxSize'].forEach((selector) => {
    $(selector).addEventListener('change', () => {
      page = 1;
      loadAssets();
    });
  });
  $('#fmClearAdvanced').addEventListener('click', () => {
    ['#fmFromDate', '#fmToDate', '#fmMinSize', '#fmMaxSize'].forEach((selector) => {
      $(selector).value = '';
    });
    page = 1;
    loadAssets();
  });
  $('#fmType').addEventListener('change', () => {
    type = $('#fmType').value;
    page = 1;
    loadAssets();
  });
  $('#fmSort').addEventListener('change', () => {
    sort = $('#fmSort').value;
    loadAssets();
  });
  $('#fmSortOrder').addEventListener('click', () => {
    order = order === 'desc' ? 'asc' : 'desc';
    $('#fmSortOrder').textContent = order === 'desc' ? '↓' : '↑';
    $('#fmSortOrder').setAttribute('aria-label', `Sort ${order === 'desc' ? 'descending' : 'ascending'}`);
    loadAssets();
  });
  document.querySelectorAll('[data-fm-view]').forEach((button) =>
    button.addEventListener('click', () => setLayout(button.dataset.fmView)));
  $('#fmClearSelection').addEventListener('click', () => {
    selectedIds.clear();
    renderAssets();
  });
  $('#fmMoveSelected').addEventListener('click', moveSelected);
  $('#fmTargetCollection').addEventListener('change', renderBulkToolbar);
  $('#fmAddSelectedToCollection').addEventListener('click', addSelectedToCollection);
  $('#fmRemoveSelectedFromCollection').addEventListener('click', removeSelectedFromCollection);
  $('#fmDownloadSelected').addEventListener('click', downloadSelected);
  $('#fmArchiveSelected').addEventListener('click', archiveSelected);
  $('#fmClearQueue').addEventListener('click', () => {
    queue = queue.filter((item) => item.status === 'uploading' || item.status === 'queued');
    renderQueue();
  });
  $('#fmPrevious').addEventListener('click', () => {
    if (page > 1) {
      page -= 1;
      selectedIds.clear();
      loadAssets();
    }
  });
  $('#fmNext').addEventListener('click', () => {
    if (page * 36 < total) {
      page += 1;
      selectedIds.clear();
      loadAssets();
    }
  });
})();
