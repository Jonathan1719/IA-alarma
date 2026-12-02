# Alerta IA · Monitor local

Prototipo académico del Grupo 4 de 4to A DS, basado en la especificación del Sistema Integrado de Alarma y Notificación Inteligente mediante IA. Incluye monitoreo, detección automática de posibles agresiones, aviso por correo y consulta de evidencias. Los flujos institucionales de cuentas, roles, brigadas, reportes y auditoría corresponden a una ampliación del proyecto.

## Arrancar en Windows

1. Instala Python 3.10 o superior y extrae el ZIP.
2. Abre la carpeta que contiene `app.py` en VS Code. En la terminal PowerShell ejecuta:

   ```powershell
   python app.py
   ```

3. Abre http://localhost:8000 en Chrome o Edge. La primera cuenta que se registra es la administradora; usa correo, contraseña y WhatsApp ecuatoriano, preferentemente en formato internacional `+593 983 625 739` (también se acepta `0983625739`). El WhatsApp de la cuenta es el contacto principal y recibe primero los avisos. La contraseña se guarda como hash. Al iniciar sesión, la app solicita permisos para encender la cámara y el micrófono y activar el reconocimiento de voz. La detección automática funciona mientras la página esté abierta y los permisos estén concedidos. El seguimiento descarga MediaPipe y los modelos de pose y manos por internet.

En Linux o macOS, ejecuta `python3 app.py`. El servidor escucha únicamente en la misma computadora. Si el puerto está ocupado, usa `$env:ALARMA_PORT = "8001"` antes de arrancar y abre el puerto correspondiente.

## Abrir desde un teléfono con VS Code

La app completa (página y API) escucha en el puerto `8000`; no uses el puerto `4200` de otro proyecto. Inicia `app.py` y reenvía el puerto `8000` desde la pestaña **Ports** de VS Code. Conserva la visibilidad **Private**. Copia el origen HTTPS asignado al puerto, detén el servidor con `Ctrl+C` y vuelve a iniciarlo permitiendo solo ese origen:

```powershell
$env:ALARMA_ALLOWED_ORIGIN = "https://TU-DOMINIO-8000.devtunnels.ms"
python app.py
```

Reemplaza el ejemplo por el origen HTTPS exacto que muestra VS Code, sin una ruta final. Abre esa misma dirección en el teléfono y autentícate con la cuenta autorizada para el túnel. No cambies la visibilidad a **Public**: la aplicación procesa cámara, ubicación y evidencias.

## Publicar en Render

En Render crea un **Web Service** desde el repositorio y selecciona el entorno **Python 3**. Si `app.py` está en la raíz del repositorio, deja vacío **Root Directory**. Usa estos comandos:

```text
Build Command: pip install -r requirements.txt
Start Command: python app.py
```

Render proporciona el puerto, la dirección HTTPS y los certificados. La app usa el puerto `PORT`, escucha en `0.0.0.0` cuando ese puerto está configurado y toma el origen público de `RENDER_EXTERNAL_URL`. No publiques claves SMTP o de WhatsApp en GitHub: configúralas en **Environment Variables** de Render.

Antes de permitir el registro de la primera cuenta, configura en Render `ALARMA_REGISTRATION_KEY` con un valor aleatorio secreto. Puedes generarlo localmente con `python -c "import secrets; print(secrets.token_urlsafe(32))"` y copiarlo directamente al panel de Render. La página solicitará ese código al crear la primera cuenta. No lo compartas junto con el enlace público. Después de crear la cuenta, el registro queda cerrado.

La base de datos se guarda en `datos/alertas.sqlite3` por defecto. El sistema de archivos de los servicios gratuitos de Render no es persistente: los reinicios o despliegues pueden borrar la cuenta, alertas y fotos. Para conservarlos, añade un disco persistente al servicio y configura `ALARMA_DB` con una ruta dentro del punto de montaje del disco, por ejemplo `/var/data/alertas.sqlite3`. No uses datos reales sensibles en una demostración pública.

## Roles y botón de pánico

- La primera cuenta registrada es la administradora y conserva el panel de monitoreo actual. Desde **Crear cuentas de usuario** puede añadir cuentas con correo y contraseña; el registro público de nuevas cuentas no está habilitado.
- La cuenta de usuario muestra una cámara normal y su ubicación en ese dispositivo. El video no se transmite al administrador. Al activar **Pánico**, se guarda la ubicación disponible y hasta 3 capturas JPEG en el historial del administrador.
- El aviso de pánico intenta llegar al WhatsApp y al correo configurados en la cuenta administradora. WhatsApp no adjunta las fotos: el administrador las revisa en el historial autenticado de la aplicación. Para que el envío automático funcione, configura los canales descritos abajo; de lo contrario, el historial igual registra la alerta y el estado indica que falta configuración.
- Las cámaras del panel administrativo son dos vistas locales del mismo dispositivo: una con seguimiento y otra normal. La segunda no es una transmisión de la cámara del usuario.

## Probar las funciones

- Al iniciar sesión, la cámara, el micrófono, el medidor de audio y la detección de amenazas por voz se activan automáticamente después de conceder los permisos del navegador. Los botones permiten apagarlos manualmente. El medidor procesa el audio en el navegador y no lo graba.
- Chrome puede enviar audio al servicio de reconocimiento de voz. No se guardan grabaciones; para confirmar una amenaza, la aplicación requiere dos detecciones de frases configuradas en 8 segundos y guarda el texto reconocido como evidencia. La detección por palabras clave puede equivocarse y no comprende el contexto.
- El panel muestra el estado real de cámara, ubicación y audio; los permisos denegados y errores se marcan. Cada sensor incluye la antigüedad de su última lectura. La ubicación con precisión superior a ±91 m se indica como baja. La alarma presenta el progreso de confirmación de voz y movimiento. El texto explica que “sin amenaza confirmada” solo significa que no se ha cumplido la regla heurística; no certifica que el entorno sea seguro.
- La detección automática sigue hasta 3 personas mediante pose y hasta 6 manos; dibuja el esqueleto corporal y los puntos visibles en azul, además de los 21 puntos de cada mano. Coloca la cámara de seguimiento para que la persona salga completa dentro del encuadre; no puede mostrar partes que queden fuera. Al confirmar dos movimientos rápidos hacia otra persona, solo el marco de esa cámara de seguimiento se ilumina en rojo brevemente; la vista normal no cambia. Un golpe único, brazos o cuerpo fuera de cuadro, oclusiones, poca luz o una persona no detectada pueden impedir la alerta. Para voz se requieren dos detecciones de frases configuradas en 8 segundos. La sirena automática se apaga 1 segundo después de la última señal confirmada; la alarma manual de pánico permanece activa hasta apagarla. Si el navegador bloquea el audio, pulsa **Habilitar sonido de alarma**. Hay un intervalo mínimo de 20 segundos entre alertas automáticas. Es una heurística experimental, no mide un porcentaje fiable de confianza y puede omitir incidentes o marcar movimientos normales. No la uses como protección garantizada; prueba en un entorno controlado.
- Al activar la cámara también se inicia el seguimiento de ubicación del dispositivo. El navegador no informa si Windows obtuvo la ubicación por GPS o por redes. El mapa y su enlace a Google Maps se actualizan cuando llegan coordenadas; la dirección aproximada se consulta en OpenStreetMap. Si falla la red o esa consulta, se muestran las coordenadas disponibles. Si falla la ubicación, la app puede usar la última coordenada válida recibida en esta sesión durante un máximo de 15 minutos, indicando su antigüedad y precisión; no la guarda al cerrar sesión. La notificación manual preparada incluye un enlace directo de Google Maps si hay coordenadas. Para permisos, pulsa el icono junto a la dirección y permite **Ubicación**; en Windows, activa **Configuración > Privacidad y seguridad > Ubicación**, **Servicios de ubicación** y **Permitir que las aplicaciones de escritorio accedan a tu ubicación**.
- Los números se muestran en formato internacional `+593 9XX XXX XXX` (también se acepta `09XXXXXXXX`). El número de la cuenta es el contacto principal y se procesa primero; **Contactos de emergencia** contiene los contactos secundarios que puedes agregar, editar y eliminar. La interfaz indica si WhatsApp está configurado con Cloud API o en modo manual. En modo manual, abre el chat y pulsa **Enviar**; la app indica que el aviso queda pendiente hasta esa acción. En modo API, distingue la aceptación del mensaje por Meta de su entrega final. Puedes copiar el mensaje y el enlace GPS en un clic; el enlace **Llamar al 911 · Ecuador** usa la aplicación de llamadas del dispositivo.
- **Verificar sensores · sin enviar alerta** consulta permisos disponibles y lecturas actuales sin solicitar permisos nuevos, activar la sirena, guardar una alerta ni enviar mensajes. Para comprobar sensores, permite su acceso y luego vuelve a ejecutar la prueba.
- El historial muestra hora, tipo y origen de detección, texto reconocido cuando aplica, número de fotos y estado por canal/contacto. No se calcula ni presenta un nivel de confianza inventado. Cada evento puede guardar hasta 3 fotos JPEG fijas si la cámara está activa, texto asociado, marca de tiempo y coordenadas; no se graba audio ni video continuo. Las alertas y fotos se almacenan en `datos/alertas.sqlite3` y persisten al cerrar la aplicación. Puedes borrar un evento o todo el historial, siempre con confirmación; conserva esa carpeta si quieres mantener las evidencias.
- Las coordenadas recientes se conservan solo en memoria durante la sesión, como máximo 15 minutos, y se muestran con antigüedad y precisión. Si falla el geocodificador de OpenStreetMap o la conexión, la aplicación conserva el enlace GPS directo cuando hay coordenadas; si WhatsApp no puede enviar automáticamente, ofrece enlaces manuales. Sin ubicación reciente, el mensaje indica que no hay coordenada válida en lugar de inventar una.
- Usa **Eliminar alerta y fotos** en una tarjeta para borrar ese incidente y sus evidencias. **Eliminar todo el historial** borra todos los incidentes y todas las fotos. Ambas acciones requieren confirmación y no se pueden deshacer.

## Configurar el correo

Con el servidor detenido, configura en PowerShell las credenciales SMTP del remitente. Si usas Gmail, activa la verificación en dos pasos y crea una **contraseña de aplicación** desde la seguridad de tu cuenta de Google. No uses ni compartas tu contraseña normal de Gmail. Los avisos se envían al correo usado para crear la cuenta.

```powershell
$env:SMTP_HOST = "smtp.gmail.com"
$env:SMTP_PORT = "465"
$env:SMTP_USER = "tu-cuenta@gmail.com"
$smtpSecret = Read-Host "Contraseña de aplicación SMTP" -AsSecureString
$env:SMTP_PASSWORD = [System.Net.NetworkCredential]::new("", $smtpSecret).Password
Remove-Variable smtpSecret
python app.py
```

Reemplaza `tu-cuenta@gmail.com` por la cuenta remitente y escribe la contraseña de aplicación cuando PowerShell la solicite; no aparecerá en pantalla. Si usas el túnel del teléfono, configura también `ALARMA_ALLOWED_ORIGIN` con el origen HTTPS exacto del puerto 8000 antes de arrancar. `SMTP_FROM` es opcional y por defecto se usa `SMTP_USER`. Usa los datos SMTP que indique tu proveedor si no es Gmail. Si cierras PowerShell, configura de nuevo las variables antes de volver a iniciar el servidor.

El historial distingue el guardado local del resultado SMTP. La aceptación por SMTP indica que el servidor aceptó el mensaje, y la recepción se verifica en la bandeja del contacto. Las fotos se conservan localmente. Este proyecto usa correo como canal de notificación.

## Configurar WhatsApp Business

El destinatario incluye el WhatsApp de la cuenta y todos los contactos de emergencia. Para envíos automáticos se necesita una cuenta de Meta Business, una aplicación con WhatsApp Cloud API, un número remitente configurado, el **Phone Number ID** de Meta, un token de acceso y una plantilla aprobada. El botón de pánico y las alertas detectadas envían el aviso al guardar; el botón de ubicación envía la dirección y el enlace GPS. Sin Cloud API, los botones de contacto y ubicación ofrecen abrir WhatsApp con el mensaje preparado, pero debes pulsar **Enviar** en WhatsApp. Un número telefónico o un enlace `wa.me` no permiten envíos automáticos. La plantilla debe tener tres campos de texto en el cuerpo, en este orden: tipo de alerta, dirección y enlace del mapa. Por ejemplo: `Alerta: {{1}}. Lugar: {{2}}. Mapa: {{3}}.`. Configura las credenciales en PowerShell antes de iniciar el servidor; nunca guardes el token en el código ni lo compartas:

```powershell
$env:WHATSAPP_API_VERSION = "vXX.0" # reemplaza por una versión vigente de Graph API
$env:WHATSAPP_PHONE_NUMBER_ID = "ID_DEL_NUMERO"
$env:WHATSAPP_ACCESS_TOKEN = [System.Net.NetworkCredential]::new("", (Read-Host "Token de acceso de WhatsApp" -AsSecureString)).Password
$env:WHATSAPP_TEMPLATE = "nombre_de_plantilla_aprobada"
$env:WHATSAPP_TEMPLATE_LANGUAGE = "es"
python app.py
```

El historial indica por separado si cada canal está sin configurar, falló o aceptó la alerta. Si falta configuración, la aplicación indica qué nombres de variables no llegaron al servidor, sin mostrar sus valores; si Meta rechaza el envío, muestra su código y motivo. La API puede aceptar el envío sin que eso garantice su entrega al destinatario. El número registrado debe estar autorizado como destinatario de WhatsApp Business.

Conserva `datos/alertas.sqlite3`: contiene la cuenta administradora, las cuentas de usuario, el historial y las evidencias. No existe recuperación automática de contraseña; mantén segura la carpeta de datos y el equipo. Usa este prototipo en una demostración controlada, con consentimiento de quienes aparezcan en la cámara. La detección es experimental y no garantiza protección ni respuesta de emergencia.
