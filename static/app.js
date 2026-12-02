import {
  loadTracker, posesToTracks, possibleIncident, containsThreatPhrase, drawHands,
} from './tracker.js?v=hand-frame-sync-9';

const byId = id => document.getElementById(id);
const video = byId('video');
const overlay = byId('overlay');
const paint = overlay.getContext('2d');
const processedFrame = document.createElement('canvas');
const processedPaint = processedFrame.getContext('2d');
const debugHands = new URLSearchParams(location.search).get('debugHands') === '1';
const status = byId('status');
const titles = {posible: 'Posible agresión', amenaza: 'Amenaza verbal', panico: 'Alarma de pánico'};
const authForm = byId('authForm');
let setupRequired = false;
let registrationKeyRequired = false;
let whatsappRecipient;
let camera, microphone, audioContext, detector, detectorPromise, cameraRun = 0;
let cameraStarting = false, microphoneStarting = false, microphoneRun = 0;
let sensorsRun = 0;
let tracks = [], handLandmarks = [], redUntil = 0, busy = false, pending;
let overlayHasFrame = false;
let lastHandFrame = -Infinity, lastHandVideo = -1;
let lastFrame = 0, lastVideo = -1, impulses = [], lastAuto = -Infinity;
let locationWatch, currentLocation, lastKnownLocation, lastMapUpdate = 0;
const sensorReadings = {cam: undefined, gps: undefined, audio: undefined};
let lastReverseGeocodeAt = 0, lastReverseGeocodeLocation, reverseGeocodeSucceeded = false;
let reverseGeocodeInFlight = false;
let speechRecognition, speechEnabled = false, lastVoiceThreat = -Infinity, voiceThreats = [];
let emergencyContacts = [];
let editingContactId;
let sirenContext, sirenTimer, automaticAlarmTimeout, voiceConfirmationTimeout;
let alarmActive = false, alarmMode;
const AUTOMATIC_ALARM_CLEAR_DELAY = 1000;
const INCIDENT_CONFIRMATION_WINDOW = 1500;
const INCIDENT_CONFIRMATION_DURATION = 700;
const INCIDENT_CONFIRMATION_COUNT = 6;
const VOICE_THREAT_CONFIRMATION_WINDOW = 8000;
const VOICE_THREAT_CONFIRMATION_COUNT = 2;
const GPS_WARNING_ACCURACY = 91;
const LAST_LOCATION_MAX_AGE = 15 * 60 * 1000;

function whatsappUrl(number, message) {
  const digits = number.replace(/\D/g, '');
  const international = digits.startsWith('593') ? digits : `593${digits.replace(/^0/, '')}`;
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
    notice || 'Pendiente de envío manual: abre un chat y pulsa Enviar en WhatsApp:',
  ));
  for (const recipient of recipients) {
    const link = element('a', ` WhatsApp de ${recipient.name}`);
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
  return /WhatsApp(?: \([^)]*\))?: (?:requiere|no se pudo conectar|error de red|Meta rechazó|la API rechazó|versión de API inválida|configuración inválida)/i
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
  statusText.textContent = `Obteniendo ubicación para enviar a ${contact.name}…`;
  try {
    location = await position();
    address = byId('address').value.trim() || 'Ubicación no disponible';
    const response = await fetch('/api/whatsapp/contact', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        contact_id: contact.id,
        address,
        lat: location.lat,
        lon: location.lon,
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo enviar la alerta');
    if (needsManualWhatsApp(result.delivery)) {
      showWhatsAppFallback(statusText, [contact], makeWhatsAppMessage(
        'Alarma de pánico activada', address, location,
      ), `${contact.name}: ${result.delivery}. Pendiente: abre WhatsApp y confirma Enviar:`);
    } else {
      statusText.textContent = `${contact.name}: ${result.delivery}`;
    }
  } catch (error) {
    showWhatsAppFallback(
      statusText,
      [contact],
      makeWhatsAppMessage('Alerta de emergencia', address, location || {}),
      `No se pudo confirmar el envío automático (${error.message || 'error de conexión'}). Pendiente: abre WhatsApp y confirma Enviar:`,
    );
  } finally {
    button.disabled = false;
  }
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
      byId('authView').hidden = true;
      byId('appView').hidden = false;
      byId('logout').hidden = false;
      byId('alertRecipient').textContent = `Alertas al WhatsApp: ${formatWhatsApp(session.account.whatsapp)}`;
      byId('alertRecipient').hidden = false;
      whatsappRecipient = session.account.whatsapp;
      byId('primaryContactInfo').textContent =
        `Contacto principal (cuenta): ${formatWhatsApp(whatsappRecipient)}. Recibe avisos antes que los contactos secundarios.`;
      const cloudMode = session.whatsapp_mode === 'cloud_api';
      byId('whatsappMode').dataset.mode = cloudMode ? 'cloud' : 'manual';
      byId('whatsappMode').textContent = cloudMode
        ? 'WhatsApp Cloud API configurada · cada envío mostrará su resultado.'
        : 'Modo manual · abre WhatsApp y confirma Enviar.';
      emergencyContacts = session.contacts || [];
      renderContacts();
      updateMap();
      refresh();
      startSensors().catch(() => {
        byId('tracking').textContent = 'No se pudieron iniciar todos los sensores. Revisa los permisos del navegador.';
      });
    } else {
      showAuthMode(session.setup_required, session.setup_key_required);
    }
  } catch (error) {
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
  video.removeEventListener('resize', syncOverlaySize);
  camera?.getTracks().forEach(track => track.stop());
  stopLocationWatch();
  camera = undefined;
  video.srcObject = null;
  tracks = [];
  handLandmarks = [];
  overlayHasFrame = false;
  overlay.parentElement.classList.remove('tracking-overlay');
  impulses = [];
  lastHandFrame = -Infinity;
  lastHandVideo = -1;
  lastFrame = 0;
  lastVideo = -1;
  paint.clearRect(0, 0, overlay.width, overlay.height);
  byId('placeholder').hidden = false;
  byId('camState').textContent = 'Apagada';
  byId('camState').classList.remove('is-live');
  setSensorIndicator('cam', 'off', 'Apagada');
  byId('camera').textContent = 'Activar cámara';
  byId('tracking').textContent = 'La detección de manos se activa al encender la cámara.';
}

function syncOverlaySize() {
  if (!video.videoWidth || !video.videoHeight) return;
  if (overlay.width !== video.videoWidth || overlay.height !== video.videoHeight) {
    overlay.width = video.videoWidth;
    overlay.height = video.videoHeight;
    processedFrame.width = video.videoWidth;
    processedFrame.height = video.videoHeight;
    overlayHasFrame = false;
    overlay.parentElement.classList.remove('tracking-overlay');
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
    video.srcObject = camera;
    await video.play();
    if (run !== cameraRun) return;
    syncOverlaySize();
    video.addEventListener('resize', syncOverlaySize);
    byId('placeholder').hidden = true;
    byId('camState').textContent = 'En vivo';
    byId('camState').classList.add('is-live');
    setSensorIndicator('cam', 'active', 'En vivo');
    button.textContent = 'Apagar cámara';
    byId('tracking').textContent = 'Cargando detección de personas y manos…';
    startLocationWatch();
    loadDetection(run);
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
    return;
  } finally {
    cameraStarting = false;
    button.disabled = false;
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
        : 'Detección de manos y personas activa.';
    }
  } catch {
    detectorPromise = undefined;
    if (run === cameraRun) byId('tracking').textContent = 'Modelo no disponible. Revisa internet y vuelve a encender la cámara.';
  }
}

byId('camera').onclick = () => {
  if (camera) disableCamera();
  else enableCamera();
};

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
    if (detector && now - lastHandFrame >= 45 && video.currentTime !== lastHandVideo) {
      syncOverlaySize();
      processedPaint.drawImage(video, 0, 0, processedFrame.width, processedFrame.height);
      handLandmarks = detector.hands.detectForVideo(processedFrame, now).landmarks;
      lastHandFrame = now;
      lastHandVideo = video.currentTime;
      overlayHasFrame = true;
      overlay.parentElement.classList.add('tracking-overlay');
    }
    if (detector && now - lastFrame >= 85 && video.currentTime !== lastVideo) {
      const poseResult = detector.pose.detectForVideo(video, now);
      markSensorReading('cam');
      tracks = posesToTracks(poseResult.landmarks, tracks, (now - lastFrame) / 1000);
      lastFrame = now;
      lastVideo = video.currentTime;
      impulses = impulses.filter(time => now - time < INCIDENT_CONFIRMATION_WINDOW);
      if (possibleIncident(tracks)) {
        impulses.push(now);
        setConfirmation(
          'motionConfirmation',
          'confirming',
          `Movimiento: ${Math.min(impulses.length, INCIDENT_CONFIRMATION_COUNT)}/${INCIDENT_CONFIRMATION_COUNT} · confirmando.`,
        );
        if (impulses.length >= INCIDENT_CONFIRMATION_COUNT &&
            now - impulses[0] >= INCIDENT_CONFIRMATION_DURATION) {
          impulses = [];
          setConfirmation('motionConfirmation', 'confirmed', 'Movimiento: señal confirmada.');
          signalAutomaticThreat('Alarma activada automáticamente por posible agresión.');
          if (!busy && !pending && now - lastAuto > 20000) {
            lastAuto = now;
            createAlert('posible', 'Movimiento rápido sostenido detectado por cámara.');
          }
        }
      } else {
        impulses = [];
        setConfirmation('motionConfirmation', 'off', 'Movimiento: sin amenaza confirmada.');
      }
    }
  } catch {
    detector = detectorPromise = undefined;
    tracks = [];
    handLandmarks = [];
    overlayHasFrame = false;
    overlay.parentElement.classList.remove('tracking-overlay');
    byId('tracking').textContent = 'Se interrumpió el seguimiento. Reinicia la cámara.';
  }
  if (now >= redUntil) redUntil = 0;
  if (overlayHasFrame) {
    paint.clearRect(0, 0, overlay.width, overlay.height);
    paint.drawImage(processedFrame, 0, 0, overlay.width, overlay.height);
    drawHands(paint, handLandmarks, now < redUntil, debugHands, false);
  } else {
    drawHands(paint, handLandmarks, now < redUntil, debugHands);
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
    reverseGeocodeSucceeded = true;
    byId('addressStatus').textContent =
      'Dirección aproximada obtenida de OpenStreetMap.';
  } catch (error) {
    if (currentLocation?.lat !== location.lat || currentLocation?.lon !== location.lon) return;
    byId('addressStatus').textContent =
      `${error.message || 'No se pudo obtener la dirección'}. Se muestran las coordenadas.`;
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
  byId('addressStatus').textContent = 'La dirección aparecerá al obtener la ubicación.';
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
      byId('addressStatus').textContent = 'No hay una dirección porque no se recibió ubicación.';
    } else {
      byId('addressStatus').textContent = 'Mostrando la dirección de la última coordenada válida.';
    }
    updateMap();
  }, {enableHighAccuracy: true, maximumAge: 5000, timeout: 60000});
}

byId('location').onclick = startLocationWatch;

byId('shareLocation').onclick = async () => {
  const button = byId('shareLocation');
  button.disabled = true;
  byId('shareStatus').textContent = 'Obteniendo ubicación y enviando por WhatsApp…';
  let location;
  let address = 'Ubicación no disponible';
  try {
    location = await position();
    address = byId('address').value.trim() || 'Ubicación no disponible';
    const response = await fetch('/api/whatsapp/location', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        address,
        lat: location.lat,
        lon: location.lon,
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo enviar la ubicación');
    if (needsManualWhatsApp(result.delivery)) {
      showWhatsAppFallback(
        byId('shareStatus'),
        [{name: 'tu cuenta', whatsapp: whatsappRecipient}, ...emergencyContacts],
        makeWhatsAppMessage('Ubicación compartida', address, location),
        `${result.delivery}. Pendiente: abre WhatsApp y confirma Enviar:`,
      );
    } else {
      byId('shareStatus').textContent = result.delivery;
    }
  } catch (error) {
    showWhatsAppFallback(
      byId('shareStatus'),
      [{name: 'tu cuenta', whatsapp: whatsappRecipient}, ...emergencyContacts],
      makeWhatsAppMessage('Ubicación compartida', address, location || {}),
      `No se pudo confirmar el envío automático (${error.message || 'error de conexión'}). Pendiente: abre WhatsApp y confirma Enviar:`,
    );
  } finally {
    button.disabled = false;
  }
};

function snapshot() {
  if (!camera || video.readyState < 2) return;
  if (overlayHasFrame) {
    paint.clearRect(0, 0, overlay.width, overlay.height);
    paint.drawImage(processedFrame, 0, 0, overlay.width, overlay.height);
    drawHands(paint, handLandmarks, performance.now() < redUntil, debugHands, false);
  } else {
    drawHands(paint, handLandmarks, performance.now() < redUntil, debugHands);
  }
  const capture = document.createElement('canvas');
  capture.width = Math.min(960, overlay.width);
  capture.height = Math.round(capture.width * overlay.height / overlay.width);
  const ctx = capture.getContext('2d');
  ctx.translate(capture.width, 0);
  ctx.scale(-1, 1);
  if (overlayHasFrame) {
    ctx.drawImage(overlay, 0, 0, capture.width, capture.height);
  } else {
    ctx.drawImage(video, 0, 0, capture.width, capture.height);
    ctx.drawImage(overlay, 0, 0, capture.width, capture.height);
  }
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
  if (needsManualWhatsApp(delivery)) {
    const alertText = pending.details
      ? `${titles[pending.kind]}: ${pending.details}`
      : titles[pending.kind];
    showWhatsAppFallback(
      status,
      [{name: 'tu cuenta', whatsapp: whatsappRecipient}, ...emergencyContacts],
      makeWhatsAppMessage(alertText, pending.address, pending),
      `${summary}. Envío automático no confirmado. Abre un chat y pulsa Enviar para mandar el aviso manualmente:`,
    );
  } else {
    status.textContent = summary;
  }
  if (pending.kind === 'panico') byId('panicStatus').textContent = delivery;
  pending = undefined;
  refresh();
}

async function createAlert(kind, details = '') {
  if (busy || pending) return;
  busy = true;
  updateButtons();
  status.textContent = 'Preparando alerta…';
  const id = crypto.randomUUID();
  const location = position();
  const photos = [];
  if (kind === 'posible') {
    redUntil = performance.now() + 3500;
  }
  try {
    const captureRun = cameraRun;
    if (camera && video.readyState >= 2) {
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
    status.textContent = pending ? 'Guardado sin confirmar. Puedes reintentar.' : 'No se pudo preparar la alerta.';
    if (pending) {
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
    await refresh();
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
  if (sirenContext) {
    sirenContext.close().catch(() => {});
    sirenContext = undefined;
  }
}

function startSiren() {
  stopSiren();
  sirenContext = new AudioContext();
  const oscillator = sirenContext.createOscillator();
  const gain = sirenContext.createGain();
  oscillator.type = 'sawtooth';
  gain.gain.value = 0.12;
  oscillator.connect(gain);
  gain.connect(sirenContext.destination);
  oscillator.start();
  const context = sirenContext;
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
    oscillator.frequency.setTargetAtTime(high ? 900 : 500, sirenContext.currentTime, 0.08);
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
  activateAlarm('Alarma activada. Guardando y enviando avisos…');
  await createAlert('panico', 'Alarma de pánico activada por el usuario');
};
byId('stopAlarm').onclick = deactivateAlarm;
loadSession();
