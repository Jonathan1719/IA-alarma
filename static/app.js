import {
  loadTracker, posesToTracks, classifyPossibleAction, containsThreatPhrase, containsSelfHarmPhrase,
  containsHelpPhrase, containsInsultPhrase, updateHelpGesture,
  scaledFrameDimensions, weaponsNearPerson, weaponsHeldInHand, persistentWeaponDetections,
  weaponAlertReady, drawPose, drawHands, updateIncidentEvents, hasSuddenMovement,
} from './tracker.js?v=help-signals-10';

const byId = id => document.getElementById(id);
const video = byId('video');
const plainVideo = byId('plainVideo');
const userVideo = byId('userVideo');
const overlay = byId('overlay');
const paint = overlay.getContext('2d');
const plainOverlay = byId('plainOverlay');
const plainPaint = plainOverlay.getContext('2d');
const processedFrame = document.createElement('canvas');
const processedPaint = processedFrame.getContext('2d');
const debugHands = new URLSearchParams(location.search).get('debugHands') === '1';
const status = byId('status');
const titles = {posible: 'Posible agresión', amenaza: 'Amenaza verbal', panico: 'Alarma de pánico'};
const authForm = byId('authForm');
let setupRequired = false;
let registrationKeyRequired = false;
let requiredRole;
let userSignupAvailable = false;
let userRegistrationMode = false;
let currentRole;
let currentEmail;
let whatsappRecipient;
let camera, microphone, audioContext, detector, detectorPromise, cameraRun = 0;
let cameraFacing = 'user', mirrorUserCamera = false, cameraSwitching = false;
let voiceEvidenceStream, voiceEvidenceRecorder, voiceEvidenceTimer;
let voiceEvidenceEnabled = false, voiceEvidenceCapturePromise;
const voiceEvidenceObjectUrls = new Set();
let cameraStarting = false, microphoneStarting = false, microphoneRun = 0;
let sensorsRun = 0;
let tracks = [], handLandmarks = [], weaponDetections = [], busy = false, pending;
let activeMotionDescription = '';
let trackingAlertTimeout;
let lastFrame = 0, lastVideo = -1, incidentEvents = [], lastAuto = -Infinity;
let performanceWindowStart, performanceFrameCount = 0;
let lastWeaponFrame = -Infinity, weaponFrames = 0, weaponAlerted = false;
let lastWeaponCandidates = [];
let weaponRequestPending = false, weaponRetryAt = 0, weaponRetryDelay = 1000;
let incidentActive = false, lastIncidentAt = -Infinity;
let locationWatch, currentLocation, lastKnownLocation, lastMapUpdate = 0;
const sensorReadings = {cam: undefined, gps: undefined, audio: undefined};
let lastReverseGeocodeAt = 0, lastReverseGeocodeLocation, reverseGeocodeSucceeded = false;
let reverseGeocodeInFlight = false;
let speechRecognition, speechEnabled = false, lastVoiceThreat = -Infinity, voiceThreats = [];
let lastHelpAt = -Infinity, helpGestureState = {};
let adminSignalsTimer, adminLiveTimer, chatPollingTimer;
let adminLiveBusy = false;
let liveShareAlertId, liveShareContinuous = false;
let liveShareStarting = false, liveShareStartRun = 0;
let liveShareRun = 0, liveShareTimer, liveShareReconnectTimer, liveFrameBusy = false;
let liveShareReconnectDelay = 1000;
let selectedChatEmail = '', chatMessagesSignature = '';
let adminNotificationsPrimed = false;
const seenAlertNotifications = new Set();
const seenMessageNotifications = new Set();
const liveFeedCards = new Map();
let emergencyContacts = [];
let editingContactId;
let adminRefreshTimer;
let sirenContext, sirenOscillator, sirenTimer, automaticAlarmTimeout, voiceConfirmationTimeout;
let alarmActive = false, alarmMode;
let antiSnatchEnabled = false;
const AUTOMATIC_ALARM_CLEAR_DELAY = 2500;
const INCIDENT_CONFIRMATION_WINDOW = 1500;
const INCIDENT_REARM_DELAY = 300;
const INCIDENT_CONFIRMATION_COUNT = 2;
const VOICE_THREAT_CONFIRMATION_WINDOW = 8000;
const VOICE_THREAT_CONFIRMATION_COUNT = 2;
const ACTION_LABELS = {
  defensa: 'Posible postura defensiva',
  bloqueo: 'Posible bloqueo',
  'golpe-dirigido': 'Posible golpe dirigido a otra persona',
  'impacto-posible': 'Posible golpe con contacto',
  'golpe-posible': 'Posible golpe o movimiento brusco',
};
const GPS_WARNING_ACCURACY = 91;
const LAST_LOCATION_MAX_AGE = 15 * 60 * 1000;

function whatsappUrl(number, message) {
  const digits = String(number || '').replace(/\D/g, '');
  const international = digits
    ? digits.startsWith('593') ? digits : `593${digits.replace(/^0/, '')}`
    : '';
  return `https://wa.me/${international}?text=${encodeURIComponent(message)}`;
}

function formatWhatsApp(number) {
  const digits = number.replace(/\D/g, '');
  const local = digits.startsWith('593') ? digits.slice(3) : digits.replace(/^0/, '');
  return `+593 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
}

function setSensorIndicator(name, state, message) {
  const indicator = byId(`${name}Indicator`);
  indicator.dataset.state = state;
  indicator.setAttribute('aria-label', `${name.toUpperCase()}: ${message}`);
  byId(`${name}IndicatorText`).textContent = message;
}

function setAlarmIndicator(state, message) {
  const indicator = byId('alarmState');
  indicator.dataset.state = state;
  indicator.textContent = message;
}

function setConfirmation(id, state, message) {
  const indicator = byId(id);
  indicator.dataset.state = state;
  indicator.textContent = message;
}

function speechButton() {
  return byId(currentRole === 'admin' ? 'speech' : 'userSpeech');
}

function setSpeechStatus(message) {
  byId(currentRole === 'admin' ? 'speechStatus' : 'userSpeechStatus').textContent = message;
}

function setVoiceConfirmation(state, message) {
  if (currentRole === 'admin') {
    setConfirmation('voiceConfirmation', state, message);
    return;
  }
  const confirmation = byId('userVoiceConfirmation');
  confirmation.dataset.state = state;
  confirmation.textContent = message;
}

function setCameraAnalysisStatus(message) {
  byId(currentRole === 'admin' ? 'tracking' : 'userDetectionStatus').textContent = message;
}

function setWeaponStatus(message) {
  byId(currentRole === 'admin' ? 'weaponStatus' : 'userWeaponStatus').textContent = message;
}

function setAntiSnatchMode(enabled) {
  antiSnatchEnabled = enabled;
  const button = byId('userAntiSnatch');
  button.textContent = enabled ? 'Desactivar modo antirrobo' : 'Activar modo antirrobo';
  button.setAttribute('aria-pressed', String(enabled));
  byId('userSnatchStatus').textContent = enabled
    ? 'Modo antirrobo activo: alarma inmediata ante movimiento brusco de brazo/cuerpo o acción agresiva probable.'
    : 'Modo antirrobo apagado.';
}

function showTrackingAlert() {
  const viewer = overlay.parentElement;
  viewer.classList.add('tracking-alert');
  clearTimeout(trackingAlertTimeout);
  trackingAlertTimeout = setTimeout(() => {
    viewer.classList.remove('tracking-alert');
    trackingAlertTimeout = undefined;
  }, 3500);
}

function updateDetectionAlertBox() {
  const alertBox = byId('detectionAlertBox');
  const alerts = weaponDetections.map(detection =>
    `${detection.label}${detection.heldInHand ? ' en la mano' : ''} · ${Math.round(detection.score * 100)}%`);
  if (activeMotionDescription) alerts.push(activeMotionDescription);
  if (!alerts.length) {
    alertBox.hidden = true;
    return;
  }
  byId('detectionAlertText').textContent = alerts.join(' · ');
  alertBox.hidden = false;
}

function clearTrackingAlert() {
  clearTimeout(trackingAlertTimeout);
  trackingAlertTimeout = undefined;
  overlay.parentElement.classList.remove('tracking-alert');
}

function markSensorReading(name, timestamp = Date.now()) {
  sensorReadings[name] = timestamp;
  renderSensorFreshness(name);
}

function renderSensorFreshness(name, now = Date.now()) {
  const timestamp = sensorReadings[name];
  const display = byId(`${name}Freshness`);
  if (!timestamp) {
    display.textContent = 'Sin lecturas';
    display.classList.add('stale');
    return;
  }
  const age = Math.max(0, Math.floor((now - timestamp) / 1000));
  display.textContent = age < 1 ? 'Actualizado ahora' : `Actualizado hace ${age} s`;
  display.classList.toggle('stale', age > (name === 'gps' ? 60 : 15));
}

function renderSensorFreshnessAll() {
  for (const name of Object.keys(sensorReadings)) renderSensorFreshness(name);
}

window.setInterval(renderSensorFreshnessAll, 1000);

function showWhatsAppFallback(statusNode, recipients, message, notice) {
  statusNode.replaceChildren(element(
    'span',
    notice || 'Mensaje preparado. Abre WhatsApp y pulsa Enviar:',
  ));
  const links = recipients.length
    ? recipients
    : [{name: 'elige destinatario', whatsapp: ''}];
  for (const recipient of links) {
    const link = element('a', ` Abrir WhatsApp (${recipient.name})`);
    link.href = whatsappUrl(recipient.whatsapp, message);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    statusNode.append(link);
  }
}

function makeWhatsAppMessage(subject, address, location) {
  const lines = [subject, `Dirección: ${address}`];
  if (location.lat !== undefined && location.lon !== undefined) {
    lines.push(`Mapa: https://www.google.com/maps?q=${location.lat},${location.lon}`);
  } else if (location.error) {
    lines.push(`Ubicación GPS no disponible: ${location.error}`);
  }
  return lines.join('\n');
}

function needsManualWhatsApp(delivery) {
  return /WhatsApp(?: \([^)]*\))?: (?:pendiente de envío manual|requiere|no se pudo conectar|error de red|Twilio rechazó|la API rechazó|configuración inválida|faltan variables)/i
    .test(delivery);
}

function renderContacts() {
  const container = byId('contacts');
  if (!emergencyContacts.length) {
    container.replaceChildren(element('p', 'No hay contactos registrados.'));
    return;
  }
  container.replaceChildren(...emergencyContacts.map(contact => {
    const item = element('div', '', 'contact-item');
    if (editingContactId === contact.id) {
      const form = element('form', '', 'contact-edit');
      const name = element('input');
      name.type = 'text';
      name.maxLength = 80;
      name.required = true;
      name.value = contact.name;
      name.setAttribute('aria-label', 'Nombre del contacto');
      const whatsapp = element('input');
      whatsapp.type = 'tel';
      whatsapp.inputMode = 'tel';
      whatsapp.maxLength = 20;
      whatsapp.required = true;
      whatsapp.value = formatWhatsApp(contact.whatsapp);
      whatsapp.setAttribute('aria-label', 'WhatsApp del contacto');
      const save = element('button', 'Guardar');
      save.type = 'submit';
      const cancel = element('button', 'Cancelar');
      cancel.type = 'button';
      cancel.onclick = () => {
        editingContactId = undefined;
        renderContacts();
      };
      form.append(name, whatsapp, save, cancel);
      form.onsubmit = event => updateEmergencyContact(event, contact, name, whatsapp);
      item.append(form);
      return item;
    }

    item.append(element('span', `${contact.name} · ${formatWhatsApp(contact.whatsapp)}`));
    const actions = element('div', '', 'contact-actions');
    const send = element('button', 'Enviar alerta por WhatsApp');
    send.type = 'button';
    send.onclick = () => sendContactAlert(contact, send);
    const edit = element('button', 'Editar');
    edit.type = 'button';
    edit.onclick = () => {
      editingContactId = contact.id;
      renderContacts();
    };
    const remove = element('button', 'Eliminar', 'danger');
    remove.type = 'button';
    remove.onclick = () => deleteEmergencyContact(contact);
    actions.append(send, edit, remove);
    item.append(actions);
    return item;
  }));
}

function shareLocationMessage(location) {
  const place = byId('address').value.trim() ||
    (location.lat !== undefined && location.lon !== undefined
      ? `${location.lat.toFixed(5)}, ${location.lon.toFixed(5)}`
      : 'Ubicación no disponible');
  const freshness = location.timestamp
    ? `Coordenada actualizada ${location.stale ? locationAge(location.timestamp) : 'hace ' + Math.max(0, Math.floor((Date.now() - location.timestamp) / 1000)) + ' s'}`
    : 'Coordenada no disponible';
  return `${makeWhatsAppMessage('Necesito ayuda. Mi ubicación:', place, location)}\n${freshness}`;
}

byId('copyMessage').onclick = async () => {
  const button = byId('copyMessage');
  button.disabled = true;
  byId('shareStatus').textContent = 'Preparando el mensaje de emergencia…';
  try {
    let location;
    if (lastKnownLocation && Date.now() - lastKnownLocation.timestamp <= LAST_LOCATION_MAX_AGE) {
      location = lastKnownLocation;
    } else {
      location = await position();
    }
    const message = shareLocationMessage(location || {});
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(message);
    } else {
      const input = element('textarea');
      input.value = message;
      input.style.position = 'fixed';
      input.style.opacity = '0';
      document.body.append(input);
      input.select();
      const copied = document.execCommand('copy');
      input.remove();
      if (!copied) throw new Error('El navegador no permitió copiar al portapapeles.');
    }
    byId('shareStatus').textContent = 'Mensaje copiado. Pégalo en el chat o llamada que necesites.';
  } catch (error) {
    byId('shareStatus').textContent =
      `No se pudo copiar el mensaje: ${error.message || 'portapapeles no disponible'}. Usa “Abrir WhatsApp” o llama al 911.`;
  } finally {
    button.disabled = false;
  }
};

async function runDiagnostics() {
  const button = byId('runDiagnostics');
  const results = byId('diagnosticResults');
  button.disabled = true;
  results.hidden = false;
  results.replaceChildren(element('li', 'Consultando permisos locales…'));

  const checks = [
    {
      name: 'Cámara',
      permission: 'camera',
      active: Boolean(camera?.getVideoTracks().some(track => track.readyState === 'live')),
    },
    {
      name: 'Micrófono / voz',
      permission: 'microphone',
      active: Boolean(microphone?.getAudioTracks().some(track => track.readyState === 'live') || speechEnabled),
    },
    {
      name: 'Ubicación',
      permission: 'geolocation',
      active: Boolean(lastKnownLocation &&
        Date.now() - lastKnownLocation.timestamp <= 60 * 1000),
    },
  ];

  const entries = [];
  for (const check of checks) {
    let permissionState = 'no consultable';
    try {
      if (navigator.permissions?.query) {
        permissionState = (await navigator.permissions.query({name: check.permission})).state;
      }
    } catch {
      permissionState = 'no compatible';
    }
    let state = permissionState === 'denied' ? 'error' : 'warning';
    let activity = check.active ? 'hay lectura activa' : 'sin lectura activa';
    if (permissionState === 'granted' && check.active) {
      state = 'active';
      activity = 'permiso concedido y lectura activa';
    } else if (permissionState === 'granted') {
      activity = 'permiso concedido, pero falta lectura reciente';
    } else if (permissionState === 'denied') {
      activity = 'permiso denegado en el navegador';
    }
    const entry = element('li', `${check.name}: ${permissionState} · ${activity}`);
    entry.dataset.state = state;
    entries.push(entry);
  }

  results.replaceChildren(...entries);
  results.append(element(
    'li',
    'Prueba local solamente: no activa la sirena, no guarda alertas y no envía mensajes.',
    'diagnostic-note',
  ));
  button.disabled = false;
}

byId('runDiagnostics').onclick = runDiagnostics;

async function sendContactAlert(contact, button) {
  button.disabled = true;
  const statusText = byId('shareStatus');
  let location;
  let address = 'Ubicación no disponible';
  statusText.textContent = `Preparando mensaje para ${contact.name}…`;
  try {
    location = await position();
    address = byId('address').value.trim() || 'Ubicación no disponible';
  } catch {
    location = {};
  }
  showWhatsAppFallback(statusText, [contact], makeWhatsAppMessage(
    'Alarma de pánico activada', address, location,
  ), `Mensaje preparado para ${contact.name}. Abre WhatsApp y pulsa Enviar:`);
  button.disabled = false;
}

async function addEmergencyContact(event) {
  event.preventDefault();
  const name = byId('contactName').value.trim();
  const whatsapp = byId('contactWhatsapp').value.trim();
  if (!name || !whatsapp) {
    byId('contactStatus').textContent = 'Completa el nombre y el WhatsApp del contacto.';
    return;
  }
  try {
    const response = await fetch('/api/emergency-contacts', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name, whatsapp}),
    });
    const contact = await response.json();
    if (!response.ok) throw new Error(contact.error || 'No se pudo agregar el contacto');
    emergencyContacts.push(contact);
    emergencyContacts.sort((a, b) => a.name.localeCompare(b.name));
    renderContacts();
    byId('contactForm').reset();
    byId('contactStatus').textContent = `Contacto ${contact.name} agregado.`;
  } catch (error) {
    byId('contactStatus').textContent = error.message;
  }
}

async function updateEmergencyContact(event, contact, nameInput, whatsappInput) {
  event.preventDefault();
  const name = nameInput.value.trim();
  const whatsapp = whatsappInput.value.trim();
  if (!name || !whatsapp) {
    byId('contactStatus').textContent = 'Completa el nombre y el WhatsApp del contacto.';
    return;
  }
  try {
    const response = await fetch(`/api/emergency-contacts/${contact.id}`, {
      method: 'PUT',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({name, whatsapp}),
    });
    const updated = await response.json();
    if (!response.ok) throw new Error(updated.error || 'No se pudo actualizar el contacto');
    emergencyContacts = emergencyContacts.map(item => item.id === contact.id ? updated : item)
      .sort((a, b) => a.name.localeCompare(b.name));
    editingContactId = undefined;
    renderContacts();
    byId('contactStatus').textContent = `Contacto ${updated.name} actualizado.`;
  } catch (error) {
    byId('contactStatus').textContent = error.message || 'No se pudo actualizar el contacto.';
  }
}

async function deleteEmergencyContact(contact) {
  if (!confirm(`¿Eliminar a ${contact.name} de los contactos de emergencia?`)) return;
  try {
    const response = await fetch(`/api/emergency-contacts/${contact.id}`, {method: 'DELETE'});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo eliminar el contacto');
    emergencyContacts = emergencyContacts.filter(item => item.id !== contact.id);
    renderContacts();
    byId('contactStatus').textContent = `Contacto ${contact.name} eliminado.`;
  } catch (error) {
    byId('contactStatus').textContent = error.message || 'No se pudo eliminar el contacto.';
  }
}
function showAuthMode(setup, requireRegistrationKey = false, role = requiredRole) {
  setupRequired = setup;
  registrationKeyRequired = setup && requireRegistrationKey;
  const canRegisterUser = role === 'user' && userSignupAvailable && !setup;
  const creatingUser = canRegisterUser && userRegistrationMode;
  byId('authView').hidden = false;
  byId('appView').hidden = true;
  byId('logout').hidden = true;
  byId('alertRecipient').hidden = true;
  byId('authTitle').textContent = setup
    ? 'Crear cuenta administradora'
    : creatingUser
      ? 'Crear cuenta de usuario'
    : role === 'admin'
      ? 'Acceso de administrador'
      : role === 'user'
        ? 'Acceso de usuario'
        : 'Iniciar sesión';
  byId('authHelp').textContent = setup
    ? registrationKeyRequired
      ? 'Ingresa el código de configuración inicial junto con tus datos para crear la primera cuenta.'
      : 'Registra tu correo, una contraseña y el WhatsApp que recibirá las alertas. Usa preferentemente el formato internacional +593 9XX XXX XXX.'
    : creatingUser
      ? 'Tu cuenta se activará al registrarte. Al iniciar sesión y permitir la cámara, se compartirá en vivo con el administrador; podrás detenerla en cualquier momento. El administrador verá tu nombre y correo, nunca tu contraseña.'
    : role === 'user'
      ? userSignupAvailable
        ? 'Inicia sesión o crea una cuenta. Al permitir la cámara, se compartirá en vivo con el administrador mientras estés conectado; podrás detenerla en cualquier momento.'
        : 'El administrador debe configurar la aplicación antes de crear cuentas de usuario.'
      : role === 'admin'
        ? 'Inicia sesión para abrir el panel de administración.'
        : 'Accede para activar el monitoreo y las alertas.';
  byId('userNameField').hidden = !creatingUser;
  byId('authName').required = creatingUser;
  byId('whatsappField').hidden = !setup;
  byId('authWhatsapp').required = setup;
  byId('registrationKeyField').hidden = !registrationKeyRequired;
  byId('authRegistrationKey').required = registrationKeyRequired;
  byId('authPassword').autocomplete = setup || creatingUser ? 'new-password' : 'current-password';
  byId('authSubmit').textContent = setup || creatingUser ? 'Crear cuenta' : 'Iniciar sesión';
  byId('authModeToggle').hidden = !canRegisterUser;
  byId('authModeToggle').textContent = userRegistrationMode
    ? 'Ya tengo cuenta · Iniciar sesión'
    : 'Crear cuenta de usuario';
}

async function loadSession() {
  const retry = byId('authRetry');
  retry.hidden = true;
  byId('authStatus').textContent = '';
  try {
    const response = await fetch('/api/session', {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error(`El servidor respondió HTTP ${response.status}`);
    const session = await response.json();
    requiredRole = session.required_role;
    userSignupAvailable = session.user_signup_available === true;
    if (session.authenticated) {
      currentRole = session.role;
      currentEmail = session.account.email;
      document.body.dataset.role = currentRole;
      byId('authView').hidden = true;
      byId('appView').hidden = false;
      byId('logout').hidden = false;
      const isAdmin = currentRole === 'admin';
      for (const section of document.querySelectorAll('.admin-only')) {
        section.hidden = !isAdmin;
      }
      byId('userView').hidden = isAdmin;
      byId('roleBadge').textContent = isAdmin ? 'Administrador' : 'Usuario';
      byId('roleBadge').hidden = false;
      byId('dashboardTitle').textContent = isAdmin
        ? 'Panel de administración'
        : 'Mi seguridad';
      byId('dashboardIntro').textContent = isAdmin
        ? 'Seguimiento local, alertas, cámaras de usuarios conectados y mensajes directos.'
        : 'Tu cámara y ubicación se muestran aquí. Al permitir la cámara, se comparte en vivo con el administrador mientras estés conectado; puedes detenerla cuando quieras.';
      byId('alertRecipient').hidden = !isAdmin;
      byId('mic').hidden = !isAdmin;
      byId('speech').hidden = !isAdmin;
      byId('speechStatus').hidden = !isAdmin;
      document.querySelector('.level').hidden = !isAdmin;
      byId('camera').hidden = !isAdmin;
      if (isAdmin) {
        whatsappRecipient = session.account.whatsapp;
        byId('alertRecipient').textContent =
          `Alertas al WhatsApp: ${formatWhatsApp(whatsappRecipient)}`;
        byId('primaryContactInfo').textContent =
          `Los mensajes se preparan para ${formatWhatsApp(whatsappRecipient)} y los contactos agregados. Debes abrir cada chat y pulsar Enviar.`;
        byId('whatsappMode').dataset.mode = 'manual';
        byId('whatsappMode').textContent =
          'Envío manual: abre WhatsApp y confirma Enviar en cada chat.';
        emergencyContacts = session.contacts || [];
        renderContacts();
        updateMap();
        startAdminRealtime();
        void refresh();
        await Promise.all([startSensors(), loadUsers()]);
        clearInterval(adminRefreshTimer);
        adminRefreshTimer = setInterval(() => {
          if (currentRole === 'admin' && !busy) {
            void refresh();
            void loadUsers();
          }
        }, 15000);
      } else {
        clearInterval(adminRefreshTimer);
        emergencyContacts = [];
        setAntiSnatchMode(true);
        prepareAlarmAudio();
        startUserChatPolling();
        await enableCamera();
        startSpeechRecognition();
        const voiceEvidenceSaved = localStorage.getItem(voiceEvidencePreferenceKey()) === 'true';
        byId('userVoiceEvidenceConsent').checked = voiceEvidenceSaved;
        void renderLocalVoiceEvidence();
        if (voiceEvidenceSaved) {
          void enableVoiceEvidence().catch(error => {
            byId('userVoiceEvidenceConsent').checked = false;
            byId('userVoiceEvidenceStatus').textContent =
              `No se pudo activar la grabación de evidencia: ${error.message || 'error'}.`;
          });
        }
        updateMap();
      }
    } else {
      currentRole = undefined;
      currentEmail = undefined;
      userRegistrationMode = false;
      delete document.body.dataset.role;
      showAuthMode(session.setup_required, session.setup_key_required, requiredRole);
    }
  } catch (error) {
    currentRole = undefined;
    currentEmail = undefined;
    userSignupAvailable = false;
    userRegistrationMode = false;
    delete document.body.dataset.role;
    showAuthMode(false);
    byId('authStatus').textContent =
      `No se pudo consultar el servidor (${error.message || 'error de red'}). Comprueba que el servicio siga ejecutándose.`;
    retry.hidden = false;
  }
}

byId('authModeToggle').onclick = () => {
  userRegistrationMode = !userRegistrationMode;
  byId('authStatus').textContent = '';
  showAuthMode(setupRequired, registrationKeyRequired, requiredRole);
};

authForm.onsubmit = async event => {
  event.preventDefault();
  const submit = byId('authSubmit');
  submit.disabled = true;
  byId('authStatus').textContent = '';
  const creatingUser = requiredRole === 'user' && userRegistrationMode && userSignupAvailable;
  const payload = {
    email: byId('authEmail').value,
    password: byId('authPassword').value,
  };
  byId('authRetry').onclick = loadSession;
  if (setupRequired) {
    payload.whatsapp = byId('authWhatsapp').value;
    if (registrationKeyRequired) {
      payload.registration_key = byId('authRegistrationKey').value;
    }
  }
  if (creatingUser) payload.name = byId('authName').value;
  try {
    const endpoint = setupRequired
      ? '/api/register'
      : creatingUser
        ? '/api/register-user'
        : '/api/login';
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo iniciar sesión');
    authForm.reset();
    await loadSession();
  } catch (error) {
    byId('authStatus').textContent = error.message || 'No se pudo iniciar sesión.';
  } finally {
    submit.disabled = false;
  }
};

byId('logout').onclick = async () => {
  clearInterval(adminRefreshTimer);
  clearInterval(adminSignalsTimer);
  clearInterval(adminLiveTimer);
  clearInterval(chatPollingTimer);
  if (currentRole === 'user') await stopVoiceEvidence();
  if (liveShareAlertId || liveShareContinuous || liveShareStarting) {
    void stopLiveSharing(false);
  }
  currentRole = undefined;
  delete document.body.dataset.role;
  sensorsRun++;
  setAntiSnatchMode(false);
  disableCamera();
  disableMic();
  stopSpeechRecognition();
  deactivateAlarm();
  lastKnownLocation = undefined;
  await fetch('/api/logout', {method: 'POST'});
  await loadSession();
};

function disableCamera() {
  cameraRun++;
  clearTrackingAlert();
  video.removeEventListener('resize', syncOverlaySize);
  cameraSwitching = false;
  if (currentRole === 'user') {
    if (liveShareAlertId || liveShareContinuous || liveShareStarting || liveShareReconnectTimer) {
      void stopLiveSharing(true, 'Cámara detenida; ya no se comparte con el administrador.');
    }
    setAntiSnatchMode(false);
    byId('userSnatchStatus').textContent = 'Modo antirrobo apagado: cámara detenida.';
  }
  camera?.getTracks().forEach(track => track.stop());
  stopLocationWatch();
  camera = undefined;
  video.srcObject = null;
  plainVideo.srcObject = null;
  userVideo.srcObject = null;
  tracks = [];
  handLandmarks = [];
  helpGestureState = {};
  weaponDetections = [];
  activeMotionDescription = '';
  updateDetectionAlertBox();
  incidentEvents = [];
  incidentActive = false;
  lastIncidentAt = -Infinity;
  lastFrame = 0;
  lastVideo = -1;
  lastWeaponFrame = -Infinity;
  weaponFrames = 0;
  weaponAlerted = false;
  lastWeaponCandidates = [];
  weaponRetryAt = 0;
  weaponRetryDelay = 1000;
  performanceWindowStart = undefined;
  performanceFrameCount = 0;
  paint.clearRect(0, 0, overlay.width, overlay.height);
  plainPaint.clearRect(0, 0, plainOverlay.width, plainOverlay.height);
  byId('placeholder').hidden = false;
  byId('camState').textContent = 'Apagada';
  byId('camState').classList.remove('is-live');
  byId('userCamState').textContent = 'Apagada';
  byId('plainCameraPlaceholder').hidden = false;
  byId('userCameraPlaceholder').hidden = false;
  setSensorIndicator('cam', 'off', 'Apagada');
  byId('camera').textContent = 'Activar cámara';
  byId('trackingPerformance').textContent = 'Análisis IA apagado.';
  setWeaponStatus('Detector de objetos apagado.');
  setCameraAnalysisStatus('Análisis IA apagado.');
}

function syncOverlaySize(source = video) {
  if (!source || typeof source.videoWidth !== 'number') source = video;
  if (!source.videoWidth || !source.videoHeight) return;
  const maxDimension = currentRole === 'user' ? 480 : 640;
  const dimensions = scaledFrameDimensions(source.videoWidth, source.videoHeight, maxDimension);
  if (processedFrame.width !== dimensions.width || processedFrame.height !== dimensions.height) {
    processedFrame.width = dimensions.width;
    processedFrame.height = dimensions.height;
  }
  if (source === video) {
    if (overlay.width !== video.videoWidth || overlay.height !== video.videoHeight) {
      overlay.width = video.videoWidth;
      overlay.height = video.videoHeight;
    }
    if (plainVideo.videoWidth && plainVideo.videoHeight
        && (plainOverlay.width !== plainVideo.videoWidth
          || plainOverlay.height !== plainVideo.videoHeight)) {
      plainOverlay.width = plainVideo.videoWidth;
      plainOverlay.height = plainVideo.videoHeight;
    }
    overlay.parentElement.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
  } else {
    userVideo.parentElement.style.aspectRatio = `${userVideo.videoWidth} / ${userVideo.videoHeight}`;
  }
}

async function enableCamera() {
  if (camera || cameraStarting) return;
  cameraStarting = true;
  const button = byId('camera');
  button.disabled = true;
  setSensorIndicator('cam', 'pending', 'Solicitando permiso');
  const run = ++cameraRun;
  try {
    prepareAlarmAudio();
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('MediaDevices no disponible');
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {facingMode: {ideal: cameraFacing}, width: {ideal: 960}},
        audio: false,
      });
    } catch (error) {
      if (error.name === 'OverconstrainedError') {
        stream = await navigator.mediaDevices.getUserMedia({video: true, audio: false});
      } else {
        throw error;
      }
    }
    if (run !== cameraRun) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    camera = stream;
    if (currentRole === 'user') {
      cameraFacing = stream.getVideoTracks()[0].getSettings?.().facingMode || cameraFacing;
    }
    camera.getVideoTracks()[0].addEventListener('ended', () => {
      if (run === cameraRun && camera === stream) disableCamera();
    });
    if (currentRole === 'admin') {
      video.srcObject = camera;
      plainVideo.srcObject = camera;
      await Promise.all([video.play(), plainVideo.play()]);
    } else {
      userVideo.srcObject = camera;
      await userVideo.play();
    }
    if (run !== cameraRun) return;
    if (currentRole === 'admin') {
      syncOverlaySize();
      video.addEventListener('resize', syncOverlaySize);
      byId('placeholder').hidden = true;
      byId('camState').textContent = 'En vivo';
      byId('camState').classList.add('is-live');
      byId('plainCameraPlaceholder').hidden = true;
      byId('trackingPerformance').textContent = 'Preparando análisis IA…';
      byId('weaponStatus').textContent =
        'Detector local OWLv2: si no está en caché, el primer análisis descargará el modelo (~620 MB).';
    } else {
      syncOverlaySize(userVideo);
      updateUserCameraModeButtons();
      byId('userCameraPlaceholder').hidden = true;
      byId('userDetectionStatus').textContent =
        'Cargando seguimiento corporal y detector de armas…';
      setWeaponStatus(
        'OWLv2 busca pistolas, rifles, escopetas, cuchillos, machetes, espadas y hachas. La primera ejecución puede descargar ~620 MB en el servidor.',
      );
    }
    byId('userCamState').textContent = 'En vivo';
    setSensorIndicator('cam', 'active', 'En vivo');
    button.textContent = currentRole === 'admin' ? 'Apagar cámara' : 'Cámara activa';
    button.disabled = currentRole !== 'admin';
    startLocationWatch();
    if (currentRole === 'admin') {
      setCameraAnalysisStatus('Cargando seguimiento de cuerpo completo y manos…');
      byId('userLocationStatus').textContent =
        'Cámara en vivo en este dispositivo. Permite la ubicación para compartirla al pedir ayuda.';
    }
    loadDetection(run);
    if (currentRole === 'user') {
      const sharingDisabled = localStorage.getItem(
        `alerta-live-share-disabled:${currentEmail}`,
      ) === 'true';
      byId('userStartLiveShare').hidden = !sharingDisabled;
      if (sharingDisabled) {
        byId('userLiveStatus').textContent =
          'La cámara está activa, pero no se comparte con el administrador.';
      } else {
        void startContinuousLiveSharing();
      }
    }
  } catch (error) {
    if (run !== cameraRun) return;
    disableCamera();
    setSensorIndicator(
      'cam',
      error?.name === 'NotAllowedError' ? 'denied' : 'error',
      error?.name === 'NotAllowedError' ? 'Permiso denegado' : 'Error de cámara',
    );
    const message = error?.name === 'NotAllowedError'
      ? 'Permiso denegado. Permite la cámara en el icono del candado del navegador.'
      : error?.name === 'NotFoundError'
        ? 'No se encontró una cámara. Conecta o habilita una cámara.'
        : error?.name === 'NotReadableError'
          ? 'La cámara está ocupada por otra aplicación. Ciérrala y vuelve a intentarlo.'
          : 'No se pudo abrir la cámara. Usa localhost, Chrome/Edge y revisa el permiso.';
    setCameraAnalysisStatus(message);
    byId('userLocationStatus').textContent = message;
    return;
  } finally {
    cameraStarting = false;
    button.disabled = currentRole !== 'admin' && Boolean(camera);
  }
}

function updateUserCameraModeButtons() {
  byId('userSwitchCamera').textContent = cameraFacing === 'user'
    ? 'Cambiar a cámara trasera'
    : 'Cambiar a cámara frontal';
  byId('userToggleMirror').textContent = mirrorUserCamera
    ? 'Mostrar imagen normal'
    : 'Invertir imagen';
  userVideo.classList.toggle('mirrored', mirrorUserCamera);
}

async function switchUserCamera() {
  if (currentRole !== 'user' || !camera || cameraSwitching) return;
  const previousFacing = cameraFacing;
  const nextFacing = previousFacing === 'user' ? 'environment' : 'user';
  const previousStream = camera;
  const run = cameraRun;
  cameraSwitching = true;
  camera = undefined;
  userVideo.srcObject = null;
  previousStream.getTracks().forEach(track => track.stop());
  try {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: {facingMode: {exact: nextFacing}, width: {ideal: 960}},
        audio: false,
      });
    } catch (error) {
      if (!['OverconstrainedError', 'NotFoundError'].includes(error.name)) throw error;
      stream = await navigator.mediaDevices.getUserMedia({video: true, audio: false});
    }
    if (run !== cameraRun || currentRole !== 'user') {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    userVideo.srcObject = stream;
    await userVideo.play();
    camera = stream;
    const actualFacing = stream.getVideoTracks()[0].getSettings?.().facingMode;
    cameraFacing = actualFacing || nextFacing;
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      if (run === cameraRun && camera === stream) disableCamera();
    });
    syncOverlaySize(userVideo);
    updateUserCameraModeButtons();
    byId('userCamState').textContent = 'En vivo';
  } catch (error) {
    if (run === cameraRun && currentRole === 'user') {
      try {
        const restored = await navigator.mediaDevices.getUserMedia({
          video: {facingMode: {ideal: previousFacing}, width: {ideal: 960}},
          audio: false,
        });
        if (run === cameraRun && currentRole === 'user') {
          camera = restored;
          userVideo.srcObject = restored;
          await userVideo.play();
          restored.getVideoTracks()[0].addEventListener('ended', () => {
            if (run === cameraRun && camera === restored) disableCamera();
          });
          syncOverlaySize(userVideo);
          updateUserCameraModeButtons();
        } else {
          restored.getTracks().forEach(track => track.stop());
        }
      } catch (restoreError) {
        disableCamera();
        byId('userCameraPlaceholder').textContent =
          `No se pudo reabrir la cámara: ${restoreError.message || 'error del dispositivo'}`;
      }
      byId('userLiveStatus').textContent =
        `No se pudo cambiar de cámara: ${error.message || 'cámara no disponible'}.`;
    }
  } finally {
    cameraSwitching = false;
  }
}

async function loadDetection(run) {
  try {
    detectorPromise ??= Promise.race([
      loadTracker(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Tiempo agotado')), 25000)),
    ]);
    detector = await detectorPromise;
    if (run === cameraRun) {
      setCameraAnalysisStatus(currentRole === 'admin' && debugHands
        ? 'Diagnóstico activo: los puntos magenta muestran lo que detecta el modelo.'
        : currentRole === 'admin'
          ? 'Aleja la cámara para encuadrar a la persona de pies a cabeza. Seguimiento corporal azul activo (hasta 3 personas y 6 manos).'
          : 'Seguimiento corporal activo (hasta 3 personas y 6 manos). La vista sigue siendo normal.');
      setWeaponStatus(
        'OWLv2 busca pistolas, rifles, escopetas, cuchillos, machetes, espadas y hachas. La primera ejecución puede descargar ~620 MB en el servidor.',
      );
    }
  } catch {
    detectorPromise = undefined;
    if (run === cameraRun) {
      setCameraAnalysisStatus(
        'Modelo no disponible. Revisa internet y vuelve a encender la cámara.',
      );
      setWeaponStatus('No se pudo iniciar el seguimiento para analizar objetos.');
    }
  }
}

byId('camera').onclick = () => {
  if (camera) disableCamera();
  else enableCamera();
};
byId('userSwitchCamera').onclick = () => void switchUserCamera();
byId('userToggleMirror').onclick = () => {
  mirrorUserCamera = !mirrorUserCamera;
  updateUserCameraModeButtons();
};

async function requestWeaponDetections(run, poseTracks) {
  weaponRequestPending = true;
  try {
    const image = await new Promise(resolve => {
      processedFrame.toBlob(resolve, 'image/jpeg', 0.65);
    });
    if (!image) throw new Error('No se pudo preparar el cuadro JPEG.');
    const response = await fetch('/api/detect-objects', {
      method: 'POST',
      headers: {'Content-Type': 'image/jpeg'},
      body: image,
      signal: AbortSignal.timeout(120000),
    });
    const responseText = await response.text();
    let payload;
    try {
      payload = JSON.parse(responseText);
    } catch {
      throw new Error(`El servidor respondió HTTP ${response.status} sin JSON válido.`);
    }
    if (!response.ok) {
      if (response.status === 403 && /solo para el administrador/i.test(payload.error || '')) {
        throw new Error(
          'El servidor sigue ejecutando una versión anterior. Reinicia app.py y recarga esta página.',
        );
      }
      throw new Error(payload.error || `Error HTTP ${response.status}.`);
    }
    if (run !== cameraRun) return;
    weaponRetryAt = 0;
    weaponRetryDelay = 1000;
    if (!Array.isArray(payload.detections) || payload.detections.some(detection =>
      !detection || typeof detection.label !== 'string' || !Number.isFinite(detection.score)
      || !detection.box
      || !['left', 'top', 'right', 'bottom'].every(key => Number.isFinite(detection.box[key])))) {
      throw new Error('El servidor devolvió detecciones con formato no válido.');
    }
    const credibleDetections = payload.detections.filter(detection => detection.score >= 0.45);
    const nearbyWeapons = weaponsNearPerson(
      credibleDetections,
      poseTracks,
      processedFrame.width,
      processedFrame.height,
    );
    const nearbySet = new Set(nearbyWeapons);
    const weaponsInHand = weaponsHeldInHand(
      credibleDetections,
      handLandmarks,
      processedFrame.width,
      processedFrame.height,
    );
    const inHandSet = new Set(weaponsInHand);
    weaponDetections = credibleDetections.map(detection => ({
      ...detection,
      nearPerson: nearbySet.has(detection),
      heldInHand: inHandSet.has(detection),
    }));
    const alertCandidates = weaponDetections;
    const confirmedWeapons = persistentWeaponDetections(
      lastWeaponCandidates,
      alertCandidates,
    );
    lastWeaponCandidates = alertCandidates;
    updateDetectionAlertBox();
    if (weaponDetections.length) {
      weaponFrames = confirmedWeapons.length ? Math.min(weaponFrames + 1, 2) : 1;
      const description = weaponDetections.map(detection =>
        `${detection.label}${detection.heldInHand ? ' en la mano' : detection.nearPerson ? ' cerca de una persona' : ''}`).join(', ');
      const immediateRisk = nearbyWeapons.length > 0;
      const alertReason = weaponDetections.some(detection => detection.heldInHand)
        ? `Posible arma en la mano: ${description}. Verifica visualmente.`
        : immediateRisk
          ? `Posible riesgo: arma cerca del cuerpo de una persona (${description}). Verifica visualmente.`
          : `Posible arma u objeto cortante detectado: ${description}. Verifica visualmente.`;
      setWeaponStatus(immediateRisk
        ? `Posible riesgo inmediato: ${description}. Verifica visualmente.`
        : `Posible arma u objeto cortante detectado: ${description}.`);
      if (weaponAlertReady(weaponFrames)) {
        showTrackingAlert();
        signalAutomaticThreat(alertReason);
        if (!weaponAlerted) {
          weaponAlerted = true;
          setWeaponStatus(alertReason);
          if (!busy && !pending && performance.now() - lastAuto > 20000) {
            lastAuto = performance.now();
            createAlert(currentRole === 'admin' ? 'posible' : 'panico', alertReason);
          }
        }
      } else {
        weaponAlerted = false;
        setWeaponStatus(
          `Posible ${description}; verificando en otro cuadro para evitar falsas alarmas.`,
        );
      }
    } else {
      weaponFrames = 0;
      weaponAlerted = false;
      lastWeaponCandidates = [];
      updateDetectionAlertBox();
      setWeaponStatus('Sin detección de arma en el último cuadro; no garantiza ausencia.');
    }
  } catch (error) {
    if (run === cameraRun) {
      weaponDetections = [];
      lastWeaponCandidates = [];
      updateDetectionAlertBox();
      weaponFrames = 0;
      weaponAlerted = false;
      const delay = weaponRetryDelay;
      const outdatedServer = error.message.includes('versión anterior');
      weaponRetryAt = outdatedServer ? Infinity : performance.now() + delay;
      if (!outdatedServer) weaponRetryDelay = Math.min(delay * 2, 15000);
      const reason = error.name === 'TimeoutError' || error.name === 'AbortError'
        ? 'El detector OWLv2 tardó más de 120 segundos'
        : error instanceof TypeError && error.message === 'Failed to fetch'
          ? 'No se pudo conectar con el servidor de detección'
          : `Falló la detección OWLv2: ${error.message || 'error de inferencia'}`;
      setWeaponStatus(outdatedServer
        ? reason
        : `${reason}. Reintentando en ${Math.ceil(delay / 1000)} s.`);
    }
  } finally {
    weaponRequestPending = false;
  }
}

function disableMic() {
  microphoneRun++;
  const old = audioContext;
  audioContext = undefined;
  if (old) old.close().catch(() => {});
  microphone?.getTracks().forEach(track => track.stop());
  microphone = undefined;
  byId('mic').textContent = 'Activar micrófono';
  byId('level').value = 0;
  setSensorIndicator(
    'audio',
    speechEnabled ? 'active' : 'off',
    speechEnabled ? 'Voz activa' : 'Inactivo',
  );
}

async function enableMic() {
  if (microphone || microphoneStarting) return;
  microphoneStarting = true;
  const button = byId('mic');
  button.disabled = true;
  setSensorIndicator('audio', 'pending', 'Solicitando permiso');
  const run = ++microphoneRun;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({audio: true, video: false});
    if (run !== microphoneRun) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    microphone = stream;
    microphone.getAudioTracks()[0].addEventListener('ended', disableMic, {once: true});
    button.textContent = 'Apagar micrófono';
    setSensorIndicator('audio', 'active', 'Micrófono activo');
    const context = audioContext = new AudioContext();
    context.resume().then(() => {
      if (run !== microphoneRun || context !== audioContext || !microphone) return;
      const analyzer = context.createAnalyser();
      context.createMediaStreamSource(microphone).connect(analyzer);
      const samples = new Float32Array(analyzer.fftSize);
      function measure() {
        if (context !== audioContext) return;
        analyzer.getFloatTimeDomainData(samples);
        markSensorReading('audio');
        const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
        byId('level').value = Math.min(1, 3 * rms);
        requestAnimationFrame(measure);
      }
      measure();
    }).catch(() => {
      if (run !== microphoneRun || context !== audioContext) return;
      audioContext = undefined;
      context.close().catch(() => {});
      status.textContent = 'Micrófono activo; el medidor de audio no está disponible en este navegador.';
    });
  } catch {
    if (run !== microphoneRun) return;
    disableMic();
    setSensorIndicator(
      'audio',
      'denied',
      'Permiso denegado',
    );
    status.textContent = 'No se pudo abrir el micrófono. Revisa el permiso y el dispositivo.';
  } finally {
    microphoneStarting = false;
    button.disabled = false;
  }
}

function stopSpeechRecognition() {
  speechEnabled = false;
  clearTimeout(voiceConfirmationTimeout);
  voiceConfirmationTimeout = undefined;
  voiceThreats = [];
  setVoiceConfirmation('off', 'Voz: sin amenaza confirmada.');
  if (speechRecognition) {
    try {
      speechRecognition.stop();
    } catch (error) {
      if (error.name !== 'InvalidStateError') throw error;
    }
  }
  speechRecognition = undefined;
  const button = speechButton();
  if (button) button.textContent = 'Activar detección de amenazas por voz';
  if (currentRole === 'user') setSpeechStatus('Reconocimiento de voz detenido.');
  setSensorIndicator(
    'audio',
    microphone ? 'active' : 'off',
    microphone ? 'Micrófono activo' : 'Inactivo',
  );
}

function registerHelpRequest(source, details, silent = false) {
  const now = performance.now();
  if (now - lastHelpAt < 20000) return;
  lastHelpAt = now;
  voiceThreats = [];
  clearTimeout(voiceConfirmationTimeout);
  setVoiceConfirmation('confirmed', `Ayuda detectada por ${source}.`);
  if (currentRole === 'user') {
    byId('userHandSignalStatus').textContent = source === 'gesto'
      ? 'Señal reconocida. Aviso silencioso enviado al administrador.'
      : 'Solicitud de ayuda reconocida por voz.';
  }
  if (!silent) signalAutomaticThreat(`Solicitud de ayuda reconocida por ${source}.`);
  if (!busy && !pending) createAlert('panico', details);
}

function voiceEvidencePreferenceKey() {
  return `alerta-voice-evidence-enabled:${currentEmail}`;
}

function openVoiceEvidenceStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('alerta-voice-evidence', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('clips', {keyPath: 'alertId'});
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('No se pudo abrir el almacenamiento local.'));
  });
}

async function saveLocalVoiceEvidence(alertId, blob) {
  const db = await openVoiceEvidenceStore();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('clips', 'readwrite');
    transaction.objectStore('clips').put({
      alertId,
      created: new Date().toISOString(),
      blob,
    });
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error || new Error('No se pudo guardar el audio en este teléfono.'));
    };
  });
}

async function readLocalVoiceEvidence() {
  const db = await openVoiceEvidenceStore();
  return new Promise((resolve, reject) => {
    const request = db.transaction('clips', 'readonly').objectStore('clips').getAll();
    request.onsuccess = () => {
      db.close();
      resolve(request.result.sort((left, right) => right.created.localeCompare(left.created)));
    };
    request.onerror = () => {
      db.close();
      reject(request.error || new Error('No se pudieron leer los audios guardados.'));
    };
  });
}

async function deleteLocalVoiceEvidence(alertId) {
  const db = await openVoiceEvidenceStore();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('clips', 'readwrite');
    transaction.objectStore('clips').delete(alertId);
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error || new Error('No se pudo borrar el audio local.'));
    };
  });
}

async function clearLocalVoiceEvidence() {
  const db = await openVoiceEvidenceStore();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('clips', 'readwrite');
    transaction.objectStore('clips').clear();
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error || new Error('No se pudieron borrar los audios locales.'));
    };
  });
}

async function renderLocalVoiceEvidence() {
  const container = byId('userVoiceEvidenceList');
  for (const url of voiceEvidenceObjectUrls) URL.revokeObjectURL(url);
  voiceEvidenceObjectUrls.clear();
  try {
    const clips = await readLocalVoiceEvidence();
    container.replaceChildren();
    for (const clip of clips) {
      const item = element('article');
      item.append(element('p', new Date(clip.created).toLocaleString('es-EC'), 'meta'));
      const audio = element('audio');
      audio.controls = true;
      audio.preload = 'none';
      audio.src = URL.createObjectURL(clip.blob);
      voiceEvidenceObjectUrls.add(audio.src);
      const remove = element('button', 'Eliminar clip del teléfono y del panel');
      remove.type = 'button';
      remove.onclick = () => void deleteVoiceEvidence(clip.alertId);
      item.append(audio, remove);
      container.append(item);
    }
    if (!clips.length) {
      container.append(element('p', 'No hay clips de audio guardados en este dispositivo.', 'hint'));
    }
  } catch (error) {
    container.replaceChildren(element(
      'p',
      `No se pudo leer el almacenamiento local: ${error.message || 'error'}.`,
      'hint',
    ));
  }
}

async function parseJsonResponse(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`El servidor respondió HTTP ${response.status} sin JSON válido.`);
  }
}

async function enableVoiceEvidence() {
  if (currentRole !== 'user') return;
  if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Este navegador no permite grabar clips de audio.');
  }
  if (!voiceEvidenceStream) {
    byId('userVoiceEvidenceStatus').textContent =
      'Solicitando permiso del micrófono para grabar clips de evidencia.';
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {echoCancellation: true, noiseSuppression: true},
      video: false,
    });
    voiceEvidenceStream = stream;
    stream.getAudioTracks()[0].addEventListener('ended', () => {
      if (voiceEvidenceStream !== stream) return;
      voiceEvidenceStream = undefined;
      voiceEvidenceEnabled = false;
      byId('userVoiceEvidenceConsent').checked = false;
      let preferenceError;
      try {
        localStorage.removeItem(voiceEvidencePreferenceKey());
      } catch (error) {
        preferenceError = error;
      }
      byId('userVoiceEvidenceStatus').textContent =
        preferenceError
          ? `Se perdió el acceso al micrófono y no se pudo borrar la preferencia: ${preferenceError.message || 'error'}.`
          : 'Se perdió el acceso al micrófono; no se grabarán clips.';
    }, {once: true});
  }
  try {
    localStorage.setItem(voiceEvidencePreferenceKey(), 'true');
  } catch (error) {
    const stream = voiceEvidenceStream;
    voiceEvidenceStream = undefined;
    stream?.getTracks().forEach(track => track.stop());
    throw new Error(`No se pudo guardar tu preferencia de privacidad: ${error.message || 'error'}`);
  }
  voiceEvidenceEnabled = true;
  byId('userVoiceEvidenceConsent').checked = true;
  byId('userVoiceEvidenceStatus').textContent =
    'Activado: solo se graba un clip visible de hasta 10 s tras un insulto o amenaza detectados.';
}

async function stopVoiceEvidence(clearPreference = false) {
  voiceEvidenceEnabled = false;
  let preferenceError;
  if (clearPreference) {
    try {
      localStorage.removeItem(voiceEvidencePreferenceKey());
    } catch (error) {
      preferenceError = error;
    }
  }
  if (voiceEvidenceTimer) clearTimeout(voiceEvidenceTimer);
  voiceEvidenceTimer = undefined;
  if (voiceEvidenceRecorder?.state === 'recording') voiceEvidenceRecorder.stop();
  if (voiceEvidenceCapturePromise) {
    try {
      await voiceEvidenceCapturePromise;
    } catch (error) {
      byId('userVoiceEvidenceStatus').textContent =
        `No se pudo terminar el clip: ${error.message || 'error'}.`;
    }
  }
  const stream = voiceEvidenceStream;
  voiceEvidenceStream = undefined;
  stream?.getTracks().forEach(track => track.stop());
  byId('userVoiceEvidenceConsent').checked = false;
  byId('userVoiceEvidenceStop').hidden = true;
  if (preferenceError) throw preferenceError;
}

async function captureVoiceEvidence(alertId, alertPromise) {
  if (currentRole !== 'user' || !voiceEvidenceEnabled || !voiceEvidenceStream) return;
  if (voiceEvidenceRecorder?.state === 'recording') {
    byId('userVoiceEvidenceStatus').textContent =
      'Ya se está grabando un clip de evidencia.';
    return;
  }
  let localSaved = false;
  try {
    const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
      .find(type => MediaRecorder.isTypeSupported?.(type) === true);
    const recorder = mimeType
      ? new MediaRecorder(voiceEvidenceStream, {mimeType})
      : new MediaRecorder(voiceEvidenceStream);
    const chunks = [];
    const finished = new Promise((resolve, reject) => {
      recorder.ondataavailable = event => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onstop = () => resolve(new Blob(chunks, {
        type: recorder.mimeType || 'audio/webm',
      }));
      recorder.onerror = event => reject(event.error || new Error('Falló la grabación.'));
    });
    voiceEvidenceRecorder = recorder;
    recorder.start(250);
    byId('userVoiceEvidenceStop').hidden = false;
    byId('userVoiceEvidenceStatus').classList.add('voice-evidence-recording');
    byId('userVoiceEvidenceStatus').textContent =
      'Grabando clip de evidencia (máximo 10 s). Puedes detenerlo antes.';
    voiceEvidenceTimer = setTimeout(() => {
      if (recorder.state === 'recording') recorder.stop();
    }, 10_000);
    const blob = await finished;
    if (voiceEvidenceTimer) clearTimeout(voiceEvidenceTimer);
    voiceEvidenceTimer = undefined;
    voiceEvidenceRecorder = undefined;
    byId('userVoiceEvidenceStop').hidden = true;
    byId('userVoiceEvidenceStatus').classList.remove('voice-evidence-recording');
    if (!blob.size) throw new Error('La grabación no produjo audio.');
    try {
      await saveLocalVoiceEvidence(alertId, blob);
      localSaved = true;
      await renderLocalVoiceEvidence();
    } catch (error) {
      byId('userVoiceEvidenceStatus').textContent =
        `No se pudo guardar la copia del teléfono: ${error.message || 'error'}.`;
    }
    const savedAlertId = await alertPromise;
    if (!savedAlertId) {
      byId('userVoiceEvidenceStatus').textContent =
        localSaved
          ? 'Clip guardado en este teléfono; la alerta no se guardó, por lo que no se compartió.'
          : 'La alerta no se guardó y tampoco se pudo guardar el clip localmente.';
      return;
    }
    if (blob.size > 1_500_000) {
      throw new Error('El clip excede el límite de 1.5 MB y no se compartió.');
    }
    const response = await fetch(`/api/alert-audio?alert_id=${encodeURIComponent(alertId)}`, {
      method: 'POST',
      headers: {'Content-Type': blob.type || 'audio/webm'},
      body: blob,
      signal: AbortSignal.timeout(15000),
    });
    const result = await parseJsonResponse(response);
    if (!response.ok) throw new Error(result.error || `Error HTTP ${response.status}`);
    byId('userVoiceEvidenceStatus').textContent = localSaved
      ? 'Clip guardado en este teléfono y compartido con el administrador.'
      : 'Clip compartido con el administrador; no se pudo guardar la copia local.';
  } catch (error) {
    byId('userVoiceEvidenceStop').hidden = true;
    byId('userVoiceEvidenceStatus').classList.remove('voice-evidence-recording');
    byId('userVoiceEvidenceStatus').textContent =
      localSaved
        ? `Clip guardado en este teléfono, pero no se pudo compartir: ${error.message || 'error'}.`
        : `No se pudo completar el clip de evidencia: ${error.message || 'error'}.`;
  } finally {
    if (voiceEvidenceRecorder?.state !== 'recording') voiceEvidenceRecorder = undefined;
    if (voiceEvidenceTimer) clearTimeout(voiceEvidenceTimer);
    voiceEvidenceTimer = undefined;
  }
}

function startVoiceEvidenceRecording(alertId, alertPromise) {
  if (currentRole !== 'user' || !voiceEvidenceEnabled) return;
  const task = captureVoiceEvidence(alertId, alertPromise);
  voiceEvidenceCapturePromise = task;
  const clearTask = () => {
    if (voiceEvidenceCapturePromise === task) voiceEvidenceCapturePromise = undefined;
  };
  task.then(clearTask, clearTask);
}

async function deleteVoiceEvidence(alertId, confirmDeletion = true) {
  if (confirmDeletion && !window.confirm(
    '¿Eliminar este clip del teléfono y del panel del administrador? Esta acción no se puede deshacer.',
  )) return;
  let serverError;
  try {
    const response = await fetch(`/api/alert-audio/${encodeURIComponent(alertId)}`, {
      method: 'DELETE',
    });
    const result = await parseJsonResponse(response);
    if (!response.ok) throw new Error(result.error || `Error HTTP ${response.status}`);
  } catch (error) {
    serverError = error;
  }
  try {
    await deleteLocalVoiceEvidence(alertId);
    await renderLocalVoiceEvidence();
    byId('userVoiceEvidenceStatus').textContent = serverError
      ? `Se borró la copia del teléfono, pero no se pudo confirmar el borrado del servidor: ${serverError.message || 'error'}.`
      : 'Clip eliminado del teléfono y del panel del administrador.';
    return !serverError;
  } catch (error) {
    byId('userVoiceEvidenceStatus').textContent =
      `No se pudo borrar la copia local: ${error.message || 'error'}.`;
    return false;
  }
}

function startSpeechRecognition() {
  if (speechEnabled) return;
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    setSpeechStatus('Este navegador no ofrece reconocimiento de voz en español.');
    setSensorIndicator('audio', microphone ? 'warning' : 'error', 'Voz no disponible');
    return;
  }
  const recognition = new Recognition();
  speechRecognition = recognition;
  speechEnabled = true;
  recognition.lang = 'es-EC';
  recognition.continuous = true;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  const button = speechButton();
  if (button) button.textContent = 'Detener detección de voz';
  setSpeechStatus('Solicitando permiso para reconocer voz…');
  recognition.onstart = () => {
    setSpeechStatus('Escuchando amenazas y solicitudes de ayuda. No se guardan grabaciones.');
    setSensorIndicator('audio', 'active', 'Escuchando');
    markSensorReading('audio');
  };
  recognition.onresult = event => {
    markSensorReading('audio');
    for (let index = event.resultIndex; index < event.results.length; index++) {
      const result = event.results[index];
      const transcript = result[0].transcript.trim().slice(0, 250);
      if (result.isFinal && containsSelfHarmPhrase(transcript)) {
        voiceThreats = [];
        clearTimeout(voiceConfirmationTimeout);
        setVoiceConfirmation('confirmed', 'Voz: posible autolesión detectada.');
        signalAutomaticThreat('Posible autolesión reconocida por voz; verifica y pide ayuda.');
        if (!busy && !pending && performance.now() - lastVoiceThreat > 20000) {
          lastVoiceThreat = performance.now();
          createAlert('panico', 'Frase de posible autolesión reconocida por voz.');
        }
        continue;
      }
      if (result.isFinal && containsHelpPhrase(transcript)) {
        registerHelpRequest('voz', `Solicitud de ayuda reconocida por voz: ${transcript}`);
        continue;
      }
      if (result.isFinal && containsInsultPhrase(transcript)) {
        const now = performance.now();
        voiceThreats = [];
        clearTimeout(voiceConfirmationTimeout);
        setVoiceConfirmation('confirmed', 'Voz: posible insulto detectado.');
        signalAutomaticThreat('Posible insulto detectado por reconocimiento de voz; verifica la situación.');
        if (!busy && !pending && now - lastVoiceThreat > 20000) {
          lastVoiceThreat = now;
          const alertId = crypto.randomUUID();
          const alertPromise = createAlert(
            currentRole === 'admin' ? 'amenaza' : 'panico',
            `Posible insulto detectado por voz: ${transcript}`,
            alertId,
          );
          startVoiceEvidenceRecording(alertId, alertPromise);
        }
        continue;
      }
      if (result.isFinal && containsThreatPhrase(transcript)) {
        const now = performance.now();
        voiceThreats = voiceThreats.filter(time => now - time < VOICE_THREAT_CONFIRMATION_WINDOW);
        voiceThreats.push(now);
        clearTimeout(voiceConfirmationTimeout);
        if (voiceThreats.length < VOICE_THREAT_CONFIRMATION_COUNT) {
          setVoiceConfirmation('confirming', 'Voz: 1/2 · esperando confirmación.');
          voiceConfirmationTimeout = setTimeout(() => {
            voiceThreats = [];
            setVoiceConfirmation('off', 'Voz: sin amenaza confirmada.');
          }, VOICE_THREAT_CONFIRMATION_WINDOW);
          continue;
        }
        voiceThreats = [];
        setVoiceConfirmation('confirmed', 'Voz: amenaza confirmada.');
        signalAutomaticThreat('Alarma activada automáticamente por amenaza verbal detectada.');
        if (!busy && !pending && now - lastVoiceThreat > 20000) {
          lastVoiceThreat = now;
          const alertId = crypto.randomUUID();
          const alertPromise = createAlert(
            currentRole === 'admin' ? 'amenaza' : 'panico',
            transcript,
            alertId,
          );
          startVoiceEvidenceRecording(alertId, alertPromise);
        }
      }
    }
  };
  recognition.onerror = event => {
    const fatal = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'];
    setSpeechStatus(event.error === 'not-allowed' || event.error === 'service-not-allowed'
      ? 'Permiso de micrófono denegado. Permítelo en el navegador y vuelve a activar la detección.'
      : `Reconocimiento de voz: ${event.error}.`);
    setSensorIndicator(
      'audio',
      event.error === 'not-allowed' || event.error === 'service-not-allowed' ? 'denied' : 'warning',
      event.error === 'not-allowed' || event.error === 'service-not-allowed'
        ? 'Permiso denegado'
        : 'Error de reconocimiento',
    );
    if (fatal.includes(event.error)) {
      speechEnabled = false;
      if (button) button.textContent = 'Activar detección de voz';
    }
  };
  recognition.onend = () => {
    if (!speechEnabled || speechRecognition !== recognition) return;
    setTimeout(() => {
      if (!speechEnabled || speechRecognition !== recognition) return;
      try {
        recognition.start();
      } catch (error) {
        if (error.name === 'InvalidStateError') return;
        speechEnabled = false;
        speechRecognition = undefined;
        if (button) button.textContent = 'Activar detección de voz';
        setSpeechStatus('No se pudo reiniciar el reconocimiento. Vuelve a activarlo.');
        setSensorIndicator('audio', microphone ? 'warning' : 'error', 'Reconocimiento detenido');
      }
    }, 750);
  };
  try {
    recognition.start();
  } catch {
    speechEnabled = false;
    speechRecognition = undefined;
    if (button) button.textContent = 'Activar detección de voz';
    setSpeechStatus('No se pudo iniciar automáticamente. Pulsa Activar detección de voz para reintentar.');
    setSensorIndicator('audio', microphone ? 'warning' : 'error', 'No se pudo iniciar');
  }
}

function toggleSpeechRecognition() {
  if (speechEnabled) {
    stopSpeechRecognition();
  } else {
    startSpeechRecognition();
  }
}

byId('speech').onclick = toggleSpeechRecognition;
byId('userSpeech').onclick = toggleSpeechRecognition;
byId('userVoiceEvidenceConsent').onchange = event => {
  if (event.target.checked) {
    void enableVoiceEvidence().catch(error => {
      event.target.checked = false;
      byId('userVoiceEvidenceStatus').textContent =
        `No se pudo activar la grabación: ${error.message || 'error'}.`;
    });
  } else {
    void stopVoiceEvidence(true).then(() => {
      byId('userVoiceEvidenceStatus').textContent = 'Grabación de evidencia apagada.';
    }).catch(error => {
      byId('userVoiceEvidenceStatus').textContent =
        `Se apagó la grabación, pero no se pudo guardar la preferencia: ${error.message || 'error'}.`;
    });
  }
};
byId('userVoiceEvidenceStop').onclick = () => {
  if (voiceEvidenceRecorder?.state === 'recording') voiceEvidenceRecorder.stop();
};
byId('clearVoiceEvidenceLocal').onclick = async () => {
  if (!window.confirm(
    '¿Eliminar todos los clips guardados en este teléfono y en el panel admin? Esta acción no se puede deshacer.',
  )) return;
  let serverResult;
  let serverError;
  try {
    const response = await fetch('/api/alert-audio', { method: 'DELETE' });
    serverResult = await parseJsonResponse(response);
    if (!response.ok) throw new Error(serverResult.error || `Error HTTP ${response.status}`);
  } catch (error) {
    serverError = error;
  }
  try {
    await clearLocalVoiceEvidence();
    await renderLocalVoiceEvidence();
    byId('userVoiceEvidenceStatus').textContent = serverError
      ? `Se borraron los clips del teléfono, pero no se pudo confirmar el borrado del servidor: ${serverError.message || 'error'}.`
      : `Se borraron ${serverResult.deleted} clips del servidor y los clips guardados en este teléfono.`;
  } catch (error) {
    byId('userVoiceEvidenceStatus').textContent =
      `No se pudieron borrar todos los clips del teléfono: ${error.message || 'error'}.`;
  }
};

byId('mic').onclick = () => {
  if (microphone) {
    disableMic();
    return;
  }
  enableMic();
};

function startSensors() {
  const run = ++sensorsRun;
  return (async () => {
    await enableCamera();
    if (run !== sensorsRun) return;
    await enableMic();
    if (run !== sensorsRun) return;
    if (!speechEnabled) startSpeechRecognition();
  })();
}

function animate(now) {
  requestAnimationFrame(animate);
  const source = currentRole === 'admin' ? video : userVideo;
  if (!camera || source.readyState < 2) return;
  try {
    const analysisInterval = currentRole === 'user' ? 200 : 100;
    if (detector && now - lastFrame >= analysisInterval && source.currentTime !== lastVideo) {
      syncOverlaySize(source);
      processedPaint.drawImage(source, 0, 0, processedFrame.width, processedFrame.height);
      handLandmarks = detector.hands.detectForVideo(processedFrame, now).landmarks;
      const helpGesture = updateHelpGesture(helpGestureState, handLandmarks, now);
      helpGestureState = helpGesture.state;
      if (helpGesture.detected) {
        registerHelpRequest(
          'gesto',
          'Señal manual de ayuda reconocida: palma abierta, pulgar recogido y puño cerrado.',
          currentRole === 'user',
        );
      }
      const poseResult = detector.pose.detectForVideo(processedFrame, now);
      const poseLandmarks = poseResult.landmarks || [];
      markSensorReading('cam');
      tracks = posesToTracks(poseLandmarks, tracks, (now - lastFrame) / 1000);
      lastFrame = now;
      lastVideo = source.currentTime;
      performanceFrameCount++;
      if (performanceWindowStart === undefined) performanceWindowStart = now;
      if (now - performanceWindowStart >= 1000) {
        const analysisRate = performanceFrameCount * 1000 / (now - performanceWindowStart);
        if (currentRole === 'admin') {
          byId('trackingPerformance').textContent =
            `Análisis IA: ${analysisRate.toFixed(1)} cuadros/s · ${processedFrame.width}×${processedFrame.height} px`;
        } else {
          byId('userDetectionStatus').textContent =
            `Seguimiento activo: ${analysisRate.toFixed(1)} cuadros/s.`;
        }
        performanceWindowStart = now;
        performanceFrameCount = 0;
      }
      if (!weaponRequestPending && now >= weaponRetryAt && now - lastWeaponFrame >= 1000) {
        lastWeaponFrame = now;
        setWeaponStatus(
          'Analizando un cuadro con OWLv2; el primer uso puede tardar por la descarga del modelo.',
        );
        void requestWeaponDetections(cameraRun, tracks);
      }
      const fullBodyDetected = tracks.some(track =>
        [0, 11, 12, 23, 24, 25, 26, 27, 28].every(index => track.landmarks[index]));
      const trackingMessage = !tracks.length
        ? 'No se detecta el cuerpo. Aleja la cámara y encuadra a la persona de pies a cabeza.'
        : fullBodyDetected
          ? 'Cuerpo completo detectado: esqueleto azul activo.'
          : 'Pose parcial detectada. Aleja la cámara y encuadra cabeza, torso y piernas.';
      if (currentRole === 'admin') {
        const trackingStatus = byId('tracking');
        if (trackingStatus.textContent !== trackingMessage) {
          trackingStatus.textContent = trackingMessage;
        }
      }
      const action = classifyPossibleAction(tracks);
      activeMotionDescription = ACTION_LABELS[action] || '';
      updateDetectionAlertBox();
      if (currentRole === 'admin') {
        const alarmableAction = Boolean(action && action !== 'defensa');
        const confirmation = updateIncidentEvents(
          {events: incidentEvents, active: incidentActive, lastEvent: lastIncidentAt},
          alarmableAction,
          now,
          INCIDENT_CONFIRMATION_WINDOW,
          INCIDENT_REARM_DELAY,
        );
        incidentEvents = confirmation.events;
        incidentActive = confirmation.active;
        lastIncidentAt = confirmation.lastEvent;
        if (incidentEvents.length >= INCIDENT_CONFIRMATION_COUNT) {
          incidentEvents = [];
          showTrackingAlert();
          if (alarmableAction) {
            signalAutomaticThreat(`${activeMotionDescription} detectado por cámara.`);
          }
          setConfirmation(
            'motionConfirmation',
            alarmableAction ? 'confirmed' : 'confirming',
            `Movimiento: ${activeMotionDescription.toLocaleLowerCase()}.`,
          );
          if (!busy && !pending && now - lastAuto > 20000) {
            lastAuto = now;
            createAlert('posible', `${activeMotionDescription} detectado por cámara.`);
          }
        } else {
          setConfirmation(
            'motionConfirmation',
            action ? 'confirming' : 'off',
            action ? `Movimiento: ${activeMotionDescription.toLocaleLowerCase()}.` : 'Movimiento: sin amenaza detectada.',
          );
        }
      } else if (helpGesture.detected) {
        byId('userSnatchStatus').textContent = 'Señal de ayuda reconocida. Aviso silencioso enviado al administrador.';
      } else if (helpGesture.pending) {
        byId('userSnatchStatus').textContent = 'Señal de ayuda en curso; completa palma abierta → pulgar recogido → puño.';
      } else if (antiSnatchEnabled &&
          (hasSuddenMovement(tracks) || Boolean(action && action !== 'defensa'))) {
        const message = action
          ? `${activeMotionDescription}. Posible agresión o arrebato; verifica la situación.`
          : 'Movimiento brusco de brazo o cuerpo detectado. Posible agresión o arrebato; verifica la situación.';
        byId('userSnatchStatus').textContent = message;
        signalAutomaticThreat(message);
        if (!busy && !pending && now - lastAuto > 20000) {
          lastAuto = now;
          createAlert('panico', message);
        }
      } else {
        byId('userSnatchStatus').textContent = antiSnatchEnabled
          ? 'Modo antirrobo activo: esperando un movimiento brusco o una acción agresiva probable.'
          : 'Modo antirrobo apagado.';
      }
    }
  } catch {
    detector = detectorPromise = undefined;
    tracks = [];
    handLandmarks = [];
    helpGestureState = {};
    activeMotionDescription = '';
    updateDetectionAlertBox();
    incidentEvents = [];
    incidentActive = false;
    clearTrackingAlert();
    setCameraAnalysisStatus('Se interrumpió el seguimiento. Reinicia la cámara.');
    if (currentRole === 'admin') {
      byId('trackingPerformance').textContent = 'Análisis IA interrumpido.';
    }
  }
  if (currentRole === 'admin') {
    paint.clearRect(0, 0, overlay.width, overlay.height);
    drawPose(paint, tracks);
    drawHands(paint, handLandmarks, debugHands, false);
    plainPaint.clearRect(0, 0, plainOverlay.width, plainOverlay.height);
  }
}
requestAnimationFrame(animate);

function position() {
  return new Promise(resolve => {
    if (currentLocation && Date.now() - currentLocation.timestamp < 30000) {
      return resolve({
        lat: currentLocation.lat,
        lon: currentLocation.lon,
        accuracy: currentLocation.accuracy,
        timestamp: currentLocation.timestamp,
      });
    }
    if (!navigator.geolocation) {
      return resolve(useLastKnownLocation('Este navegador no permite obtener la ubicación.'));
    }
    byId('locationStatus').textContent = 'Intentando obtener una coordenada actual…';
    setSensorIndicator('gps', 'pending', 'Actualizando ubicación');
    const expiry = setTimeout(() => finish(
      useLastKnownLocation('La ubicación tardó demasiado.'),
    ), 9000);
    const finish = value => { clearTimeout(expiry); resolve(value); };
    navigator.geolocation.getCurrentPosition(
      ({coords}) => {
        currentLocation = {
          lat: coords.latitude,
          lon: coords.longitude,
          accuracy: coords.accuracy,
          timestamp: Date.now(),
        };
        lastKnownLocation = currentLocation;
        byId('userLocationStatus').textContent =
          `Ubicación actualizada hace unos segundos · ±${Math.round(coords.accuracy)} m.`;
        updateMap();
        updateLocationIndicator(currentLocation);
        updateAddressFromLocation(currentLocation);
        finish({
          lat: currentLocation.lat,
          lon: currentLocation.lon,
          accuracy: currentLocation.accuracy,
          timestamp: currentLocation.timestamp,
        });
      },
      error => {
        const message = locationErrorMessage(error);
        finish(useLastKnownLocation(message));
      },
      {enableHighAccuracy: false, timeout: 8000, maximumAge: 15000},
    );
  });
}

function locationAge(timestamp) {
  const age = Math.max(0, Date.now() - timestamp);
  if (age < 60000) return 'hace menos de 1 min';
  return `hace ${Math.floor(age / 60000)} min`;
}

function updateLocationIndicator(location) {
  const accuracy = Number.isFinite(location.accuracy) ? Math.round(location.accuracy) : undefined;
  const lowAccuracy = accuracy !== undefined && accuracy > GPS_WARNING_ACCURACY;
  const description = accuracy === undefined ? 'Precisión desconocida' : `±${accuracy} m`;
  setSensorIndicator(
    'gps',
    lowAccuracy ? 'warning' : 'active',
    lowAccuracy ? `Precisión baja ${description}` : description,
  );
  markSensorReading('gps', location.timestamp);
  byId('locationStatus').textContent = lowAccuracy
    ? `Ubicación actualizada con precisión baja (${description}); puede estar lejos del punto real.`
    : `Ubicación actualizada (precisión ${description}).`;
  updateNetworkStatus();
}

function useLastKnownLocation(reason) {
  const location = lastKnownLocation;
  if (!location || Date.now() - location.timestamp > LAST_LOCATION_MAX_AGE) {
    currentLocation = undefined;
    byId('address').value = '';
    byId('addressStatus').textContent = 'No hay una coordenada reciente para mostrar.';
    const message = `${reason} No hay una coordenada reciente guardada en esta sesión.`;
    byId('locationStatus').textContent = message;
    const denied = reason.includes('Ubicación bloqueada');
    setSensorIndicator(
      'gps',
      denied ? 'denied' : 'error',
      denied ? 'Permiso denegado' : 'Sin ubicación válida',
    );
    updateMap();
    updateNetworkStatus();
    return {error: message};
  }
  currentLocation = location;
  updateMap();
  const age = locationAge(location.timestamp);
  const accuracy = Number.isFinite(location.accuracy)
    ? ` · precisión ±${Math.round(location.accuracy)} m`
    : '';
  if (!byId('address').value) {
    byId('address').value = `${location.lat.toFixed(5)}, ${location.lon.toFixed(5)}`;
    byId('userAddress').value = byId('address').value;
    byId('addressStatus').textContent = 'Mostrando las coordenadas de la última ubicación válida.';
  }
  byId('locationStatus').textContent =
    `${reason} Se usará la última coordenada válida ${age}${accuracy}.`;
  const denied = reason.includes('Ubicación bloqueada');
  setSensorIndicator(
    'gps',
    denied ? 'denied' : 'warning',
    `${denied ? 'Permiso denegado · ' : 'Última '} ${age}`,
  );
  updateNetworkStatus();
  return {
    lat: location.lat,
    lon: location.lon,
    accuracy: location.accuracy,
    timestamp: location.timestamp,
    stale: true,
    error: `Sin señal GPS; se usa la última ubicación válida (${age}).`,
  };
}

function distanceMeters(first, second) {
  const radians = value => value * Math.PI / 180;
  const latitudeDelta = radians(second.lat - first.lat);
  const longitudeDelta = radians(second.lon - first.lon);
  const value = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(first.lat)) * Math.cos(radians(second.lat)) *
    Math.sin(longitudeDelta / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

async function updateAddressFromLocation(location) {
  const movedEnough = !lastReverseGeocodeLocation ||
    distanceMeters(lastReverseGeocodeLocation, location) >= 250;
  if (reverseGeocodeInFlight ||
      (reverseGeocodeSucceeded && !movedEnough) ||
      Date.now() - lastReverseGeocodeAt < 60000) {
    return;
  }
  reverseGeocodeInFlight = true;
  lastReverseGeocodeAt = Date.now();
  lastReverseGeocodeLocation = {lat: location.lat, lon: location.lon};
  reverseGeocodeSucceeded = false;
  const address = byId('address');
  address.value = `${location.lat.toFixed(5)}, ${location.lon.toFixed(5)}`;
  byId('userAddress').value = address.value;
  byId('addressStatus').textContent = 'Buscando el nombre del lugar o la dirección…';
  try {
    const response = await fetch('/api/geocode', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({lat: location.lat, lon: location.lon}),
      cache: 'no-store',
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo consultar la dirección');
    if (currentLocation?.lat !== location.lat || currentLocation?.lon !== location.lon) return;
    address.value = result.address;
    byId('userAddress').value = result.address;
    reverseGeocodeSucceeded = true;
    byId('addressStatus').textContent =
      'Dirección aproximada obtenida de OpenStreetMap.';
  } catch (error) {
    if (currentLocation?.lat !== location.lat || currentLocation?.lon !== location.lon) return;
    byId('addressStatus').textContent =
      `${error.message || 'No se pudo obtener la dirección'}. Se muestran las coordenadas.`;
    byId('userLocationStatus').textContent =
      'No se pudo obtener la dirección; se muestran las coordenadas actuales.';
    const network = byId('networkStatus');
    network.dataset.state = 'warning';
    network.textContent = 'No se pudo consultar OpenStreetMap; se conserva el enlace y las coordenadas para compartir.';
  } finally {
    reverseGeocodeInFlight = false;
  }
}

function locationErrorMessage(error) {
  if (error.code === error.PERMISSION_DENIED) {
    return 'Ubicación bloqueada: permite el acceso a la ubicación para este sitio en el navegador y recarga la página.';
  }
  if (error.code === error.POSITION_UNAVAILABLE) {
    return 'El dispositivo no proporcionó ubicación. Activa sus servicios de ubicación y vuelve a intentarlo.';
  }
  return 'La búsqueda de ubicación tardó demasiado. Activa los servicios de ubicación del dispositivo y vuelve a intentarlo.';
}

function updateMap() {
  const map = byId('liveMap');
  const openMap = byId('openMap');
  const placeholder = byId('mapPlaceholder');
  if (!currentLocation) {
    map.hidden = true;
    openMap.hidden = true;
    placeholder.hidden = false;
    byId('userMap').hidden = true;
    byId('userOpenMap').hidden = true;
    byId('userMapPlaceholder').hidden = false;
    return;
  }
  const query = `${currentLocation.lat},${currentLocation.lon}`;
  map.src = `https://maps.google.com/maps?q=${encodeURIComponent(query)}&ll=${query}&z=17&output=embed`;
  map.hidden = false;
  placeholder.hidden = true;
  map.title = 'Mapa de tu ubicación actual';
  openMap.href = `https://www.google.com/maps?q=${query}`;
  openMap.textContent = 'Abrir mi ubicación actual en Google Maps';
  openMap.hidden = false;
  const userMap = byId('userMap');
  userMap.src = `https://maps.google.com/maps?q=${encodeURIComponent(query)}&ll=${query}&z=17&output=embed`;
  userMap.hidden = false;
  byId('userMapPlaceholder').hidden = true;
  byId('userOpenMap').href = `https://www.google.com/maps?q=${query}`;
  byId('userOpenMap').hidden = false;
}

function updateNetworkStatus() {
  const indicator = byId('networkStatus');
  if (navigator.onLine) {
    indicator.dataset.state = 'active';
    indicator.textContent =
      'Red disponible. Si falla el mapa o WhatsApp, se ofrece la última ubicación válida y envío manual.';
    return;
  }
  indicator.dataset.state = 'warning';
  indicator.textContent = lastKnownLocation
    ? `Sin conexión de red. Se conserva la última coordenada válida (${locationAge(lastKnownLocation.timestamp)}); WhatsApp puede quedar pendiente.`
    : 'Sin conexión de red ni ubicación válida guardada; WhatsApp y el mapa requieren conexión.';
}

window.addEventListener('online', updateNetworkStatus);
window.addEventListener('offline', updateNetworkStatus);
updateNetworkStatus();

function stopLocationWatch() {
  if (locationWatch !== undefined) navigator.geolocation.clearWatch(locationWatch);
  locationWatch = undefined;
  currentLocation = undefined;
  lastMapUpdate = 0;
  lastReverseGeocodeLocation = undefined;
  lastReverseGeocodeAt = 0;
  reverseGeocodeSucceeded = false;
  byId('address').value = '';
  byId('userAddress').value = '';
  byId('addressStatus').textContent = 'La dirección aparecerá al obtener la ubicación.';
  byId('userLocationStatus').textContent = 'Ubicación en vivo apagada.';
  byId('location').textContent = 'Activar ubicación en vivo';
  byId('locationStatus').textContent = 'Ubicación en vivo apagada.';
  setSensorIndicator('gps', 'off', 'Inactivo');
  updateMap();
}

function startLocationWatch() {
  if (!navigator.geolocation) {
    byId('locationStatus').textContent = 'Este navegador no permite obtener la ubicación.';
    setSensorIndicator('gps', 'error', 'No disponible');
    return;
  }
  if (locationWatch !== undefined) {
    stopLocationWatch();
    return;
  }
  byId('location').textContent = 'Detener ubicación en vivo';
  byId('locationStatus').textContent = 'Esperando permiso y ubicación del dispositivo…';
  setSensorIndicator('gps', 'pending', 'Buscando ubicación');
  locationWatch = navigator.geolocation.watchPosition(({coords}) => {
    currentLocation = {
      lat: coords.latitude,
      lon: coords.longitude,
      accuracy: coords.accuracy,
      timestamp: Date.now(),
    };
    lastKnownLocation = currentLocation;
    markSensorReading('gps', currentLocation.timestamp);
    updateAddressFromLocation(currentLocation);
    updateLocationIndicator(currentLocation);
    byId('locationStatus').textContent +=
      ` Coordenadas: ${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)}.`;
    if (!lastMapUpdate || Date.now() - lastMapUpdate >= 15000) {
      updateMap();
      lastMapUpdate = Date.now();
    }
  }, error => {
    if (locationWatch !== undefined) navigator.geolocation.clearWatch(locationWatch);
    locationWatch = undefined;
    lastReverseGeocodeLocation = undefined;
    lastReverseGeocodeAt = 0;
    reverseGeocodeSucceeded = false;
    byId('location').textContent = 'Activar ubicación en vivo';
    useLastKnownLocation(locationErrorMessage(error));
    if (!lastKnownLocation || Date.now() - lastKnownLocation.timestamp > LAST_LOCATION_MAX_AGE) {
      byId('address').value = '';
      byId('userAddress').value = '';
      byId('addressStatus').textContent = 'No hay una dirección porque no se recibió ubicación.';
      byId('userLocationStatus').textContent = 'No hay una ubicación reciente disponible.';
    } else {
      byId('addressStatus').textContent = 'Mostrando la dirección de la última coordenada válida.';
      byId('userAddress').value = byId('address').value;
      byId('userLocationStatus').textContent =
        'Sin señal actual; mostrando la última ubicación válida recibida.';
    }
    updateMap();
  }, {enableHighAccuracy: true, maximumAge: 5000, timeout: 60000});
}

byId('location').onclick = startLocationWatch;

byId('shareLocation').onclick = async () => {
  const button = byId('shareLocation');
  button.disabled = true;
  byId('shareStatus').textContent = 'Obteniendo ubicación para preparar el mensaje…';
  let location;
  let address = 'Ubicación no disponible';
  try {
    location = await position();
    address = byId('address').value.trim() || 'Ubicación no disponible';
  } catch {
    location = {};
  }
  showWhatsAppFallback(
    byId('shareStatus'),
    [{name: 'tu cuenta', whatsapp: whatsappRecipient}, ...emergencyContacts],
    makeWhatsAppMessage('Ubicación compartida', address, location || {}),
    'Mensaje de ubicación preparado. Abre cada chat y pulsa Enviar:',
  );
  button.disabled = false;
};

function snapshot() {
  const source = currentRole === 'user' ? userVideo : video;
  if (!camera || source.readyState < 2) return;
  const capture = document.createElement('canvas');
  capture.width = Math.min(960, source.videoWidth);
  capture.height = Math.round(capture.width * source.videoHeight / source.videoWidth);
  const ctx = capture.getContext('2d');
  if (currentRole === 'user') {
    if (mirrorUserCamera) {
      ctx.translate(capture.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(source, 0, 0, capture.width, capture.height);
    return capture.toDataURL('image/jpeg', 0.78).split(',')[1];
  }
  paint.clearRect(0, 0, overlay.width, overlay.height);
  drawPose(paint, tracks);
  drawHands(paint, handLandmarks, debugHands, false);
  if (mirrorUserCamera) {
    ctx.translate(capture.width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, 0, 0, capture.width, capture.height);
  ctx.drawImage(overlay, 0, 0, capture.width, capture.height);
  return capture.toDataURL('image/jpeg', 0.78).split(',')[1];
}

async function liveFrameBlob() {
  if (!camera || userVideo.readyState < 2 || !userVideo.videoWidth) return undefined;
  const width = Math.min(480, userVideo.videoWidth);
  const height = Math.round(width * userVideo.videoHeight / userVideo.videoWidth);
  const frame = document.createElement('canvas');
  frame.width = width;
  frame.height = height;
  const skeleton = document.createElement('canvas');
  skeleton.width = width;
  skeleton.height = height;
  const skeletonPaint = skeleton.getContext('2d');
  drawPose(skeletonPaint, tracks);
  drawHands(skeletonPaint, handLandmarks, false, false);
  const ctx = frame.getContext('2d');
  if (mirrorUserCamera) {
    ctx.translate(width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(userVideo, 0, 0, width, height);
  ctx.drawImage(skeleton, 0, 0, width, height);
  return new Promise(resolve => frame.toBlob(resolve, 'image/jpeg', 0.55));
}

async function uploadLiveFrame(run) {
  if (run !== liveShareRun || (!liveShareAlertId && !liveShareContinuous)
      || cameraSwitching || liveFrameBusy) return;
  liveFrameBusy = true;
  try {
    const blob = await liveFrameBlob();
    if (run !== liveShareRun) return;
    if (!blob) {
      if (liveShareContinuous && !liveShareAlertId) {
        byId('userLiveStatus').textContent =
          'La cámara está pausada temporalmente; esperando el siguiente cuadro…';
        return;
      }
      void stopLiveSharing(true, 'No se recibe imagen de cámara; se detuvo la transmisión.');
      return;
    }
    const response = await fetch(
      liveShareAlertId
        ? `/api/live-frame?alert_id=${encodeURIComponent(liveShareAlertId)}`
        : '/api/live-frame',
      {
        method: 'POST',
        headers: {'Content-Type': 'image/jpeg'},
        body: blob,
        signal: AbortSignal.timeout(7000),
      },
    );
    if (run !== liveShareRun) return;
    if (!response.ok) {
      const result = await parseJsonResponse(response);
      if (response.status === 409 && liveShareContinuous && !liveShareAlertId) {
        scheduleLiveShareReconnect();
        return;
      }
      if ([401, 403, 409].includes(response.status)) {
        void stopLiveSharing(false, result.error || 'La cámara compartida ya no está activa.');
        return;
      }
      throw new Error(result.error || `No se pudo transmitir el cuadro (HTTP ${response.status}).`);
    }
    liveShareReconnectDelay = 1000;
    byId('userLiveStatus').textContent =
      'Cámara compartida en vivo con el administrador, con articulaciones del cuerpo y manos. Puedes detenerla en cualquier momento.';
  } catch (error) {
    if (run === liveShareRun) {
      byId('userLiveStatus').textContent =
        `La transmisión se interrumpió temporalmente: ${error.message || 'error de conexión'}. Reintentando…`;
    }
  } finally {
    liveFrameBusy = false;
  }
}

function startLiveFrameLoop() {
  const run = ++liveShareRun;
  byId('userStartLiveShare').hidden = true;
  byId('userStopLiveShare').hidden = false;
  void uploadLiveFrame(run);
  clearInterval(liveShareTimer);
  liveShareTimer = setInterval(() => void uploadLiveFrame(run), 250);
}

function scheduleLiveShareReconnect() {
  if (currentRole !== 'user' || !camera || liveShareAlertId
      || localStorage.getItem(`alerta-live-share-disabled:${currentEmail}`) === 'true') return;
  liveShareContinuous = false;
  liveShareRun++;
  clearInterval(liveShareTimer);
  liveShareTimer = undefined;
  clearTimeout(liveShareReconnectTimer);
  const delay = liveShareReconnectDelay;
  liveShareReconnectDelay = Math.min(liveShareReconnectDelay * 2, 15000);
  byId('userStartLiveShare').hidden = true;
  byId('userStopLiveShare').hidden = false;
  byId('userLiveStatus').textContent =
    `Transmisión interrumpida; reconectando en ${Math.ceil(delay / 1000)} s…`;
  liveShareReconnectTimer = setTimeout(() => {
    liveShareReconnectTimer = undefined;
    void startContinuousLiveSharing();
  }, delay);
}

async function startContinuousLiveSharing() {
  if (currentRole !== 'user' || liveShareAlertId || liveShareContinuous || liveShareStarting) return;
  if (cameraSwitching) return;
  if (!camera || userVideo.readyState < 2) {
    byId('userStartLiveShare').hidden = false;
    byId('userLiveStatus').textContent =
      'La cámara todavía no está disponible para compartir. Puedes volver a intentarlo.';
    if (camera) scheduleLiveShareReconnect();
    return;
  }
  liveShareStarting = true;
  const startRun = ++liveShareStartRun;
  clearTimeout(liveShareReconnectTimer);
  liveShareReconnectTimer = undefined;
  byId('userStartLiveShare').hidden = true;
  byId('userStopLiveShare').hidden = false;
  byId('userLiveStatus').textContent =
    'Iniciando la transmisión; puedes detenerla ahora si lo prefieres.';
  let retryable = true;
  try {
    const response = await fetch('/api/live-share', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({mode: 'continuous'}),
    });
    const result = await parseJsonResponse(response);
    if (!response.ok) {
      retryable = ![401, 403].includes(response.status);
      throw new Error(result.error || 'No se pudo compartir la cámara');
    }
    if (result.active !== true) {
      throw new Error(`El servidor no confirmó la transmisión (HTTP ${response.status}).`);
    }
    if (startRun !== liveShareStartRun || currentRole !== 'user') {
      await fetch('/api/live-share', {method: 'DELETE'});
      return;
    }
    liveShareContinuous = true;
    liveShareReconnectDelay = 1000;
    byId('userLiveStatus').textContent =
      'Cámara compartida en vivo con el administrador. No se guarda video; puedes detenerla cuando quieras.';
    startLiveFrameLoop();
  } catch (error) {
    if (startRun !== liveShareStartRun) return;
    byId('userStopLiveShare').hidden = true;
    byId('userStartLiveShare').hidden = false;
    byId('userLiveStatus').textContent =
      `No se pudo iniciar la transmisión: ${error.message || 'error de conexión'}. Puedes reintentarlo.`;
    if (retryable) scheduleLiveShareReconnect();
  } finally {
    if (startRun === liveShareStartRun) liveShareStarting = false;
  }
}

async function startLiveSharing(alertId) {
  if (currentRole !== 'user' || liveShareAlertId) return;
  clearTimeout(liveShareReconnectTimer);
  liveShareReconnectTimer = undefined;
  if (liveShareContinuous || liveShareStarting) {
    byId('userLiveStatus').textContent =
      'SOS enviado. El administrador ya está viendo la cámara; puedes detenerla en cualquier momento.';
    return;
  }
  if (!camera || userVideo.readyState < 2) {
    byId('userLiveStatus').textContent =
      'El SOS se guardó, pero la cámara no está disponible para compartir en vivo.';
    return;
  }
  try {
    const response = await fetch('/api/live-share', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({alert_id: alertId}),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo iniciar la cámara compartida');
    liveShareAlertId = alertId;
    byId('userLiveStatus').textContent =
      'SOS enviado. Compartiendo la cámara con el administrador; pulsa Detener para finalizar.';
    startLiveFrameLoop();
  } catch (error) {
    byId('userLiveStatus').textContent =
      `El SOS se guardó, pero no se pudo iniciar la cámara en vivo: ${error.message || 'error'}.`;
  }
}

async function stopLiveSharing(notifyServer = true, statusMessage) {
  const alertId = liveShareAlertId;
  const wasContinuous = liveShareContinuous;
  const wasStarting = liveShareStarting;
  liveShareStartRun++;
  liveShareStarting = false;
  liveShareAlertId = undefined;
  liveShareContinuous = false;
  liveShareRun++;
  clearInterval(liveShareTimer);
  clearTimeout(liveShareReconnectTimer);
  liveShareTimer = undefined;
  liveShareReconnectTimer = undefined;
  liveShareReconnectDelay = 1000;
  byId('userStopLiveShare').hidden = true;
  byId('userStartLiveShare').hidden = currentRole !== 'user' || !camera;
  byId('userLiveStatus').textContent =
    statusMessage || 'Cámara no compartida con el administrador.';
  if ((!alertId && !wasContinuous && !wasStarting) || !notifyServer) return;
  try {
    const response = await fetch('/api/live-share', {method: 'DELETE'});
    if (!response.ok) throw new Error('El servidor no pudo confirmar el cierre');
  } catch (error) {
    byId('userLiveStatus').textContent =
      `Se detuvo el envío desde este dispositivo; la sesión remota expirará pronto. ${error.message || ''}`.trim();
  }
}

byId('userStartLiveShare').onclick = () => {
  localStorage.removeItem(`alerta-live-share-disabled:${currentEmail}`);
  void startContinuousLiveSharing();
};
byId('userStopLiveShare').onclick = () => {
  if (currentEmail) {
    localStorage.setItem(`alerta-live-share-disabled:${currentEmail}`, 'true');
  }
  void stopLiveSharing();
};

function updateButtons() {
  byId('retry').hidden = busy || !pending;
}

async function save() {
  const savedAlert = pending;
  const response = await fetch('/api/alertas', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(pending),
    signal: AbortSignal.timeout(18000),
  });
  if (!response.ok) throw new Error('Error al guardar');
  const {delivery} = await response.json();
  const count = pending.photos.length;
  const alertLabel = {
    amenaza: 'Amenaza verbal guardada',
    posible: 'Posible agresión guardada',
    panico: 'Alarma de pánico guardada',
  }[pending.kind] || 'Alerta guardada';
  const summary = alertLabel +
    ' · ' + count + (count === 1 ? ' foto · ' : ' fotos · ') + delivery;
  if (currentRole === 'user' && needsManualWhatsApp(delivery)) {
    const alertText = pending.details
      ? `${titles[pending.kind]}: ${pending.details}`
      : titles[pending.kind];
    showWhatsAppFallback(
      byId('userStatus'),
      [],
      makeWhatsAppMessage(alertText, pending.address, pending),
      `${summary}. Elige el destinatario en WhatsApp y pulsa Enviar. El administrador también puede revisar las capturas en su panel.`,
    );
  } else if (currentRole === 'user') {
    byId('userStatus').textContent = `${summary}. El administrador puede revisar las capturas en su panel.`;
  } else if (needsManualWhatsApp(delivery)) {
    const alertText = pending.details
      ? `${titles[pending.kind]}: ${pending.details}`
      : titles[pending.kind];
    showWhatsAppFallback(
      status,
      [{name: 'tu cuenta', whatsapp: whatsappRecipient}, ...emergencyContacts],
      makeWhatsAppMessage(alertText, pending.address, pending),
      `${summary}. Mensaje preparado: abre cada chat y pulsa Enviar manualmente:`,
    );
  } else {
    status.textContent = summary;
  }
  if (pending.kind === 'panico') byId('panicStatus').textContent = delivery;
  pending = undefined;
  if (currentRole === 'admin') refresh();
  if (currentRole === 'user' && savedAlert.kind === 'panico') {
    lastAuto = performance.now();
    void startLiveSharing(savedAlert.id);
  }
}

async function createAlert(kind, details = '', id = crypto.randomUUID()) {
  if (busy || pending) return;
  details = details.slice(0, 250);
  busy = true;
  updateButtons();
  const alertStatus = currentRole === 'user' ? byId('userStatus') : status;
  alertStatus.textContent = 'Preparando alerta y ubicación…';
  const location = position();
  const photos = [];
  try {
    const captureRun = cameraRun;
    const activeVideo = currentRole === 'user' ? userVideo : video;
    if (camera && activeVideo.readyState >= 2) {
      for (let i = 0; i < 3 && captureRun === cameraRun; i++) {
        if (i) await new Promise(resolve => setTimeout(resolve, 320));
        if (captureRun !== cameraRun) break;
        const photo = snapshot();
        if (photo) photos.push(photo);
      }
    }
    const locationResult = await location;
    const address = byId('address').value.trim() || 'Ubicación no disponible';
    pending = {id, kind, address, details, photos, ...locationResult};
    await save();
    return id;
  } catch {
    alertStatus.textContent = pending
      ? 'Guardado sin confirmar. El administrador puede revisar el historial.'
      : 'No se pudo preparar la alerta.';
    if (pending && currentRole === 'admin') {
      showWhatsAppFallback(
        status,
        [{name: 'tu cuenta', whatsapp: whatsappRecipient}, ...emergencyContacts],
        makeWhatsAppMessage(
          titles[pending.kind] || 'Alerta de emergencia',
          pending.address,
          pending,
        ),
        'Alerta guardada localmente, pero no se pudo confirmar su registro o notificación. Puedes abrir WhatsApp y confirmar Enviar:',
      );
    }
    return null;
  } finally {
    busy = false;
    updateButtons();
  }
}

byId('retry').onclick = async () => {
  busy = true;
  updateButtons();
  try {
    await save();
  } catch {
    status.textContent = 'Guardado sin confirmar. Puedes reintentar.';
  } finally {
    busy = false;
    updateButtons();
  }
};

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content) node.textContent = content;
  if (className) node.className = className;
  return node;
}

async function refresh() {
  const history = byId('history');
  try {
    const response = await fetch('/api/alertas');
    if (!response.ok) throw new Error('Historial no disponible');
    const rows = await response.json();
    history.replaceChildren(...rows.map(row => {
      const item = element('article');
      const source = {
        posible: 'Cámara · movimiento',
        amenaza: 'Voz · frase reconocida',
        panico: 'Pánico manual',
      }[row.kind] || 'Detección automática';
      const photoLabel = `${row.count} foto${row.count === 1 ? '' : 's'} de cuadro`;
      const created = new Date(row.created).toLocaleString('es-EC', {
        dateStyle: 'short',
        timeStyle: 'medium',
      });
      item.append(element('h3', titles[row.kind]),
        element(
          'p',
          `${created} · Detección: ${source} · ${photoLabel} · Estado por canal: ${row.delivery}`,
          'meta',
        ),
        element('p', row.address || 'Dirección sin indicar'));
      if (row.owner_email && row.owner_email !== currentEmail) {
        item.append(element('p', `Usuario: ${row.owner_email}`, 'meta'));
      }
      if (row.details) {
        item.append(element(
          'p',
          row.kind === 'amenaza' ? 'Texto reconocido: ' + row.details : 'Detalle: ' + row.details,
        ));
      }
      if (row.has_audio) {
        const audio = element('audio');
        audio.controls = true;
        audio.preload = 'none';
        audio.src = `/api/alert-audio/${encodeURIComponent(row.id)}`;
        item.append(element('p', 'Audio de evidencia', 'meta'), audio);
      }
      if (row.lat !== null) {
        const link = element('a', 'Ver ubicación en el mapa');
        link.href = 'https://www.google.com/maps?q=' + row.lat + ',' + row.lon;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        item.append(link);
      }
      const gallery = element('div', '', 'photos');
      for (let i = 0; i < row.count; i++) {
        const link = element('a');
        const image = element('img');
        link.href = image.src = '/api/foto/' + row.id + '/' + i;
        image.alt = 'Abrir evidencia ' + (i + 1);
        image.loading = 'lazy';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.append(image);
        gallery.append(link);
      }
      item.append(gallery);
      const remove = element('button', 'Eliminar alerta, fotos y audio', 'delete-photos danger');
      remove.type = 'button';
      remove.onclick = () => deleteAlert(row.id);
      item.append(remove);
      return item;
    }));
    if (!rows.length) history.append(element('p', 'Todavía no hay alertas.'));
  } catch {
    history.replaceChildren(element('p', 'No se pudo cargar el historial.'));
  }
}

async function loadUsers() {
  const list = byId('userList');
  try {
    const response = await fetch('/api/users', {cache: 'no-store'});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo cargar la lista');
    const chatSelect = byId('adminChatUser');
    const previousSelection = selectedChatEmail || chatSelect.value;
    chatSelect.replaceChildren(new Option('Selecciona un usuario', ''));
    if (!result.length) {
      list.replaceChildren(element('p', 'Todavía no hay cuentas de usuario.'));
      return;
    }
    for (const user of result) {
      chatSelect.add(new Option(`${user.name} · ${user.email}`, user.email));
    }
    if (result.some(user => user.email === previousSelection)) {
      chatSelect.value = previousSelection;
    }
    list.replaceChildren(...result.map(user => {
      const row = element('p', `${user.name} · ${user.email}`, 'meta');
      return row;
    }));
  } catch (error) {
    list.replaceChildren(element('p', error.message || 'No se pudieron cargar los usuarios.'));
  }
}

byId('userForm').onsubmit = async event => {
  event.preventDefault();
  const button = byId('userForm').querySelector('button[type="submit"]');
  button.disabled = true;
  byId('adminUserStatus').textContent = 'Creando cuenta…';
  try {
    const response = await fetch('/api/users', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        name: byId('newUserName').value.trim(),
        email: byId('newUserEmail').value.trim(),
        password: byId('newUserPassword').value,
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo crear el usuario');
    byId('userForm').reset();
    byId('adminUserStatus').textContent =
      `Cuenta creada para ${result.email}. Comparte la contraseña inicial de forma segura.`;
    await loadUsers();
  } catch (error) {
    byId('adminUserStatus').textContent = error.message || 'No se pudo crear el usuario.';
  } finally {
    button.disabled = false;
  }
};

function renderChatMessages(container, rows) {
  if (!rows.length) {
    container.replaceChildren(element('p', 'Aún no hay mensajes.', 'hint'));
    return;
  }
  container.replaceChildren(...rows.map(message => {
    const own = message.sender_email === currentEmail;
    const bubble = element('article', '', 'chat-message');
    bubble.dataset.own = String(own);
    bubble.append(
      element('p', message.body),
      element('small', `${own ? 'Tú' : currentRole === 'user' ? 'Administrador' : message.sender_email} · ${
        new Date(message.created).toLocaleString('es-EC', {dateStyle: 'short', timeStyle: 'short'})
      }`),
    );
    return bubble;
  }));
  container.scrollTop = container.scrollHeight;
}

async function refreshAdminChat() {
  if (currentRole !== 'admin') return;
  try {
    const response = await fetch('/api/chat/threads', {cache: 'no-store'});
    const threads = await response.json();
    if (!response.ok) throw new Error(threads.error || 'Chat no disponible');
    const select = byId('adminChatUser');
    const previousSelection = selectedChatEmail || select.value;
    const firstOption = new Option('Selecciona un usuario', '');
    select.replaceChildren(firstOption);
    for (const thread of threads) {
      const unread = Number(thread.unread_count) || 0;
      const label = `${thread.name} · ${thread.email}${unread ? ` (${unread} nuevos)` : ''}`;
      select.add(new Option(label, thread.email));
    }
    selectedChatEmail = threads.some(thread => thread.email === previousSelection)
      ? previousSelection
      : '';
    select.value = selectedChatEmail;
    const unreadTotal = threads.reduce((total, thread) => total + (Number(thread.unread_count) || 0), 0);
    byId('adminChatUnread').textContent = unreadTotal
      ? `${unreadTotal} mensaje${unreadTotal === 1 ? '' : 's'} sin leer`
      : 'Sin mensajes nuevos';
    if (!selectedChatEmail) {
      chatMessagesSignature = '';
      byId('adminChatMessages').replaceChildren(
        element('p', threads.length ? 'Selecciona una cuenta para abrir el chat.' : 'Aún no hay cuentas de usuario.', 'hint'),
      );
      return;
    }
    const messageResponse = await fetch(
      `/api/chat/messages?user=${encodeURIComponent(selectedChatEmail)}`,
      {cache: 'no-store'},
    );
    const messages = await messageResponse.json();
    if (!messageResponse.ok) throw new Error(messages.error || 'No se pudo cargar la conversación');
    const signature = `${selectedChatEmail}|${messages.map(message => message.id).join(',')}`;
    if (signature !== chatMessagesSignature) {
      renderChatMessages(byId('adminChatMessages'), messages);
      chatMessagesSignature = signature;
    }
  } catch (error) {
    byId('adminChatStatus').textContent = error.message || 'No se pudo actualizar el chat.';
  }
}

async function refreshUserChat() {
  if (currentRole !== 'user') return;
  try {
    const response = await fetch('/api/chat/messages', {cache: 'no-store'});
    const messages = await response.json();
    if (!response.ok) throw new Error(messages.error || 'No se pudo cargar el chat');
    const signature = `${currentEmail}|${messages.map(message => message.id).join(',')}`;
    if (signature !== chatMessagesSignature) {
      renderChatMessages(byId('userChatMessages'), messages);
      chatMessagesSignature = signature;
    }
  } catch (error) {
    byId('userChatStatus').textContent = error.message || 'No se pudo actualizar el chat.';
  }
}

async function sendAdminChatMessage(body, input = null, successMessage = 'Mensaje enviado.') {
  const statusNode = byId('adminChatStatus');
  if (!body) return;
  const userEmail = selectedChatEmail;
  if (!userEmail) {
    statusNode.textContent = 'Selecciona primero una cuenta de usuario.';
    return;
  }
  const sendButtons = [
    ...document.querySelectorAll('#adminChatForm button[type="submit"], [data-admin-chat-status]'),
  ];
  sendButtons.forEach(button => { button.disabled = true; });
  statusNode.textContent = 'Enviando actualización…';
  try {
    const response = await fetch('/api/chat/messages', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({body, user: userEmail}),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo enviar el mensaje');
    if (input) input.value = '';
    statusNode.textContent = successMessage;
    await refreshAdminChat();
  } catch (error) {
    statusNode.textContent = error.message || 'No se pudo enviar el mensaje.';
  } finally {
    sendButtons.forEach(button => { button.disabled = false; });
  }
}

function showAdminNotification(message) {
  const container = byId('adminNotifications');
  container.hidden = false;
  container.prepend(element('p', message));
  while (container.children.length > 5) container.lastElementChild.remove();
}

async function pollAdminNotifications() {
  if (currentRole !== 'admin') return;
  try {
    const response = await fetch('/api/notifications', {cache: 'no-store'});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Notificaciones no disponibles');
    if (!adminNotificationsPrimed) {
      result.alerts.forEach(alert => seenAlertNotifications.add(alert.id));
      for (const message of result.messages) {
        seenMessageNotifications.add(message.id);
        showAdminNotification(`Mensaje pendiente de ${message.thread_email}: ${message.body}`);
      }
      adminNotificationsPrimed = true;
      if (result.alerts.length) void refresh();
      return;
    }
    let newAlert = false;
    for (const alert of result.alerts) {
      if (seenAlertNotifications.has(alert.id)) continue;
      seenAlertNotifications.add(alert.id);
      showAdminNotification(`SOS de ${alert.owner_email}: ${alert.details || 'el usuario pidió ayuda.'}`);
      newAlert = true;
    }
    for (const message of result.messages) {
      if (seenMessageNotifications.has(message.id)) continue;
      seenMessageNotifications.add(message.id);
      showAdminNotification(`Mensaje nuevo de ${message.thread_email}: ${message.body}`);
    }
    if (newAlert) void refresh();
  } catch {
    byId('liveFeedStatus').textContent = 'No se pudieron consultar las notificaciones.';
  }
}

async function refreshAdminLiveFeed() {
  if (currentRole !== 'admin' || adminLiveBusy) return;
  adminLiveBusy = true;
  try {
    const response = await fetch('/api/live-feed', {cache: 'no-store'});
    const feeds = await parseJsonResponse(response);
    if (!response.ok) {
      throw new Error(feeds.error || `Error HTTP ${response.status} consultando transmisiones.`);
    }
    byId('liveFeedStatus').textContent = feeds.length
      ? `${feeds.length} cámara${feeds.length === 1 ? '' : 's'} en vivo`
      : 'Sin transmisiones activas';
    const container = byId('liveFeedList');
    const activeEmails = new Set(feeds.map(feed => feed.email));
    for (const [email, card] of liveFeedCards) {
      if (!activeEmails.has(email)) {
        card.remove();
        liveFeedCards.delete(email);
      }
    }
    for (const feed of feeds) {
      let card = liveFeedCards.get(feed.email);
      if (!card) {
        card = element('article', '', 'live-feed-card');
        card.append(element('h3', ''), element('p', '', 'meta'));
        const image = element('img');
        image.alt = `Cámara compartida por ${feed.name}`;
        image.hidden = true;
        card.append(image, element('p', 'Esperando el primer cuadro…', 'hint'));
        liveFeedCards.set(feed.email, card);
      }
      const title = card.querySelector('h3');
      const meta = card.querySelector('.meta');
      const image = card.querySelector('img');
      const hint = card.querySelector('.hint');
      title.textContent = `${feed.name} · ${feed.email}`;
      const shareMode = feed.mode === 'continuous'
        ? 'Transmisión continua'
        : `SOS ${feed.alert_id}`;
      meta.textContent =
        `${shareMode} · actualización ${new Date(feed.updated * 1000).toLocaleTimeString('es-EC')}`;
      if (feed.jpeg) {
        const updateToken = String(feed.updated);
        if (image.dataset.updated !== updateToken) {
          image.src = `data:image/jpeg;base64,${feed.jpeg}`;
          image.dataset.updated = updateToken;
        }
        image.hidden = false;
        hint.hidden = true;
      } else {
        image.hidden = true;
        hint.hidden = false;
      }
      container.append(card);
    }
    if (!feeds.length) {
      container.replaceChildren(element(
        'p',
        'Esperando usuarios conectados con la cámara activa.',
        'hint',
      ));
    }
  } catch (error) {
    byId('liveFeedStatus').textContent =
      `No se pudo consultar la cámara compartida: ${error.message || 'error del servidor'}.`;
  } finally {
    adminLiveBusy = false;
  }
}

function startAdminRealtime() {
  clearInterval(adminSignalsTimer);
  clearInterval(adminLiveTimer);
  clearInterval(chatPollingTimer);
  adminNotificationsPrimed = false;
  seenAlertNotifications.clear();
  seenMessageNotifications.clear();
  chatMessagesSignature = '';
  byId('adminNotifications').replaceChildren();
  byId('adminNotifications').hidden = true;
  void pollAdminNotifications();
  void refreshAdminLiveFeed();
  void refreshAdminChat();
  adminSignalsTimer = setInterval(pollAdminNotifications, 2000);
  adminLiveTimer = setInterval(refreshAdminLiveFeed, 250);
  chatPollingTimer = setInterval(refreshAdminChat, 2000);
}

function startUserChatPolling() {
  clearInterval(chatPollingTimer);
  chatMessagesSignature = '';
  void refreshUserChat();
  chatPollingTimer = setInterval(refreshUserChat, 2000);
}

byId('adminChatUser').onchange = () => {
  selectedChatEmail = byId('adminChatUser').value;
  chatMessagesSignature = '';
  void refreshAdminChat();
};
byId('adminChatForm').onsubmit = event => {
  event.preventDefault();
  const input = byId('adminChatText');
  void sendAdminChatMessage(input.value.trim(), input);
};
for (const button of document.querySelectorAll('[data-admin-chat-status]')) {
  button.onclick = () => void sendAdminChatMessage(
    button.dataset.adminChatStatus,
    null,
    'Actualización enviada al usuario.',
  );
}

async function deleteAlert(alertId) {
  const allAlerts = !alertId;
  const confirmed = confirm(allAlerts
    ? '¿Eliminar todo el historial? Se borrarán todas las alertas, fotos y audios compartidos. Esta acción no se puede deshacer.'
    : '¿Eliminar esta alerta, sus fotos y el audio compartido? Esta acción no se puede deshacer.');
  if (!confirmed) return;
  try {
    const response = await fetch(allAlerts ? '/api/fotos' : `/api/alertas/${alertId}`, {
      method: 'DELETE',
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo eliminar el historial');
    status.textContent = allAlerts
      ? `Alertas eliminadas: ${result.deleted_alerts} · Fotos: ${result.deleted_photos} · Audios: ${result.deleted_audio}`
      : 'Alerta, fotos y audio eliminados.';
    if (currentRole === 'admin') await refresh();
  } catch (error) {
    status.textContent = error.message || 'No se pudo eliminar el historial.';
  }
}

byId('clearHistory').onclick = () => deleteAlert();
byId('refresh').onclick = refresh;
byId('contactForm').onsubmit = addEmergencyContact;

function stopSiren() {
  if (sirenTimer) clearInterval(sirenTimer);
  sirenTimer = undefined;
  if (sirenOscillator) {
    sirenOscillator.stop();
    sirenOscillator.disconnect();
    sirenOscillator = undefined;
  }
}

function prepareAlarmAudio() {
  try {
    if (!sirenContext || sirenContext.state === 'closed') {
      sirenContext = new AudioContext();
    }
    if (sirenContext.state !== 'running') {
      sirenContext.resume().catch(() => {
        const message =
          'El navegador bloqueó el sonido. Pulsa “Habilitar sonido de alarma” para reintentarlo.';
        byId('panicStatus').textContent = message;
        if (currentRole === 'user') byId('userStatus').textContent = message;
      });
    }
  } catch {
    const message =
      'No se pudo preparar el sonido de alarma. Comprueba que el navegador permita audio.';
    byId('panicStatus').textContent = message;
    if (currentRole === 'user') byId('userStatus').textContent = message;
  }
}

function startSiren() {
  stopSiren();
  prepareAlarmAudio();
  const context = sirenContext;
  const oscillator = sirenOscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = 'sawtooth';
  gain.gain.value = 0.12;
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start();
  if (context.state !== 'running') {
    context.resume().catch(() => {
      if (alarmActive && sirenContext === context) {
        const button = byId(currentRole === 'user' ? 'userPanic' : 'panic');
        button.textContent = 'Habilitar sonido de alarma';
        button.hidden = false;
        const message =
          'El navegador bloqueó el sonido. Pulsa Habilitar sonido de alarma para permitirlo.';
        byId('panicStatus').textContent = message;
        if (currentRole === 'user') byId('userStatus').textContent = message;
      }
    });
  }
  let high = false;
  sirenTimer = setInterval(() => {
    high = !high;
    oscillator.frequency.setTargetAtTime(high ? 900 : 500, context.currentTime, 0.08);
  }, 500);
}

function activateAlarm(message, automatic = false) {
  if (alarmActive) return;
  try {
    startSiren();
    alarmActive = true;
    alarmMode = automatic ? 'automatic' : 'manual';
    byId('panic').hidden = true;
    byId('stopAlarm').hidden = false;
    if (currentRole === 'user') {
      byId('userPanic').hidden = true;
      byId('userStopAlarm').hidden = false;
      byId('userStatus').textContent = message;
    }
    byId('panicStatus').textContent = message;
    setAlarmIndicator(
      'active',
      automatic ? 'ALARMA AUTOMÁTICA ACTIVA' : 'PÁNICO MANUAL ACTIVO',
    );
  } catch {
    stopSiren();
    const message = 'No se pudo iniciar el sonido de la alarma en este navegador.';
    byId('panicStatus').textContent = message;
    if (currentRole === 'user') byId('userStatus').textContent = message;
    setAlarmIndicator('error', 'ALARMA SIN SONIDO');
  }
}

function signalAutomaticThreat(message) {
  if (alarmMode !== 'manual') activateAlarm(message, true);
  if (alarmMode !== 'automatic') return;
  clearTimeout(automaticAlarmTimeout);
  automaticAlarmTimeout = setTimeout(() => {
    if (alarmMode === 'automatic') {
      deactivateAlarm('Alarma automática apagada: ya no se detecta peligro.');
    }
  }, AUTOMATIC_ALARM_CLEAR_DELAY);
}

function deactivateAlarm(message = 'Alarma desactivada.') {
  clearTimeout(automaticAlarmTimeout);
  automaticAlarmTimeout = undefined;
  alarmActive = false;
  alarmMode = undefined;
  stopSiren();
  byId('panic').hidden = false;
  byId('panic').textContent = 'ACTIVAR PÁNICO MANUAL';
  byId('stopAlarm').hidden = true;
  byId('userPanic').hidden = false;
  byId('userStopAlarm').hidden = true;
  if (currentRole === 'user') byId('userStatus').textContent = message;
  byId('panicStatus').textContent = message;
  setAlarmIndicator('off', 'EN ESPERA');
}

byId('panic').onclick = async () => {
  if (alarmActive) {
    try {
      startSiren();
      byId('panic').hidden = true;
      byId('panic').textContent = 'ACTIVAR PÁNICO MANUAL';
      byId('panicStatus').textContent = 'Alarma sonora activada.';
    } catch {
      stopSiren();
      byId('panicStatus').textContent = 'No se pudo iniciar el sonido de la alarma en este navegador.';
    }
    return;
  }
  activateAlarm('Alarma activada. Guardando aviso; WhatsApp requiere confirmación manual.');
  await createAlert('panico', 'Alarma de pánico activada por el usuario');
};
byId('userPanic').onclick = async () => {
  if (alarmActive) {
    try {
      startSiren();
      byId('userPanic').hidden = true;
      byId('userStatus').textContent = 'Alarma sonora activada.';
    } catch {
      stopSiren();
      byId('userStatus').textContent =
        'No se pudo iniciar el sonido de la alarma en este navegador.';
    }
    return;
  }
  const button = byId('userPanic');
  button.disabled = true;
  activateAlarm('Alerta de pánico activada. Guardando ubicación y capturas; WhatsApp requiere confirmación manual.');
  byId('userStatus').textContent =
    'Pánico activado. Preparando capturas y ubicación para el administrador…';
  try {
    await createAlert('panico', 'Pánico manual solicitado desde una cuenta de usuario');
  } finally {
    button.disabled = false;
  }
};
byId('userAntiSnatch').onclick = () => {
  setAntiSnatchMode(!antiSnatchEnabled);
  if (antiSnatchEnabled) prepareAlarmAudio();
};
byId('userStopAlarm').onclick = () => deactivateAlarm('Alarma local desactivada.');
byId('stopAlarm').onclick = deactivateAlarm;
loadSession();
