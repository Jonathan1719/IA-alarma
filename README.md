# Alerta IA · Monitor local

Prototipo académico del Grupo 4 de 4to A DS, basado en la especificación del Sistema Integrado de Alarma y Notificación Inteligente mediante IA. Incluye monitoreo, detección automática de posibles agresiones, aviso por correo y consulta de evidencias. Los flujos institucionales de cuentas, roles, brigadas, reportes y auditoría corresponden a una ampliación del proyecto.

## Arrancar en Windows

1. Instala Python 3.13 y extrae el ZIP.
2. Abre la carpeta que contiene `app.py` en VS Code y, una sola vez, crea el entorno e instala las dependencias:

   ```powershell
   & "$env:LOCALAPPDATA\Programs\Python\Python313\python.exe" -m venv ..\.venv-313
   & ..\.venv-313\Scripts\python.exe -m pip install -r requirements.txt
   ```

3. En Windows, inicia siempre con el entorno Python 3.13 del workspace:

   ```powershell
   .\iniciar.ps1
   ```

   El script evita iniciar accidentalmente el servidor con el entorno Python 3.14 incompatible.

4. Inicia la app y abre http://localhost:8001 en Chrome o Edge para crear la cuenta administradora. El administrador usa ese puerto local; el puerto `8000` queda reservado para las cuentas de usuario. La primera cuenta que se registra es la administradora; usa correo, contraseña y WhatsApp ecuatoriano, preferentemente en formato internacional `+593 983 625 739` (también se acepta `0983625739`). El WhatsApp de la cuenta es el contacto principal y recibe primero los avisos. La contraseña se guarda como hash. Al iniciar sesión, la app solicita permisos para encender la cámara y el micrófono y activar el reconocimiento de voz. La detección automática funciona mientras la página esté abierta y los permisos estén concedidos. El seguimiento descarga MediaPipe y los modelos de pose y manos por internet. El detector de objetos usa OWLv2 con Transformers/PyTorch; descarga sus pesos (aprox. 620 MB) la primera vez que se solicita una detección y los conserva en la caché local.

En Linux o macOS, ejecuta `python3 app.py`. Por defecto, la aplicación inicia dos puertos en un mismo proceso y comparte entre ellos las alertas y el chat: usuario `8000`, administrador `8001`. Cada puerto mantiene una sesión de navegador independiente, incluso si se abren ambos en el mismo navegador. Ambos escuchan solo en la computadora anfitriona. Si un puerto está ocupado, define `ALARMA_USER_PORT` o `ALARMA_ADMIN_PORT` antes de iniciar. Si el proceso tiene configurada la variable `PORT` del servicio de alojamiento, se conserva un solo puerto compartido.

## Abrir desde un teléfono con VS Code

El teléfono usa el puerto `8000` y el administrador abre `http://localhost:8001` en la computadora anfitriona. La app corre en un mismo proceso, por lo que ambos puertos comparten la base de datos, las alertas y el chat. En VS Code, reenvía solo el puerto `8000` desde la pestaña **Ports** y conserva la visibilidad **Private**. Copia el origen HTTPS asignado al puerto `8000`, detén el servidor con `Ctrl+C` y vuelve a iniciarlo permitiendo ese origen:

```powershell
$env:ALARMA_ALLOWED_ORIGIN = "https://TU-DOMINIO-8000.devtunnels.ms"
.\iniciar.ps1
```

Reemplaza el ejemplo por el origen HTTPS exacto que muestra VS Code, sin una ruta final. Abre esa dirección HTTPS en el teléfono e inicia sesión con la cuenta de usuario que creó el administrador. No uses `localhost` en el teléfono: allí apuntaría al propio teléfono, no a la computadora. No reenvíes el puerto `8001` y no cambies la visibilidad del túnel a **Public**; la aplicación procesa cámara, ubicación y evidencias.

## Publicar en Render

En Render crea un **Web Service** desde el repositorio y selecciona el entorno **Python 3**. Si `app.py` está en la raíz del repositorio, deja vacío **Root Directory**. Usa estos comandos:

```text
Build Command: pip install -r requirements.txt
Start Command: python app.py
```

Render proporciona el puerto, la dirección HTTPS y los certificados. La app usa el puerto `PORT`, escucha en `0.0.0.0` cuando ese puerto está configurado y toma el origen público de `RENDER_EXTERNAL_URL`. No publiques claves SMTP o de WhatsApp en GitHub: configúralas en **Environment Variables** de Render.

Antes de permitir el registro de la primera cuenta, configura en Render `ALARMA_REGISTRATION_KEY` con un valor aleatorio secreto. Puedes generarlo localmente con `python -c "import secrets; print(secrets.token_urlsafe(32))"` y copiarlo directamente al panel de Render. La página solicitará ese código al crear la primera cuenta. No lo compartas junto con el enlace público. Después de crear la cuenta, el registro queda cerrado.

La base de datos se guarda en `datos/alertas.sqlite3` por defecto. El sistema de archivos de los servicios gratuitos de Render no es persistente: los reinicios o despliegues pueden borrar la cuenta, alertas y fotos. Para conservarlos, añade un disco persistente al servicio y configura `ALARMA_DB` con una ruta dentro del punto de montaje del disco, por ejemplo `/var/data/alertas.sqlite3`. No uses datos reales sensibles en una demostración pública.

## APK Android con Kivy y GitHub Actions

El proyecto incluye un cliente Android Kivy en `android-client/` y un workflow Buildozer en `.github/workflows/build-android.yml`. El workflow se ejecuta al subir cambios de `android-client/` a `main` o manualmente desde **Actions > Build Android APK**. Instala Android platform 35 y Build Tools 35.0.0 estables, compila un APK de depuración y lo publica como artefacto descargable de esa ejecución. El APK requiere Android 7.0 (API 24) o posterior; esa API mínima permite compilar las funciones nativas de Python que no están disponibles en API 23. El SDK se fija así para evitar que Buildozer seleccione versiones preliminares de Build Tools; no compila el servidor Python dentro del APK. Si la compilación falla, `alerta-ia-build-diagnostics` contiene las últimas 300 líneas del log sin el bloque de variables del runner.

Al abrir el APK, escribe únicamente el origen HTTPS del servidor desplegado, por ejemplo `https://mi-app.example.com`, sin `/login`, rutas, parámetros ni claves. La app web, las cuentas, alertas, chat y el detector OWLv2/PyTorch siguen ejecutándose en ese servidor; teléfono y administrador deben conectarse al mismo origen. El APK pide permisos Android para cámara, micrófono y ubicación. Mantén la app abierta para el monitoreo: Android puede pausarla en segundo plano o al cerrarla. El reconocimiento de voz en Android WebView depende de la versión del sistema y requiere validación en el teléfono; no dependas de él ni de las detecciones para una emergencia.

GitHub Actions puede construir el APK sin costo dentro de sus límites, pero no aloja ni mantiene encendido el backend. Un alojamiento gratuito puede dormir, quedarse sin memoria para OWLv2 o borrar la base SQLite; para conservar cuentas y alertas se necesita almacenamiento persistente. El repositorio está conectado a GitHub; los APK y los diagnósticos se descargan desde los artefactos de cada ejecución de Actions.

## Roles y botón de pánico

- La primera cuenta registrada es la administradora y conserva el panel de monitoreo actual. En el puerto de usuario, las personas pueden registrarse inmediatamente con nombre, correo y contraseña; la cuenta queda activa y aparece en la lista del administrador. El administrador también puede crear cuentas desde su panel. Las contraseñas se guardan como hash y nunca se muestran; nombre y correo sí son visibles para el administrador. Mantén el túnel de acceso en modo **Private** para limitar quién puede alcanzar el registro.
- Al iniciar sesión y permitir la cámara, la cuenta de usuario comparte automáticamente con el administrador hasta cuatro cuadros por segundo, de hasta 480 px, con el esqueleto y las articulaciones detectadas. El teléfono muestra el estado y permite detener o volver a iniciar la transmisión. Ante una interrupción temporal, la transmisión continua intenta reconectarse automáticamente con pausas crecientes. No se guarda video: el servidor conserva solo el último cuadro en memoria y lo elimina tras 12 segundos sin recibir nuevos cuadros. La transmisión termina al detenerla o cerrar sesión. Para el análisis de objetos, el navegador envía además hasta un cuadro JPEG por segundo; esos cuadros tampoco se conservan. Frases de ayuda, insultos, riesgos potenciales de armas y movimientos bruscos pueden generar una alerta al administrador, con ubicación y hasta 3 capturas. La señal manual palma abierta → pulgar recogido → puño cerrado avisa al administrador sin activar la sirena local.
- La vista de usuario también analiza posturas y posibles armas. **Modo antirrobo** se activa al iniciar sesión y hace sonar la alarma inmediatamente ante un movimiento brusco de brazo/cuerpo o una acción agresiva probable. No reconoce un robo ni detecta específicamente el teléfono: puede dar falsas alarmas o no detectar un arrebato. La alarma del navegador tampoco es fiable si la página se cierra, queda suspendida o el teléfono es silenciado.
- El aviso de pánico se muestra en el panel administrativo mientras esté abierto, se consulta cada 2 segundos y se intenta enviar por correo al administrador. WhatsApp no adjunta las fotos y requiere abrir WhatsApp y confirmar el envío; el administrador revisa las capturas en el historial autenticado. Configura SMTP para recibir correos.
- El panel del administrador muestra las cámaras locales de su dispositivo y las cámaras de usuarios conectados que hayan permitido el acceso. La transmisión remota se actualiza con hasta cuatro cuadros por segundo; no se graba ni conserva video continuo.
- Las alertas generadas por SOS, frases de ayuda, gestos y detecciones se envían automáticamente al panel del administrador; el usuario no tiene que escribir en el chat. El usuario ve las respuestas del administrador mientras la app está abierta. El administrador puede enviar texto o estados rápidos como **Alerta recibida**, **Voy en camino** y **Emergencia registrada**. Los mensajes y sus respuestas quedan guardados en la base de datos; WhatsApp no forma parte del chat.

## Probar las funciones

- Al iniciar sesión, la cámara, el micrófono, el medidor de audio y la detección de voz se activan automáticamente después de conceder los permisos del navegador. En la cuenta de usuario, si el navegador bloquea el inicio automático, pulsa **Activar detección de voz**; el botón también permite detenerla. El medidor procesa el audio en el navegador y no lo graba.
- Chrome puede enviar audio al servicio de reconocimiento de voz. El micrófono solo se graba si el usuario activa expresamente **clips de audio de evidencia**; al detectar un insulto o una amenaza que genera alerta, se captura un clip visible de hasta 10 segundos, no una grabación continua. El clip se conserva en el almacenamiento local del navegador y se comparte con el administrador junto a la alerta. El usuario puede borrar clips individuales o todos sus clips tanto del dispositivo como del servidor desde la app; eliminar una alerta o todo el historial también elimina el audio del servidor. Las frases de ayuda activan una alerta de inmediato, los insultos activan una alerta al detectarse y las amenazas configuradas requieren dos detecciones en 8 segundos. El texto reconocido se guarda como evidencia. La detección por palabras clave puede equivocarse, no comprende el contexto ni garantiza que se oiga una amenaza. El gesto palma abierta → pulgar recogido → puño cerrado avisa silenciosamente al administrador; el seguimiento visual puede fallar por iluminación, encuadre, oclusiones o movimientos, por lo que no se debe depender de él como mecanismo de seguridad.
- El panel muestra el estado real de cámara, ubicación y audio; los permisos denegados y errores se marcan. Cada sensor incluye la antigüedad de su última lectura. La ubicación con precisión superior a ±91 m se indica como baja. La alarma presenta el progreso de confirmación de voz y movimiento. El texto explica que “sin amenaza confirmada” solo significa que no se ha cumplido la regla heurística; no certifica que el entorno sea seguro.
- En las cuentas de usuario, la cámara sigue mostrando una imagen normal mientras MediaPipe analiza posturas en el navegador y OWLv2 analiza hasta un cuadro por segundo en el servidor de la aplicación. Los cuadros de análisis no se conservan. **Modo antirrobo** está activo por defecto: al detectar movimiento brusco, una acción agresiva probable o un posible riesgo de arma, suena la sirena y se intenta enviar un aviso al administrador, con un intervalo mínimo de 20 segundos entre alertas automáticas. La cámara ya se comparte en vivo con el administrador mientras la cuenta está conectada, salvo que el usuario la detenga. Es una heurística experimental, no identifica el robo ni el teléfono, y puede omitir incidentes o generar falsas alarmas; no dependas de ella para protegerte.
- La detección automática sigue hasta 3 personas mediante el modelo corporal MediaPipe Full y hasta 6 manos; dibuja en azul el cuerpo (sin puntos faciales) y los 21 puntos de cada mano. La cámara del usuario muestra la imagen normal por defecto; los controles permiten alternar frontal/trasera e invertir la imagen. Para reducir la carga del teléfono, el análisis del usuario usa cuadros de hasta 480 px y se ejecuta como máximo 5 veces por segundo; en el panel administrador local se mantienen hasta 640 px y 10 análisis por segundo. La vista de cámara continúa en vivo mientras se actualiza el esqueleto. El panel indica la resolución y la frecuencia real de análisis. Coloca la cámara para que la persona salga completa dentro del encuadre; no puede mostrar partes que queden fuera. Un movimiento rápido de brazo extendido hacia otra persona puede generar una alerta desde una sola detección; gestos normales también pueden activarla y una oclusión, poca luz, movimiento fuera de cuadro o una persona no detectada pueden impedirla. OWLv2 consulta `handgun`, `rifle`, `knife` y `katana sword`, dibuja cajas y etiquetas en español, y alerta desde la primera respuesta si la caja del objeto está cerca de una persona detectada; si no, espera dos respuestas consecutivas. Si la caja del arma se solapa o queda cerca de la caja corporal, se marca como posible riesgo cerca de una persona; esa relación es geométrica y no determina quién sujeta el objeto, hacia dónde apunta ni si existe intención de autolesión. Ante fallos de conexión, el detector reintenta automáticamente con pausas crecientes. OWLv2 es experimental, no está especializado ni validado para armas; puede confundir objetos u omitirlos. Los puntajes no son probabilidades calibradas. Confirma visualmente y no dependas de la app para tu seguridad. Al usar `localhost`, el cuadro se envía al endpoint de esta misma aplicación en el equipo; no se envían imágenes a Hugging Face ni a una API externa de visión. Solo se descargan allí los pesos del modelo. Si alojas la app fuera del equipo, los cuadros se envían a ese servidor para inferencia. El modelo requiere Python/PyTorch y suficiente memoria; si falta una dependencia o no se pueden descargar los pesos, el panel muestra el error. Las amenazas configuradas requieren dos detecciones en 8 segundos; frases de auxilio e insultos pueden activar alertas inmediatamente. La sirena automática se apaga 2.5 segundos después de la última señal confirmada; la alarma manual de pánico permanece activa hasta apagarla. Si el navegador bloquea el audio, pulsa **Habilitar sonido de alarma**. Hay un intervalo mínimo de 20 segundos entre alertas automáticas. La heurística es experimental y puede omitir incidentes o marcar movimientos normales; pruébala en un entorno controlado.
- Al activar la cámara también se inicia el seguimiento de ubicación del dispositivo. El navegador no informa si Windows obtuvo la ubicación por GPS o por redes. El mapa y su enlace a Google Maps se actualizan cuando llegan coordenadas; la dirección aproximada se consulta en OpenStreetMap. Si falla la red o esa consulta, se muestran las coordenadas disponibles. Si falla la ubicación, la app puede usar la última coordenada válida recibida en esta sesión durante un máximo de 15 minutos, indicando su antigüedad y precisión; no la guarda al cerrar sesión. La notificación manual preparada incluye un enlace directo de Google Maps si hay coordenadas. Para permisos, pulsa el icono junto a la dirección y permite **Ubicación**; en Windows, activa **Configuración > Privacidad y seguridad > Ubicación**, **Servicios de ubicación** y **Permitir que las aplicaciones de escritorio accedan a tu ubicación**.
- Los números se muestran en formato internacional `+593 9XX XXX XXX` (también se acepta `09XXXXXXXX`). El número de la cuenta es el contacto principal y se procesa primero; **Contactos de emergencia** contiene los contactos secundarios que puedes agregar, editar y eliminar. La interfaz indica si WhatsApp está configurado con Cloud API o en modo manual. En modo manual, abre el chat y pulsa **Enviar**; la app indica que el aviso queda pendiente hasta esa acción. En modo API, distingue la aceptación del mensaje por Meta de su entrega final. Puedes copiar el mensaje y el enlace GPS en un clic; el enlace **Llamar al 911 · Ecuador** usa la aplicación de llamadas del dispositivo.
- **Verificar sensores · sin enviar alerta** consulta permisos disponibles y lecturas actuales sin solicitar permisos nuevos, activar la sirena, guardar una alerta ni enviar mensajes. Para comprobar sensores, permite su acceso y luego vuelve a ejecutar la prueba.
- El historial muestra hora, tipo y origen de detección, texto reconocido cuando aplica, número de fotos, disponibilidad de audio y estado por canal/contacto. No se calcula ni presenta un nivel de confianza inventado. Cada evento puede guardar hasta 3 fotos JPEG fijas y, solo si el usuario dio permiso, un clip de audio de hasta 10 segundos; no se graba video continuo ni audio continuo. Los archivos del servidor se almacenan en `datos/alertas.sqlite3` y persisten al cerrar la aplicación. Puedes borrar un evento o todo el historial, siempre con confirmación; la copia local del audio también puede borrarse desde el dispositivo.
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

## Enviar mensajes por WhatsApp manualmente

WhatsApp no se envía en segundo plano ni usa Twilio. Al guardar una alerta, la aplicación prepara enlaces con el mensaje, la dirección y el mapa para la cuenta y cada contacto de emergencia. Pulsa **Abrir WhatsApp** para cada chat y confirma **Enviar** dentro de WhatsApp. El botón de ubicación y el botón de alerta de cada contacto siguen el mismo flujo manual. Si un usuario activa pánico desde su cuenta, puede abrir WhatsApp, elegir el destinatario y enviar el mensaje preparado.

No hace falta configurar una plantilla, credenciales de Twilio ni un Sandbox. El correo sigue el flujo SMTP si está configurado. WhatsApp debe estar disponible en el dispositivo para completar el envío manual.

Conserva `datos/alertas.sqlite3`: contiene la cuenta administradora, las cuentas de usuario, el historial y las evidencias. No existe recuperación automática de contraseña; mantén segura la carpeta de datos y el equipo. Usa este prototipo en una demostración controlada, con consentimiento de quienes aparezcan en la cámara. La detección es experimental y no garantiza protección ni respuesta de emergencia.
