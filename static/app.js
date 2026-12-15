import {
  loadTracker, posesToTracks, classifyPossibleAction, containsThreatPhrase, containsSelfHarmPhrase,
  scaledFrameDimensions, weaponsNearPerson, weaponsHeldInHand, persistentWeaponDetections,
  weaponAlertReady, drawPose, drawHands, updateIncidentEvents,
} from './tracker.js?v=owlv2-local-7';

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
let currentRole;
let currentEmail;
let whatsappRecipient;
let camera, microphone, audioContext, detector, detectorPromise, cameraRun = 0;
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
let emergencyContacts = [];
let editingContactId;
let adminRefreshTimer;
let sirenContext, sirenOscillator, sirenTimer, automaticAlarmTimeout, voiceConfirmationTimeout;
let alarmActive = false, alarmMode;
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
function showAuthMode(setup, requireRegistrationKey = false) {
  setupRequired = setup;
  registrationKeyRequired = setup && requireRegistrationKey;
  byId('authView').hidden = false;
  byId('appView').hidden = true;
  byId('logout').hidden = true;
  byId('alertRecipient').hidden = true;
  byId('authTitle').textContent = setup ? 'Crear cuenta' : 'Iniciar sesión';
  byId('authHelp').textContent = setup
    ? registrationKeyRequired
      ? 'Ingresa el código de configuración inicial junto con tus datos para crear la primera cuenta.'
      : 'Registra tu correo, una contraseña y el WhatsApp que recibirá las alertas. Usa preferentemente el formato internacional +593 9XX XXX XXX.'
    : 'Accede para activar el monitoreo y las alertas.';
  byId('whatsappField').hidden = !setup;
  byId('authWhatsapp').required = setup;
  byId('registrationKeyField').hidden = !registrationKeyRequired;
  byId('authRegistrationKey').required = registrationKeyRequired;
  byId('authPassword').autocomplete = setup ? 'new-password' : 'current-password';
  byId('authSubmit').textContent = setup ? 'Crear cuenta' : 'Iniciar sesión';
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
        ? 'Seguimiento en esta cámara y alertas recibidas de usuarios.'
        : 'Tu cámara y ubicación se muestran en este dispositivo. El administrador recibe las capturas y ubicación al pedir ayuda.';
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
        await Promise.all([startSensors(), loadUsers()]);
        clearInterval(adminRefreshTimer);
        adminRefreshTimer = setInterval(() => {
          if (currentRole === 'admin' && !busy) refresh();
        }, 15000);
      } else {
        clearInterval(adminRefreshTimer);
        emergencyContacts = [];
        await enableCamera();
        updateMap();
      }
    } else {
      currentRole = undefined;
      currentEmail = undefined;
      delete document.body.dataset.role;
      showAuthMode(session.setup_required, session.setup_key_required);
    }
  } catch (error) {
    currentRole = undefined;
    currentEmail = undefined;
    delete document.body.dataset.role;
    showAuthMode(false);
    byId('authStatus').textContent =
      `No se pudo consultar el servidor (${error.message || 'error de red'}). Comprueba que el servicio siga ejecutándose.`;
    retry.hidden = false;
  }
}

authForm.onsubmit = async event => {
  event.preventDefault();
  const submit = byId('authSubmit');
  submit.disabled = true;
  byId('authStatus').textContent = '';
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
  try {
    const response = await fetch(setupRequired ? '/api/register' : '/api/login', {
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
  currentRole = undefined;
  delete document.body.dataset.role;
  sensorsRun++;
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
  camera?.getTracks().forEach(track => track.stop());
  stopLocationWatch();
  camera = undefined;
  video.srcObject = null;
  plainVideo.srcObject = null;
  userVideo.srcObject = null;
  tracks = [];
  handLandmarks = [];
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
  byId('weaponStatus').textContent = 'Detector local OWLv2 apagado.';
  byId('tracking').textContent = 'Aleja la cámara hasta encuadrar a la persona de pies a cabeza.';
}

function syncOverlaySize() {
  if (!video.videoWidth || !video.videoHeight) return;
  if (overlay.width !== video.videoWidth || overlay.height !== video.videoHeight) {
    overlay.width = video.videoWidth;
    overlay.height = video.videoHeight;
    const dimensions = scaledFrameDimensions(video.videoWidth, video.videoHeight);
    processedFrame.width = dimensions.width;
    processedFrame.height = dimensions.height;
  }
  if (plainVideo.videoWidth && plainVideo.videoHeight
      && (plainOverlay.width !== plainVideo.videoWidth
        || plainOverlay.height !== plainVideo.videoHeight)) {
    plainOverlay.width = plainVideo.videoWidth;
    plainOverlay.height = plainVideo.videoHeight;
  }
  overlay.parentElement.style.aspectRatio = `${video.videoWidth} / ${video.videoHeight}`;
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
        video: {facingMode: {ideal: 'user'}, width: {ideal: 960}},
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
    camera.getVideoTracks()[0].addEventListener('ended', () => {
      if (run === cameraRun) disableCamera();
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
      byId('userCameraPlaceholder').hidden = true;
    }
    byId('userCamState').textContent = 'En vivo';
    setSensorIndicator('cam', 'active', 'En vivo');
    button.textContent = currentRole === 'admin' ? 'Apagar cámara' : 'Cámara activa';
    button.disabled = currentRole !== 'admin';
    startLocationWatch();
    if (currentRole === 'admin') {
      byId('tracking').textContent = 'Cargando seguimiento de cuerpo completo y manos…';
      loadDetection(run);
    } else {
      byId('userLocationStatus').textContent =
        'Cámara en vivo en este dispositivo. Permite la ubicación para compartirla al pedir ayuda.';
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
    byId('tracking').textContent = message;
    byId('userLocationStatus').textContent = message;
    return;
  } finally {
    cameraStarting = false;
    button.disabled = currentRole !== 'admin' && Boolean(camera);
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
      byId('tracking').textContent = debugHands
        ? 'Diagnóstico activo: los puntos magenta muestran lo que detecta el modelo.'
        : 'Aleja la cámara para encuadrar a la persona de pies a cabeza. Seguimiento corporal azul activo (hasta 3 personas y 6 manos).';
      byId('weaponStatus').textContent =
        'OWLv2 busca pistolas, rifles, escopetas, cuchillos, machetes, espadas y hachas; suena la alarma si reconoce un arma.';
    }
  } catch {
    detectorPromise = undefined;
    if (run === cameraRun) {
      byId('tracking').textContent = 'Modelo no disponible. Revisa internet y vuelve a encender la cámara.';
      byId('weaponStatus').textContent = 'No se pudo iniciar el seguimiento para analizar objetos.';
    }
  }
}

byId('camera').onclick = () => {
  if (camera) disableCamera();
  else enableCamera();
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
    if (!response.ok) throw new Error(payload.error || `Error HTTP ${response.status}.`);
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
      byId('weaponStatus').textContent = immediateRisk
        ? `Posible riesgo inmediato: ${description}. Verifica visualmente.`
        : `Posible arma u objeto cortante detectado: ${description}.`;
      if (weaponAlertReady(weaponFrames)) {
        showTrackingAlert();
        signalAutomaticThreat(alertReason);
        if (!weaponAlerted) {
          weaponAlerted = true;
          byId('weaponStatus').textContent = alertReason;
          if (!busy && !pending && performance.now() - lastAuto > 20000) {
            lastAuto = performance.now();
            createAlert('posible', alertReason);
          }
        }
      } else {
        weaponAlerted = false;
        byId('weaponStatus').textContent =
          `Posible ${description}; verificando en otro cuadro para evitar falsas alarmas.`;
      }
    } else {
      weaponFrames = 0;
      weaponAlerted = false;
      lastWeaponCandidates = [];
      updateDetectionAlertBox();
      byId('weaponStatus').textContent =
        'Sin detección de arma en el último cuadro; no garantiza ausencia.';
    }
  } catch (error) {
    if (run === cameraRun) {
      weaponDetections = [];
      lastWeaponCandidates = [];
      updateDetectionAlertBox();
      weaponFrames = 0;
      weaponAlerted = false;
      const delay = weaponRetryDelay;
      weaponRetryAt = performance.now() + delay;
      weaponRetryDelay = Math.min(delay * 2, 15000);
      const reason = error.name === 'TimeoutError' || error.name === 'AbortError'
        ? 'El detector OWLv2 tardó más de 120 segundos'
        : error instanceof TypeError && error.message === 'Failed to fetch'
          ? 'No se pudo conectar con el servidor de detección'
          : `Falló la detección local OWLv2: ${error.message || 'error de inferencia'}`;
      byId('weaponStatus').textContent =
        `${reason}. Reintentando en ${Math.ceil(delay / 1000)} s.`;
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
  setConfirmation('voiceConfirmation', 'off', 'Voz: sin amenaza confirmada.');
  if (speechRecognition) {
    try {
      speechRecognition.stop();
    } catch (error) {
      if (error.name !== 'InvalidStateError') throw error;
    }
  }
  speechRecognition = undefined;
  const button = byId('speech');
  if (button) button.textContent = 'Activar detección de amenazas por voz';
  setSensorIndicator(
    'audio',
    microphone ? 'active' : 'off',
    microphone ? 'Micrófono activo' : 'Inactivo',
  );
}

function startSpeechRecognition() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    byId('speechStatus').textContent = 'Este navegador no ofrece reconocimiento de voz en español.';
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
  byId('speech').textContent = 'Detener detección de amenazas';
  byId('speechStatus').textContent = 'Solicitando permiso para reconocer voz…';
  recognition.onstart = () => {
    byId('speechStatus').textContent = 'Escuchando amenazas habladas. No se guardan grabaciones.';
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
        setConfirmation('voiceConfirmation', 'confirmed', 'Voz: posible autolesión detectada.');
        signalAutomaticThreat('Posible autolesión reconocida por voz; verifica y pide ayuda.');
        if (!busy && !pending && performance.now() - lastVoiceThreat > 20000) {
          lastVoiceThreat = performance.now();
          createAlert('panico', 'Frase de posible autolesión reconocida por voz.');
        }
        continue;
      }
      if (result.isFinal && containsThreatPhrase(transcript)) {
        const now = performance.now();
        voiceThreats = voiceThreats.filter(time => now - time < VOICE_THREAT_CONFIRMATION_WINDOW);
        voiceThreats.push(now);
        clearTimeout(voiceConfirmationTimeout);
        if (voiceThreats.length < VOICE_THREAT_CONFIRMATION_COUNT) {
          setConfirmation('voiceConfirmation', 'confirming', 'Voz: 1/2 · esperando confirmación.');
          voiceConfirmationTimeout = setTimeout(() => {
            voiceThreats = [];
            setConfirmation('voiceConfirmation', 'off', 'Voz: sin amenaza confirmada.');
          }, VOICE_THREAT_CONFIRMATION_WINDOW);
          continue;
        }
        voiceThreats = [];
        setConfirmation('voiceConfirmation', 'confirmed', 'Voz: amenaza confirmada.');
        signalAutomaticThreat('Alarma activada automáticamente por amenaza verbal detectada.');
        if (!busy && !pending && now - lastVoiceThreat > 20000) {
          lastVoiceThreat = now;
          createAlert('amenaza', transcript);
        }
      }
    }
  };
  recognition.onerror = event => {
    const fatal = ['not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'];
    byId('speechStatus').textContent = event.error === 'not-allowed' || event.error === 'service-not-allowed'
      ? 'Permiso de micrófono denegado. Permítelo en el navegador y vuelve a activar la detección.'
      : `Reconocimiento de voz: ${event.error}.`;
    setSensorIndicator(
      'audio',
      event.error === 'not-allowed' || event.error === 'service-not-allowed' ? 'denied' : 'warning',
      event.error === 'not-allowed' || event.error === 'service-not-allowed'
        ? 'Permiso denegado'
        : 'Error de reconocimiento',
    );
    if (fatal.includes(event.error)) {
      speechEnabled = false;
      byId('speech').textContent = 'Activar detección de amenazas por voz';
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
        byId('speech').textContent = 'Activar detección de amenazas por voz';
        byId('speechStatus').textContent = 'No se pudo reiniciar el reconocimiento. Vuelve a activarlo.';
        setSensorIndicator('audio', microphone ? 'warning' : 'error', 'Reconocimiento detenido');
      }
    }, 750);
  };
  try {
    recognition.start();
  } catch {
    speechEnabled = false;
    speechRecognition = undefined;
    byId('speech').textContent = 'Activar detección de amenazas por voz';
    byId('speechStatus').textContent =
      'No se pudo iniciar automáticamente. Pulsa Activar detección de amenazas por voz para reintentar.';
    setSensorIndicator('audio', microphone ? 'warning' : 'error', 'No se pudo iniciar');
  }
}

byId('speech').onclick = () => {
  if (speechEnabled) {
    stopSpeechRecognition();
    byId('speechStatus').textContent = 'Reconocimiento de voz detenido.';
  } else {
    startSpeechRecognition();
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
  if (!camera || video.readyState < 2) return;
  try {
    if (currentRole === 'admin' && detector &&
        now - lastFrame >= 100 && video.currentTime !== lastVideo) {
      syncOverlaySize();
      processedPaint.drawImage(video, 0, 0, processedFrame.width, processedFrame.height);
      handLandmarks = detector.hands.detectForVideo(processedFrame, now).landmarks;
      const poseResult = detector.pose.detectForVideo(processedFrame, now);
      const poseLandmarks = poseResult.landmarks || [];
      markSensorReading('cam');
      tracks = posesToTracks(poseLandmarks, tracks, (now - lastFrame) / 1000);
      lastFrame = now;
      lastVideo = video.currentTime;
      performanceFrameCount++;
      if (performanceWindowStart === undefined) performanceWindowStart = now;
      if (now - performanceWindowStart >= 1000) {
        const analysisRate = performanceFrameCount * 1000 / (now - performanceWindowStart);
        byId('trackingPerformance').textContent =
          `Análisis IA: ${analysisRate.toFixed(1)} cuadros/s · ${processedFrame.width}×${processedFrame.height} px`;
        performanceWindowStart = now;
        performanceFrameCount = 0;
      }
      if (!weaponRequestPending && now >= weaponRetryAt && now - lastWeaponFrame >= 1000) {
        lastWeaponFrame = now;
        byId('weaponStatus').textContent =
          'Analizando un cuadro localmente con OWLv2; el primer uso puede tardar por la descarga del modelo.';
        void requestWeaponDetections(cameraRun, tracks);
      }
      const trackingStatus = byId('tracking');
      const fullBodyDetected = tracks.some(track =>
        [0, 11, 12, 23, 24, 25, 26, 27, 28].every(index => track.landmarks[index]));
      const trackingMessage = !tracks.length
        ? 'No se detecta el cuerpo. Aleja la cámara y encuadra a la persona de pies a cabeza.'
        : fullBodyDetected
          ? 'Cuerpo completo detectado: esqueleto azul activo.'
          : 'Pose parcial detectada. Aleja la cámara y encuadra cabeza, torso y piernas.';
      if (trackingStatus.textContent !== trackingMessage) {
        trackingStatus.textContent = trackingMessage;
      }
      const action = classifyPossibleAction(tracks);
      activeMotionDescription = ACTION_LABELS[action] || '';
      updateDetectionAlertBox();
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
    }
  } catch {
    detector = detectorPromise = undefined;
    tracks = [];
    handLandmarks = [];
    activeMotionDescription = '';
    updateDetectionAlertBox();
    incidentEvents = [];
    incidentActive = false;
    clearTrackingAlert();
    byId('tracking').textContent = 'Se interrumpió el seguimiento. Reinicia la cámara.';
    byId('trackingPerformance').textContent = 'Análisis IA interrumpido.';
  }
  paint.clearRect(0, 0, overlay.width, overlay.height);
  drawPose(paint, tracks);
  drawHands(paint, handLandmarks, debugHands, false);
  plainPaint.clearRect(0, 0, plainOverlay.width, plainOverlay.height);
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
    ctx.translate(capture.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(source, 0, 0, capture.width, capture.height);
    return capture.toDataURL('image/jpeg', 0.78).split(',')[1];
  }
  paint.clearRect(0, 0, overlay.width, overlay.height);
  drawPose(paint, tracks);
  drawHands(paint, handLandmarks, debugHands, false);
  ctx.translate(capture.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(video, 0, 0, capture.width, capture.height);
  ctx.drawImage(overlay, 0, 0, capture.width, capture.height);
  return capture.toDataURL('image/jpeg', 0.78).split(',')[1];
}

function updateButtons() {
  byId('retry').hidden = busy || !pending;
}

async function save() {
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
}

async function createAlert(kind, details = '') {
  if (busy || pending) return;
  busy = true;
  updateButtons();
  const alertStatus = currentRole === 'user' ? byId('userStatus') : status;
  alertStatus.textContent = 'Preparando alerta y ubicación…';
  const id = crypto.randomUUID();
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
      const remove = element('button', 'Eliminar alerta y fotos', 'delete-photos danger');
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
    if (!result.length) {
      list.replaceChildren(element('p', 'Todavía no hay cuentas de usuario.'));
      return;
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

async function deleteAlert(alertId) {
  const allAlerts = !alertId;
  const confirmed = confirm(allAlerts
    ? '¿Eliminar todo el historial? Se borrarán todas las amenazas, agresiones y sus fotos. Esta acción no se puede deshacer.'
    : '¿Eliminar esta alerta y todas sus fotos? Esta acción no se puede deshacer.');
  if (!confirmed) return;
  try {
    const response = await fetch(allAlerts ? '/api/fotos' : `/api/alertas/${alertId}`, {
      method: 'DELETE',
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo eliminar el historial');
    status.textContent = allAlerts
      ? `Alertas eliminadas: ${result.deleted_alerts} · Fotos eliminadas: ${result.deleted_photos}`
      : 'Alerta y fotos eliminadas.';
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
        byId('panicStatus').textContent =
          'El navegador bloqueó el sonido. Pulsa “Habilitar sonido de alarma” cuando aparezca.';
      });
    }
  } catch {
    byId('panicStatus').textContent =
      'No se pudo preparar el sonido de alarma. Comprueba que el navegador permita audio.';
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
        byId('panic').textContent = 'Habilitar sonido de alarma';
        byId('panic').hidden = false;
        byId('panicStatus').textContent =
          'El navegador bloqueó el sonido. Pulsa Habilitar sonido de alarma para permitirlo.';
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
    byId('panicStatus').textContent = 'No se pudo iniciar el sonido de la alarma en este navegador.';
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
byId('userStopAlarm').onclick = () => deactivateAlarm('Alarma local desactivada.');
byId('stopAlarm').onclick = deactivateAlarm;
loadSession();
