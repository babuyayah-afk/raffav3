'use strict';

(() => {
  const root = document.getElementById('chatView');
  if (!root) return;

  const statusElement = root.querySelector('[data-chat-status]');
  const roomList = root.querySelector('[data-chat-rooms]');
  const threadEmpty = root.querySelector('[data-chat-empty]');
  const threadContent = root.querySelector('[data-chat-thread]');
  const roomName = root.querySelector('[data-chat-room-name]');
  const timeline = root.querySelector('[data-chat-timeline]');
  const compose = root.querySelector('[data-chat-compose]');
  const messageInput = compose.elements.message;
  const sendButton = compose.querySelector('button[type="submit"]');
  const dialog = root.querySelector('[data-chat-dialog]');
  const contactSearch = root.querySelector('[data-chat-contact-search]');
  const contactList = root.querySelector('[data-chat-contact-list]');
  const createForm = root.querySelector('[data-chat-create-form]');
  const groupToggle = root.querySelector('[data-chat-group-toggle]');
  const groupNameField = root.querySelector('[data-chat-group-name]');
  const groupNameInput = createForm.elements.groupName;
  const createButton = root.querySelector('[data-chat-create]');
  const dialogStatus = root.querySelector('[data-chat-dialog-status]');
  const newConversationButton = root.querySelector('[data-chat-new]');
  const accountName = root.querySelector('[data-chat-account-name]');
  const accountAvatar = root.querySelector('[data-chat-account-avatar]');
  const workspace = root.querySelector('[data-chat-workspace]');
  const listTitle = root.querySelector('[data-chat-list-title]');
  const detailsPanel = root.querySelector('[data-chat-details]');
  const detailsName = root.querySelector('[data-chat-details-name]');
  const detailsAvatar = root.querySelector('[data-chat-details-avatar]');
  const detailsKind = root.querySelector('[data-chat-details-kind]');
  const memberCount = root.querySelector('[data-chat-member-count]');
  const memberList = root.querySelector('[data-chat-members]');

  let client = null;
  let startPromise = null;
  let selectedRoomId = null;
  let activeUserId = null;
  let filterQuery = '';
  let roomFilter = 'all';
  let selectedContactIds = new Set();
  let contactRequest = null;
  let contactSearchTimer = null;

  function setStatus(message, state) {
    statusElement.textContent = message;
    statusElement.dataset.state = state || '';
  }

  function messageForError(code) {
    const messages = {
      chat_not_configured: 'Secure chat is not configured on this server yet.',
      chat_service_unavailable: 'Secure chat is temporarily unavailable.',
      matrix_homeserver_unavailable: 'The secure chat server cannot be reached.',
      matrix_service_credentials_rejected: 'Secure chat server credentials need attention.',
      matrix_account_identity_conflict: 'Your chat account could not be verified. Contact an administrator.',
      matrix_account_unavailable: 'Your chat account is unavailable. Contact an administrator.',
      invalid_device_id: 'This browser device could not be registered. Reload and try again.',
      chat_directory_unavailable: 'The team directory is temporarily unavailable.',
      chat_contact_unavailable: 'That team member is no longer available for chat.'
    };
    return messages[code] || 'Secure chat could not complete that request.';
  }

  async function requestJson(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {})
      }
    });
    let result = {};
    try {
      result = await response.json();
    } catch {
      throw new Error('chat_service_unavailable');
    }
    if (!response.ok) throw new Error(result.error || 'chat_service_unavailable');
    return result;
  }

  function localDeviceId() {
    const key = 'rafa-admin-matrix-device-v1';
    try {
      const saved = window.localStorage.getItem(key);
      if (saved && /^[A-Za-z0-9._=-]{1,32}$/.test(saved)) return saved;
      const id = `RAFA_${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
      window.localStorage.setItem(key, id);
      return id;
    } catch {
      return `RAFA_${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
    }
  }

  function showError(error) {
    const code = error instanceof Error ? error.message : '';
    setStatus(messageForError(code), 'error');
    roomList.replaceChildren();
    const notice = document.createElement('p');
    notice.className = 'admin-chat-empty';
    notice.textContent = messageForError(code);
    roomList.append(notice);
    newConversationButton.disabled = true;
    messageInput.disabled = true;
    sendButton.disabled = true;
  }

  function joinedEncryptedRooms() {
    if (!client) return [];
    return client.getRooms()
      .filter((room) =>
        ['join', 'invite'].includes(room.getMyMembership()) &&
        room.hasEncryptionStateEvent());
  }

  function joinedMembers(room) {
    const members = typeof room.getJoinedMembers === 'function'
      ? room.getJoinedMembers()
      : typeof room.getMembers === 'function'
        ? room.getMembers().filter((member) => member.membership === 'join')
        : [];
    return members.filter((member) => member.membership === 'join');
  }

  function roomMembers(room) {
    if (typeof room.getMembers !== 'function') return joinedMembers(room);
    return room.getMembers().filter((member) =>
      ['join', 'invite'].includes(member.membership));
  }

  function isGroupRoom(room) {
    return roomMembers(room).length > 2;
  }

  function setDetailsVisibility(visible) {
    detailsPanel.hidden = !visible;
    detailsPanel.dataset.visible = String(visible);
    workspace.dataset.detailsVisible = String(visible);
    root.querySelectorAll('[data-chat-details-toggle]').forEach((button) => {
      button.setAttribute('aria-expanded', String(visible));
      button.disabled = !selectedRoomId;
    });
  }

  function renderDetails(room) {
    const members = roomMembers(room);
    const isGroup = isGroupRoom(room);
    const name = room.name || 'Private conversation';
    detailsName.textContent = name;
    detailsAvatar.textContent = name.trim().slice(0, 1).toUpperCase() || 'C';
    detailsKind.textContent = isGroup ? 'Private group conversation' : 'Direct conversation';
    memberCount.textContent = String(members.length);
    memberList.replaceChildren();

    for (const member of members) {
      const item = document.createElement('li');
      item.className = 'admin-chat-member';
      const avatar = document.createElement('span');
      avatar.className = 'admin-chat-member-avatar';
      const memberName = member.userId === activeUserId
        ? 'You'
        : member.name || member.userId?.replace(/^@/, '').split(':')[0] || 'Team member';
      avatar.textContent = memberName.trim().slice(0, 1).toUpperCase() || '?';
      avatar.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.textContent = member.membership === 'invite' && member.userId !== activeUserId
        ? `${memberName} · invited`
        : memberName;
      item.append(avatar, label);
      memberList.append(item);
    }

    if (!members.length) {
      const empty = document.createElement('li');
      empty.className = 'admin-chat-empty';
      empty.textContent = 'Member details will appear after the room syncs.';
      memberList.append(empty);
    }
  }

  function formatRoomTime(timestamp) {
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) return '';
    const today = new Date();
    const isToday = date.toDateString() === today.toDateString();
    return new Intl.DateTimeFormat(undefined, isToday
      ? { hour: '2-digit', minute: '2-digit' }
      : { month: 'short', day: 'numeric' }).format(date);
  }

  function roomPreview(room) {
    const event = room.getLiveTimeline().getEvents().slice(-1)[0];
    if (!event || event.getType() !== 'm.room.message') return 'End-to-end encrypted';
    const body = event.getContent()?.body;
    return typeof body === 'string' && body.trim()
      ? body.trim().replace(/\s+/g, ' ').slice(0, 90)
      : 'Encrypted message';
  }

  function renderRooms() {
    const query = filterQuery.trim().toLocaleLowerCase();
    const rooms = joinedEncryptedRooms()
      .filter((room) => roomFilter === 'all' ||
        (roomFilter === 'groups' ? isGroupRoom(room) : !isGroupRoom(room)))
      .filter((room) => !query ||
        String(room.name || '').toLocaleLowerCase().includes(query))
      .sort((left, right) => {
        const leftTs = left.getLiveTimeline().getEvents().slice(-1)[0]?.getTs() || 0;
        const rightTs = right.getLiveTimeline().getEvents().slice(-1)[0]?.getTs() || 0;
        return rightTs - leftTs;
      });

    roomList.replaceChildren();
    if (!rooms.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-chat-empty';
      empty.textContent = filterQuery
        ? 'No encrypted conversations match that search.'
        : roomFilter === 'all'
          ? 'No encrypted conversations yet. Start one to begin.'
          : `No ${roomFilter === 'groups' ? 'group chats' : 'direct messages'} yet.`;
      roomList.append(empty);
      return;
    }

    for (const room of rooms) {
      const button = document.createElement('button');
      button.className = 'admin-chat-room';
      button.type = 'button';
      button.dataset.roomId = room.roomId;
      button.setAttribute('aria-current', String(room.roomId === selectedRoomId));

      const avatar = document.createElement('span');
      avatar.className = 'admin-chat-room-avatar';
      avatar.setAttribute('aria-hidden', 'true');
      avatar.textContent = String(room.name || 'Chat').trim().slice(0, 1).toUpperCase();

      const copy = document.createElement('span');
      copy.className = 'admin-chat-room-copy';
      const title = document.createElement('strong');
      title.textContent = room.name || 'Private conversation';
      const preview = document.createElement('small');
      preview.textContent = room.getMyMembership() === 'invite'
        ? 'Encrypted invitation · select to join'
        : roomPreview(room);
      copy.append(title, preview);
      const time = document.createElement('time');
      time.className = 'admin-chat-room-time';
      const lastEvent = room.getLiveTimeline().getEvents().slice(-1)[0];
      time.textContent = lastEvent ? formatRoomTime(lastEvent.getTs()) : '';
      if (lastEvent && Number.isFinite(lastEvent.getTs())) {
        time.dateTime = new Date(lastEvent.getTs()).toISOString();
      }
      button.append(avatar, copy, time);
      button.addEventListener('click', () => openRoom(room.roomId));
      roomList.append(button);
    }
  }

  function formatTimestamp(timestamp) {
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) return '';
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short'
    }).format(date);
  }

  function renderTimeline(room) {
    timeline.replaceChildren();
    const events = room.getLiveTimeline().getEvents()
      .filter((event) => event.getType() === 'm.room.message');
    if (!events.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-chat-empty';
      empty.textContent = 'This conversation is encrypted. Send a message to get started.';
      timeline.append(empty);
      return;
    }

    for (const event of events) {
      const content = event.getContent() || {};
      const body = typeof content.body === 'string'
        ? content.body
        : 'Message could not be decrypted on this device.';
      const senderId = event.getSender() || '';
      const member = senderId ? room.getMember(senderId) : null;
      const sender = member?.name || senderId || 'Team member';
      const article = document.createElement('article');
      article.className = 'admin-chat-message';
      article.dataset.own = String(senderId === activeUserId);

      const meta = document.createElement('div');
      meta.className = 'admin-chat-message-meta';
      const author = document.createElement('strong');
      author.textContent = sender;
      const time = document.createElement('time');
      const timestamp = formatTimestamp(event.getTs());
      time.textContent = timestamp;
      if (timestamp) time.dateTime = new Date(event.getTs()).toISOString();
      meta.append(author, time);

      const text = document.createElement('p');
      text.className = 'admin-chat-message-body';
      text.textContent = body;
      article.append(meta, text);
      timeline.append(article);
    }
    timeline.scrollTop = timeline.scrollHeight;
  }

  async function openRoom(roomId) {
    let room = client?.getRoom(roomId);
    if (!room || !room.hasEncryptionStateEvent()) {
      setStatus('This conversation is not end-to-end encrypted.', 'error');
      return;
    }
    try {
      if (room.getMyMembership() === 'invite') {
        await client.joinRoom(roomId);
        room = client.getRoom(roomId);
      }
      if (!room || room.getMyMembership() !== 'join' || !room.hasEncryptionStateEvent()) {
        throw new Error('chat_contact_unavailable');
      }
      selectedRoomId = roomId;
      workspace.dataset.selected = 'true';
      threadEmpty.hidden = true;
      threadContent.hidden = false;
      roomName.textContent = room.name || 'Private conversation';
      renderDetails(room);
      setDetailsVisibility(window.matchMedia('(min-width: 921px)').matches);
      renderRooms();
      renderTimeline(room);
      messageInput.disabled = false;
      sendButton.disabled = false;
      messageInput.focus();
    } catch (error) {
      setStatus(messageForError(error.message), 'error');
    }
  }

  function renderContacts(items) {
    contactList.replaceChildren();
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'admin-chat-empty';
      empty.textContent = 'No active team members match that search.';
      contactList.append(empty);
      updateCreateButton();
      return;
    }

    for (const item of items) {
      const label = document.createElement('label');
      label.className = 'admin-chat-contact-option';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.name = 'chatContact';
      checkbox.value = item.id;
      checkbox.checked = selectedContactIds.has(item.id);
      checkbox.dataset.chatContact = '';
      const name = document.createElement('span');
      name.textContent = item.displayName;
      label.append(checkbox, name);
      contactList.append(label);
    }
    updateCreateButton();
  }

  async function loadContacts(query) {
    if (contactRequest) contactRequest.abort();
    contactRequest = new AbortController();
    const signal = contactRequest.signal;
    const loading = document.createElement('p');
    loading.className = 'admin-chat-empty';
    loading.textContent = 'Searching active team members...';
    contactList.replaceChildren(loading);
    try {
      const result = await requestJson(
        `/api/admin/chat/contacts?q=${encodeURIComponent(query)}`,
        { signal }
      );
      if (signal.aborted) return;
      renderContacts(Array.isArray(result.items) ? result.items : []);
    } catch (error) {
      if (signal.aborted) return;
      const empty = document.createElement('p');
      empty.className = 'admin-chat-empty';
      empty.textContent = messageForError(error.message);
      contactList.replaceChildren(empty);
      updateCreateButton();
    }
  }

  function updateCreateButton() {
    const count = selectedContactIds.size;
    const isGroup = groupToggle.checked;
    const hasName = !isGroup || groupNameInput.value.trim().length > 0;
    createButton.disabled = isGroup ? count < 2 || !hasName : count !== 1;
  }

  async function createConversation(event) {
    event.preventDefault();
    if (!client) return;
    const isGroup = groupToggle.checked;
    const selected = [...selectedContactIds];
    if ((isGroup && selected.length < 2) || (!isGroup && selected.length !== 1)) return;
    const name = groupNameInput.value.trim();
    if (isGroup && !name) return;

    createButton.disabled = true;
    dialogStatus.textContent = 'Securing the conversation...';
    try {
      const contacts = await Promise.all(selected.map(async (profileId) => {
        const result = await requestJson(
          `/api/admin/chat/contacts/${encodeURIComponent(profileId)}/prepare`,
          { method: 'POST', body: '{}' }
        );
        return result.userId;
      }));
      const created = await client.createRoom({
        visibility: 'private',
        preset: 'private_chat',
        is_direct: !isGroup,
        invite: contacts,
        ...(isGroup ? { name } : {}),
        initial_state: [
          {
            type: 'm.room.encryption',
            state_key: '',
            content: { algorithm: 'm.megolm.v1.aes-sha2' }
          },
          {
            type: 'm.room.history_visibility',
            state_key: '',
            content: { history_visibility: 'joined' }
          }
        ]
      });
      selectedRoomId = created.room_id;
      dialog.close();
      selectedContactIds.clear();
      groupToggle.checked = false;
      groupNameInput.value = '';
      groupNameField.hidden = true;
      groupNameInput.required = false;
      createForm.reset();
      setStatus('Encrypted conversation created. Waiting for room sync...', 'ready');
      renderRooms();
    } catch (error) {
      dialogStatus.textContent = messageForError(error.message);
    } finally {
      updateCreateButton();
    }
  }

  async function startChat() {
    if (root.hidden || client || startPromise) return startPromise;
    setStatus('Connecting to secure chat...', 'connecting');
    newConversationButton.disabled = true;
    roomList.replaceChildren();
    const loading = document.createElement('p');
    loading.className = 'admin-chat-empty';
    loading.textContent = 'Opening your encrypted conversations...';
    roomList.append(loading);

    startPromise = (async () => {
      if (!window.RafaMatrixSdk?.createClient) throw new Error('chat_service_unavailable');
      if (!window.crypto?.subtle || !window.indexedDB) {
        throw new Error('chat_service_unavailable');
      }

      const session = await requestJson('/api/admin/chat/session', {
        method: 'POST',
        body: JSON.stringify({ deviceId: localDeviceId() })
      });
      activeUserId = session.userId;
      const displayName = typeof session.displayName === 'string' && session.displayName.trim()
        ? session.displayName.trim()
        : 'RAFA team member';
      accountName.textContent = displayName;
      accountAvatar.textContent = displayName.slice(0, 1).toUpperCase();
      const sdk = window.RafaMatrixSdk;
      client = sdk.createClient({
        baseUrl: session.homeserverUrl,
        accessToken: session.accessToken,
        userId: session.userId,
        deviceId: session.deviceId
      });
      await client.initRustCrypto();
      if (!client.getCrypto()) throw new Error('chat_service_unavailable');

      client.on(sdk.ClientEvent.Sync, (state) => {
        if (state === sdk.SyncState.Prepared) {
          setStatus('End-to-end encrypted', 'ready');
          newConversationButton.disabled = false;
          renderRooms();
          const current = selectedRoomId && client.getRoom(selectedRoomId);
          if (current?.hasEncryptionStateEvent()) {
            workspace.dataset.selected = 'true';
            setDetailsVisibility(window.matchMedia('(min-width: 921px)').matches);
            roomName.textContent = current.name || 'Private conversation';
            threadEmpty.hidden = true;
            threadContent.hidden = false;
            renderDetails(current);
            renderTimeline(current);
          }
        } else if (state === sdk.SyncState.Error) {
          setStatus('Connection interrupted · retrying', 'error');
        } else if (state === sdk.SyncState.Catchup) {
          setStatus('Reconnecting to secure chat...', 'connecting');
        }
      });
      client.on(sdk.RoomEvent.Timeline, (event, room, toStartOfTimeline, removed) => {
        if (!room) return;
        if (!toStartOfTimeline && !removed && room.roomId === selectedRoomId) {
          roomName.textContent = room.name || 'Private conversation';
          renderDetails(room);
          renderTimeline(room);
        }
        renderRooms();
      });
      const refreshRooms = () => {
        renderRooms();
        const selected = selectedRoomId && client.getRoom(selectedRoomId);
        if (selected) {
          roomName.textContent = selected.name || 'Private conversation';
          renderDetails(selected);
        }
      };
      client.on(sdk.RoomEvent.Name, refreshRooms);
      client.on(sdk.RoomEvent.MyMembership, refreshRooms);
      await client.startClient({ initialSyncLimit: 50 });
    })()
      .catch((error) => {
        if (client) {
          client.stopClient();
          client = null;
        }
        showError(error);
      })
      .finally(() => {
        startPromise = null;
      });
    return startPromise;
  }

  compose.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = messageInput.value.trim();
    const room = selectedRoomId && client?.getRoom(selectedRoomId);
    if (!text || !room || !room.hasEncryptionStateEvent()) return;
    messageInput.disabled = true;
    sendButton.disabled = true;
    try {
      await client.sendTextMessage(room.roomId, text);
      messageInput.value = '';
      setStatus('End-to-end encrypted', 'ready');
    } catch {
      setStatus('Message was not sent. Check the connection and try again.', 'error');
    } finally {
      messageInput.disabled = false;
      sendButton.disabled = false;
      messageInput.focus();
    }
  });

  root.querySelector('[data-chat-filter]').addEventListener('input', (event) => {
    filterQuery = event.currentTarget.value;
    renderRooms();
  });
  root.querySelectorAll('[data-chat-room-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      roomFilter = button.dataset.chatRoomFilter;
      root.querySelectorAll('[data-chat-room-filter]').forEach((item) => {
        item.setAttribute('aria-pressed', String(item === button));
      });
      listTitle.textContent = roomFilter === 'all'
        ? 'All chats'
        : roomFilter === 'groups' ? 'Groups' : 'Direct messages';
      renderRooms();
    });
  });
  root.querySelectorAll('[data-chat-details-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      if (!selectedRoomId) return;
      setDetailsVisibility(detailsPanel.hidden);
    });
  });
  root.querySelector('[data-chat-new]').addEventListener('click', async () => {
    selectedContactIds.clear();
    createForm.reset();
    groupNameField.hidden = true;
    groupNameInput.required = false;
    dialogStatus.textContent = '';
    updateCreateButton();
    dialog.showModal();
    await loadContacts('');
    contactSearch.focus();
  });
  root.querySelectorAll('[data-chat-dialog-close]').forEach((button) => {
    button.addEventListener('click', () => dialog.close());
  });
  root.querySelector('[data-chat-contact-search]').addEventListener('input', (event) => {
    if (contactSearchTimer) clearTimeout(contactSearchTimer);
    contactSearchTimer = setTimeout(() => loadContacts(event.currentTarget.value.trim()), 180);
  });
  contactList.addEventListener('change', (event) => {
    const checkbox = event.target.closest('[data-chat-contact]');
    if (!checkbox) return;
    if (checkbox.checked) selectedContactIds.add(checkbox.value);
    else selectedContactIds.delete(checkbox.value);
    updateCreateButton();
  });
  groupToggle.addEventListener('change', () => {
    groupNameField.hidden = !groupToggle.checked;
    groupNameInput.required = groupToggle.checked;
    updateCreateButton();
  });
  groupNameInput.addEventListener('input', updateCreateButton);
  createForm.addEventListener('submit', createConversation);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });

  window.addEventListener('rafa-chat-opened', startChat);
  window.addEventListener('rafa-chat-search', (event) => {
    filterQuery = String(event.detail?.q || '');
    root.querySelector('[data-chat-filter]').value = filterQuery;
    renderRooms();
  });
  window.rafaAdminChatLogout = async () => {
    const activeClient = client;
    client = null;
    activeUserId = null;
    selectedRoomId = null;
    if (activeClient) {
      try {
        await activeClient.logout(true);
      } finally {
        activeClient.stopClient();
      }
    }
    roomList.replaceChildren();
    timeline.replaceChildren();
    threadContent.hidden = true;
    threadEmpty.hidden = false;
    setDetailsVisibility(false);
    detailsPanel.hidden = false;
    workspace.dataset.selected = 'false';
    detailsName.textContent = 'Select a chat';
    detailsAvatar.textContent = 'C';
    detailsKind.textContent = 'Private team conversation';
    memberCount.textContent = '0';
    memberList.replaceChildren();
    messageInput.disabled = true;
    sendButton.disabled = true;
    newConversationButton.disabled = true;
    setStatus('Not connected', '');
  };
})();
