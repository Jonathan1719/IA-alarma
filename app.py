import base64
import binascii
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import smtplib
import sqlite3
import threading
import time
from contextlib import closing
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from urllib.parse import parse_qs, urlencode, urlsplit

from dotenv import load_dotenv
from weapon_detector import WeaponDetectorUnavailable, detect_weapon_objects

ROOT = Path(__file__).resolve().parent
load_dotenv(ROOT / ".env")
DB = Path(os.environ.get("ALARMA_DB", ROOT / "datos" / "alertas.sqlite3"))
if "PORT" in os.environ:
    USER_PORT = int(os.environ["PORT"])
    ADMIN_PORT = USER_PORT
else:
    USER_PORT = int(os.environ.get("ALARMA_USER_PORT", os.environ.get("ALARMA_PORT", 8000)))
    ADMIN_PORT = int(os.environ.get("ALARMA_ADMIN_PORT", USER_PORT + 1))
PORT = USER_PORT
HOST = os.environ.get(
    "ALARMA_HOST", "0.0.0.0" if "PORT" in os.environ else "127.0.0.1"
)
ALLOWED_ORIGIN = os.environ.get(
    "ALARMA_ALLOWED_ORIGIN", os.environ.get("RENDER_EXTERNAL_URL", "")
).rstrip("/")
REGISTRATION_KEY = os.environ.get("ALARMA_REGISTRATION_KEY", "")
LIMIT = 6_000_000
PASSWORD_ITERATIONS = 600_000
SESSION_TTL = 8 * 60 * 60
SESSIONS = {}
SESSION_IDENTITIES = {}
SESSIONS_LOCK = threading.Lock()
GEOCODE_LOCK = threading.Lock()
LAST_GEOCODE_REQUEST = 0.0
LIVE_SHARES = {}
LIVE_SHARES_LOCK = threading.Lock()


def initialize():
    DB.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(DB)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS alerts (
            id TEXT PRIMARY KEY, created TEXT NOT NULL, kind TEXT NOT NULL,
            address TEXT NOT NULL, lat REAL, lon REAL, delivery TEXT NOT NULL
        )""")
        columns = {row[1] for row in db.execute("PRAGMA table_info(alerts)")}
        if "details" not in columns:
            db.execute("ALTER TABLE alerts ADD COLUMN details TEXT NOT NULL DEFAULT ''")
        if "owner_email" not in columns:
            db.execute("ALTER TABLE alerts ADD COLUMN owner_email TEXT NOT NULL DEFAULT ''")
        db.execute("""CREATE TABLE IF NOT EXISTS photos (
            alert_id TEXT NOT NULL REFERENCES alerts(id), position INTEGER NOT NULL,
            jpeg BLOB NOT NULL, PRIMARY KEY(alert_id, position)
        )""")
        db.execute("""CREATE TABLE IF NOT EXISTS alert_audio (
            alert_id TEXT PRIMARY KEY REFERENCES alerts(id),
            mime_type TEXT NOT NULL, audio BLOB NOT NULL, created TEXT NOT NULL
        )""")
        db.execute("""CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY CHECK (id = 1), email TEXT NOT NULL UNIQUE,
            password_salt TEXT NOT NULL, password_hash TEXT NOT NULL,
            whatsapp TEXT NOT NULL
        )""")
        db.execute("""CREATE TABLE IF NOT EXISTS emergency_contacts (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, whatsapp TEXT NOT NULL
        )""")
        db.execute("""CREATE TABLE IF NOT EXISTS app_users (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
            password_salt TEXT NOT NULL, password_hash TEXT NOT NULL,
            created TEXT NOT NULL
        )""")
        db.execute("""CREATE TABLE IF NOT EXISTS messages (
            id TEXT PRIMARY KEY, thread_email TEXT NOT NULL,
            sender_email TEXT NOT NULL, recipient_email TEXT NOT NULL,
            body TEXT NOT NULL, created TEXT NOT NULL,
            is_read INTEGER NOT NULL DEFAULT 0
        )""")
        db.execute("CREATE INDEX IF NOT EXISTS messages_thread_created "
                   "ON messages(thread_email,created)")
        account = db.execute("SELECT whatsapp FROM users WHERE id=1").fetchone()
        if account:
            try:
                local_number, _ = normalize_whatsapp(account[0])
            except ValueError:
                pass
            else:
                if account[0] != local_number:
                    db.execute("UPDATE users SET whatsapp=? WHERE id=1", (local_number,))


def password_digest(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode(), salt, PASSWORD_ITERATIONS)


def normalize_whatsapp(value):
    if not isinstance(value, str):
        raise ValueError("Número de WhatsApp inválido")
    digits = re.sub(r"\D", "", value)
    if re.fullmatch(r"09\d{8}", digits):
        local_number = digits
        api_number = "593" + digits[1:]
    elif re.fullmatch(r"9\d{8}", digits):
        local_number = "0" + digits
        api_number = "593" + digits
    elif re.fullmatch(r"5939\d{8}", digits):
        local_number = "0" + digits[3:]
        api_number = digits
    else:
        raise ValueError("Usa el formato ecuatoriano 09XXXXXXXX")
    return local_number, api_number


def has_account():
    with closing(sqlite3.connect(DB)) as db:
        return db.execute("SELECT 1 FROM users LIMIT 1").fetchone() is not None


def deliver_email(subject, address, maps, recipient, details):
    host = os.getenv("SMTP_HOST")
    sender = os.getenv("SMTP_FROM") or os.getenv("SMTP_USER")
    if not host or not recipient or not sender:
        return "Correo: SMTP sin configurar"
    try:
        message = EmailMessage()
        message["From"] = sender
        message["To"] = recipient
        message["Subject"] = subject
        detail_text = f"\nDetalle detectado: {details}" if details else ""
        message.set_content(f"{subject}\nDirección: {address or 'No indicada'}\n"
                            f"{detail_text}\n"
                            f"Mapa: {maps or 'Ubicación no disponible'}")
        with smtplib.SMTP_SSL(host, int(os.getenv("SMTP_PORT", "465")), timeout=10) as smtp:
            if os.getenv("SMTP_USER"):
                smtp.login(os.environ["SMTP_USER"], os.environ["SMTP_PASSWORD"])
            smtp.send_message(message)
        return "Correo: aceptado por el servidor"
    except (OSError, smtplib.SMTPException, ValueError, KeyError):
        return "Correo: falló el envío"


def deliver_whatsapp(subject, address, maps, recipient, details):
    return "WhatsApp: pendiente de envío manual desde la página"


def whatsapp_recipients(primary_whatsapp):
    with closing(sqlite3.connect(DB)) as db:
        recipients = [("Mi cuenta", primary_whatsapp)]
        recipients.extend(
            (row[0], row[1])
            for row in db.execute("SELECT name,whatsapp FROM emergency_contacts ORDER BY name")
        )
    unique = []
    sent = set()
    for name, recipient in recipients:
        local_number, _ = normalize_whatsapp(recipient)
        if local_number not in sent:
            sent.add(local_number)
            unique.append((name, recipient))
    return unique


def deliver(kind, address, lat, lon, details, email, whatsapp):
    subject = {
        "amenaza": "Amenaza verbal detectada",
        "posible": "Posible agresión — revisar",
        "panico": "Alarma de pánico activada",
    }.get(kind, "Alerta detectada")
    maps = f"https://www.google.com/maps?q={lat},{lon}" if lat is not None else ""
    results = [
        deliver_email(subject, address, maps, email, details),
    ]
    for name, recipient in whatsapp_recipients(whatsapp):
        delivery = deliver_whatsapp(subject, address, maps, recipient, details)
        results.append(f"WhatsApp ({name}): {delivery.replace('WhatsApp: ', '', 1)}")
    return " · ".join(results)


def deliver_user_alert(alert_id, address, lat, lon, details, email, whatsapp):
    subject = "Alerta de pánico de usuario"
    maps = f"https://www.google.com/maps?q={lat},{lon}" if lat is not None else ""
    results = [
        deliver_email(
            subject, address, maps, email,
            f"{details}\nRevisa capturas en el panel de administración.",
        ),
        deliver_whatsapp(subject, address, maps, whatsapp, details),
    ]
    with closing(sqlite3.connect(DB)) as db, db:
        db.execute(
            "UPDATE alerts SET delivery=? WHERE id=?",
            (" · ".join(results), alert_id),
        )


def deliver_location(address, lat, lon, primary_whatsapp):
    maps = f"https://www.google.com/maps?q={lat},{lon}" if lat is not None else ""
    results = []
    for name, recipient in whatsapp_recipients(primary_whatsapp):
        delivery = deliver_whatsapp("Ubicación compartida", address, maps, recipient, "")
        results.append(f"WhatsApp ({name}): {delivery.replace('WhatsApp: ', '', 1)}")
    return " · ".join(results)


def reverse_geocode(lat, lon):
    query = urlencode({
        "format": "jsonv2",
        "lat": lat,
        "lon": lon,
        "zoom": 18,
        "addressdetails": 1,
    })
    request = Request(
        f"https://nominatim.openstreetmap.org/reverse?{query}",
        headers={
            "User-Agent": "AlertaIA/1.0 (location reverse geocoding)",
            "Accept-Language": "es",
        },
    )
    with urlopen(request, timeout=8) as response:
        result = json.load(response)
    address = result.get("display_name") if isinstance(result, dict) else None
    if not isinstance(address, str) or not address:
        raise ValueError("No se encontró una dirección para esas coordenadas")
    return address[:250]


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body, content_type="application/json", headers=None):
        if content_type == "application/json":
            body = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def read_payload(self, max_size=16_000):
        size = int(self.headers.get("Content-Length", "0"))
        if not 0 < size <= max_size or self.headers.get_content_type() != "application/json":
            raise ValueError()
        payload = json.loads(self.rfile.read(size))
        if not isinstance(payload, dict):
            raise ValueError()
        return payload

    def read_image_payload(self, max_size=1_000_000):
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError as error:
            raise ValueError("Tamaño de imagen no válido.") from error
        if (not 0 < size <= max_size
                or self.headers.get_content_type() != "image/jpeg"):
            raise ValueError("Se requiere una imagen JPEG de hasta 1 MB.")
        return self.rfile.read(size)

    def read_audio_payload(self, max_size=1_500_000):
        try:
            size = int(self.headers.get("Content-Length", "0"))
        except ValueError as error:
            raise ValueError("Tamaño de audio no válido.") from error
        if (not 0 < size <= max_size
                or self.headers.get_content_type() not in {"audio/webm", "audio/mp4", "audio/ogg"}):
            raise ValueError("Se requiere un audio WebM, MP4 u Ogg de hasta 1.5 MB.")
        payload = self.rfile.read(size)
        if len(payload) != size:
            raise ValueError("El clip de audio llegó incompleto.")
        return payload

    def session_token(self):
        cookie = SimpleCookie()
        cookie.load(self.headers.get("Cookie", ""))
        morsel = cookie.get(self.session_cookie_name())
        token = morsel.value if morsel else ""
        with SESSIONS_LOCK:
            expiry = SESSIONS.get(token)
            if expiry and expiry > time.time():
                return token
            SESSIONS.pop(token, None)
            SESSION_IDENTITIES.pop(token, None)
        return None

    def session_cookie_name(self):
        role = self.expected_role()
        return f"alarma_session_{role}" if role else "alarma_session"

    def session_identity(self):
        token = self.session_token()
        if not token:
            return None
        with SESSIONS_LOCK:
            identity = SESSION_IDENTITIES.get(token)
        expected_role = self.expected_role()
        if identity and expected_role and identity["role"] != expected_role:
            return None
        return identity

    def expected_role(self):
        if USER_PORT == ADMIN_PORT:
            return None
        server = getattr(self, "server", None)
        if server is None:
            return None
        port = server.server_address[1]
        if port == USER_PORT:
            return "user"
        if port == ADMIN_PORT:
            return "admin"
        return None

    def create_session(self, identity):
        token = secrets.token_urlsafe(32)
        with SESSIONS_LOCK:
            SESSIONS[token] = time.time() + SESSION_TTL
            SESSION_IDENTITIES[token] = identity
        allowed = urlsplit(ALLOWED_ORIGIN)
        secure = "; Secure" if ALLOWED_ORIGIN and (
            self.headers.get("Host") == allowed.netloc
            or self.headers.get("Origin") == ALLOWED_ORIGIN
        ) else ""
        return {
            "Set-Cookie": (
                f"{self.session_cookie_name()}={token}; HttpOnly; SameSite=Strict; "
                f"Path=/; Max-Age={SESSION_TTL}{secure}"
            )
        }

    def guard(self):
        host = self.headers.get("Host")
        origin = self.headers.get("Origin")
        server = getattr(self, "server", None)
        port = server.server_address[1] if server is not None else PORT
        local_hosts = {f"localhost:{port}", f"127.0.0.1:{port}"}
        if host in local_hosts:
            if origin in (None, "", f"http://{host}", ALLOWED_ORIGIN):
                return True
        if ALLOWED_ORIGIN:
            allowed = urlsplit(ALLOWED_ORIGIN)
            if (allowed.scheme == "https" and
                    (allowed.netloc == host or (host in local_hosts and origin == ALLOWED_ORIGIN))
                    and not allowed.path and not allowed.query and not allowed.fragment
                    and origin in (None, "", ALLOWED_ORIGIN)):
                return True
        self.reply(403, {"error": "Origen no permitido"})
        return False

    def do_GET(self):
        if not self.guard():
            return
        path = urlsplit(self.path).path
        assets = {
            "/": ("index.html", "text/html"),
            "/app.js": ("app.js", "text/javascript"),
            "/tracker.js": ("tracker.js", "text/javascript"),
            "/style.css": ("style.css", "text/css"),
        }
        if path in assets:
            name, mime = assets[path]
            self.reply(200, (ROOT / "static" / name).read_bytes(), mime + "; charset=utf-8")
            return
        if path == "/api/session":
            identity = self.session_identity()
            expected_role = self.expected_role()
            account_exists = has_account()
            authenticated = False
            account = None
            contacts = []
            if identity is not None:
                authenticated = True
                if identity["role"] == "admin":
                    with closing(sqlite3.connect(DB)) as db:
                        row = db.execute("SELECT email, whatsapp FROM users WHERE id=1").fetchone()
                        contacts = [
                            {"id": contact_id, "name": name, "whatsapp": whatsapp}
                            for contact_id, name, whatsapp in db.execute(
                                "SELECT id,name,whatsapp FROM emergency_contacts ORDER BY name"
                            )
                        ]
                    if row:
                        try:
                            local_number, _ = normalize_whatsapp(row[1])
                        except ValueError:
                            local_number = row[1]
                        account = {"email": row[0], "whatsapp": local_number}
                    else:
                        authenticated = False
                else:
                    with closing(sqlite3.connect(DB)) as db:
                        row = db.execute(
                            "SELECT name,email FROM app_users WHERE id=?",
                            (identity["id"],),
                        ).fetchone()
                    if row:
                        account = {"name": row[0], "email": row[1]}
                    else:
                        authenticated = False
            self.reply(200, {
                "authenticated": authenticated, 
                "setup_required": not account_exists and expected_role != "user",
                "setup_key_required": bool(ALLOWED_ORIGIN),
                "required_role": expected_role,
                "user_signup_available": expected_role == "user" and account_exists,
                "role": identity["role"] if identity is not None else None,
                "account": account,
                "contacts": contacts,
                "whatsapp_mode": "manual",
            })
            return
        if path == "/api/users":
            identity = self.session_identity()
            if identity is None or identity["role"] != "admin":
                self.reply(403, {"error": "Solo el administrador puede consultar usuarios"})
                return
            with closing(sqlite3.connect(DB)) as db:
                users = [
                    {"id": row[0], "name": row[1], "email": row[2], "created": row[3]}
                    for row in db.execute(
                        "SELECT id,name,email,created FROM app_users ORDER BY created DESC"
                    )
                ]
            self.reply(200, users)
            return
        if path == "/api/notifications":
            identity = self.session_identity()
            if identity is None or identity["role"] != "admin":
                self.reply(403, {"error": "Solo el administrador puede consultar notificaciones"})
                return
            with closing(sqlite3.connect(DB)) as db:
                db.row_factory = sqlite3.Row
                admin = db.execute("SELECT email FROM users WHERE id=1").fetchone()
                if not admin:
                    self.reply(401, {"error": "No hay una cuenta administradora"})
                    return
                alerts = [
                    dict(row) for row in db.execute("""
                        SELECT id,created,owner_email,details,address,lat,lon
                        FROM alerts WHERE kind='panico' AND owner_email<>?
                        ORDER BY created DESC LIMIT 20
                    """, (admin["email"],))
                ]
                messages = [
                    dict(row) for row in db.execute("""
                        SELECT id,thread_email,sender_email,body,created
                        FROM messages WHERE recipient_email=? AND is_read=0
                        ORDER BY created DESC LIMIT 20
                    """, (admin["email"],))
                ]
            self.reply(200, {"alerts": alerts, "messages": messages})
            return
        if path == "/api/chat/threads":
            identity = self.session_identity()
            if identity is None or identity["role"] != "admin":
                self.reply(403, {"error": "Solo el administrador puede consultar conversaciones"})
                return
            with closing(sqlite3.connect(DB)) as db:
                rows = db.execute("""
                    SELECT u.email,u.name,
                        (SELECT m.id FROM messages m WHERE m.thread_email=u.email
                         ORDER BY m.created DESC LIMIT 1) last_message_id,
                        (SELECT m.body FROM messages m WHERE m.thread_email=u.email
                         ORDER BY m.created DESC LIMIT 1) last_message,
                        (SELECT m.created FROM messages m WHERE m.thread_email=u.email
                         ORDER BY m.created DESC LIMIT 1) updated,
                        (SELECT COUNT(*) FROM messages m WHERE m.thread_email=u.email
                         AND m.recipient_email=? AND m.is_read=0) unread_count
                    FROM app_users u
                    ORDER BY COALESCE(
                        (SELECT m.created FROM messages m WHERE m.thread_email=u.email
                         ORDER BY m.created DESC LIMIT 1), u.created
                    ) DESC
                """, (identity["email"],)).fetchall()
            self.reply(200, [
                {"email": row[0], "name": row[1], "last_message_id": row[2],
                 "last_message": row[3], "updated": row[4], "unread_count": row[5]}
                for row in rows
            ])
            return
        if path == "/api/chat/messages":
            identity = self.session_identity()
            if identity is None:
                self.reply(401, {"error": "Inicia sesión para consultar mensajes"})
                return
            requested_user = parse_qs(urlsplit(self.path).query).get("user", [""])[0].strip().lower()
            if identity["role"] == "admin":
                thread_email = requested_user
                if not thread_email:
                    self.reply(400, {"error": "Selecciona una cuenta de usuario"})
                    return
                with closing(sqlite3.connect(DB)) as db:
                    exists = db.execute(
                        "SELECT 1 FROM app_users WHERE email=?", (thread_email,)
                    ).fetchone()
            else:
                thread_email = identity["email"]
                exists = True
            if not exists:
                self.reply(404, {"error": "Conversación no encontrada"})
                return
            with closing(sqlite3.connect(DB)) as db, db:
                db.execute(
                    "UPDATE messages SET is_read=1 WHERE thread_email=? AND recipient_email=? AND is_read=0",
                    (thread_email, identity["email"]),
                )
                rows = db.execute("""
                    SELECT id,sender_email,body,created FROM (
                        SELECT id,sender_email,body,created FROM messages
                        WHERE thread_email=? ORDER BY created DESC LIMIT 200
                    ) ORDER BY created ASC
                """, (thread_email,)).fetchall()
            self.reply(200, [
                {"id": row[0], "sender_email": row[1], "body": row[2], "created": row[3]}
                for row in rows
            ])
            return
        if path == "/api/live-feed":
            identity = self.session_identity()
            if identity is None or identity["role"] != "admin":
                self.reply(403, {"error": "Solo el administrador puede ver transmisiones activas"})
                return
            now = time.time()
            with LIVE_SHARES_LOCK:
                for email, share in list(LIVE_SHARES.items()):
                    if now - share["updated"] > 12:
                        LIVE_SHARES.pop(email, None)
                shares = [
                    {"alert_id": share.get("alert_id"), "mode": share.get("mode", "sos"),
                     "email": email,
                     "updated": share["updated"], "jpeg": base64.b64encode(share["jpeg"]).decode("ascii")
                     if share.get("jpeg") else None}
                    for email, share in LIVE_SHARES.items()
                ]
            if shares:
                with closing(sqlite3.connect(DB)) as db:
                    users = {
                        row[0]: row[1] for row in db.execute(
                            "SELECT email,name FROM app_users"
                        )
                    }
                for share in shares:
                    share["name"] = users.get(share["email"], share["email"])
            self.reply(200, shares)
            return
        if path.startswith("/api/alert-audio/"):
            identity = self.session_identity()
            if identity is None:
                self.reply(401, {"error": "Inicia sesión para escuchar evidencias"})
                return
            match = re.fullmatch(r"/api/alert-audio/([0-9a-f-]{36})", path)
            if not match:
                self.reply(404, {"error": "Audio no encontrado"})
                return
            query = """
                SELECT alert_audio.audio, alert_audio.mime_type
                FROM alert_audio JOIN alerts ON alerts.id=alert_audio.alert_id
                WHERE alert_audio.alert_id=?
            """
            params = (match.group(1),)
            if identity["role"] != "admin":
                query += " AND alerts.owner_email=?"
                params += (identity["email"],)
            with closing(sqlite3.connect(DB)) as db:
                row = db.execute(query, params).fetchone()
            if row:
                self.reply(200, row[0], row[1])
                return
            self.reply(404, {"error": "Audio no encontrado"})
            return
        if path != "/api/alertas" and not path.startswith("/api/foto/"):
            self.reply(404, {"error": "Recurso no encontrado"})
            return
        identity = self.session_identity()
        if identity is None:
            self.reply(401, {"error": "Inicia sesión para continuar"})
            return
        with closing(sqlite3.connect(DB)) as db:
            db.row_factory = sqlite3.Row
            if path == "/api/alertas":
                query = """
                    SELECT alerts.*,
                        (SELECT COUNT(*) FROM photos WHERE alert_id = alerts.id) count,
                        EXISTS(SELECT 1 FROM alert_audio WHERE alert_id = alerts.id) has_audio
                    FROM alerts WHERE kind IN ('posible','amenaza','panico')
                """
                params = ()
                if identity["role"] != "admin":
                    query += " AND owner_email=?"
                    params = (identity["email"],)
                query += " ORDER BY created DESC LIMIT 100"
                rows = [dict(row) for row in db.execute("""
                    """ + query, params)]
                self.reply(200, rows)
                return
            parts = path.split("/")
            if len(parts) == 5 and parts[1:3] == ["api", "foto"] and parts[4] in {"0", "1", "2"}:
                photo_query = """
                    SELECT photos.jpeg FROM photos JOIN alerts ON alerts.id=photos.alert_id
                    WHERE photos.alert_id=? AND photos.position=?
                """
                params = (parts[3], parts[4])
                if identity["role"] != "admin":
                    photo_query += " AND alerts.owner_email=?"
                    params += (identity["email"],)
                row = db.execute(photo_query, params).fetchone()
                if row:
                    self.reply(200, row["jpeg"], "image/jpeg")
                    return
        self.reply(404, {"error": "Recurso no encontrado"})

    def do_POST(self):
        if not self.guard():
            return
        path = urlsplit(self.path).path
        identity = self.session_identity()
        if path == "/api/alert-audio":
            if identity is None or identity["role"] != "user":
                self.reply(403, {"error": "Solo la cuenta de usuario puede enviar audio"})
                return
            alert_id = parse_qs(urlsplit(self.path).query).get("alert_id", [""])[0]
            if (len(alert_id) != 36
                    or any(char not in "0123456789abcdef-" for char in alert_id)):
                self.reply(400, {"error": "Alerta de audio no válida"})
                return
            try:
                audio = self.read_audio_payload()
            except ValueError as error:
                self.reply(400, {"error": str(error)})
                return
            created = datetime.now(timezone.utc).isoformat()
            with closing(sqlite3.connect(DB)) as db:
                owned = db.execute(
                    "SELECT 1 FROM alerts WHERE id=? AND owner_email=?",
                    (alert_id, identity["email"]),
                ).fetchone()
                if not owned:
                    self.reply(404, {"error": "Alerta no encontrada"})
                    return
                with db:
                    db.execute("""
                        INSERT OR REPLACE INTO alert_audio
                        (alert_id,mime_type,audio,created) VALUES (?,?,?,?)
                    """, (alert_id, self.headers.get_content_type(), audio, created))
            self.reply(201, {"stored": True})
            return
        if path == "/api/chat/messages":
            if identity is None:
                self.reply(401, {"error": "Inicia sesión para enviar mensajes"})
                return
            if identity["role"] != "admin":
                self.reply(403, {
                    "error": "Las alertas se envían automáticamente; este chat es para respuestas del administrador"
                })
                return
            try:
                payload = self.read_payload()
                body = payload["body"].strip()
                if not isinstance(body, str) or not body or len(body) > 2000:
                    raise ValueError()
                thread_email = payload["user"].strip().lower()
                with closing(sqlite3.connect(DB)) as db:
                    recipient = db.execute(
                        "SELECT email FROM app_users WHERE email=?", (thread_email,)
                    ).fetchone()
                if not recipient:
                    self.reply(404, {"error": "Cuenta de usuario no encontrada"})
                    return
                recipient_email = recipient[0]
            except (ValueError, TypeError, AttributeError, KeyError, json.JSONDecodeError):
                self.reply(400, {"error": "Mensaje inválido; usa hasta 2000 caracteres"})
                return
            created = datetime.now(timezone.utc).isoformat()
            minute_ago = datetime.fromtimestamp(
                time.time() - 60, timezone.utc
            ).isoformat()
            with closing(sqlite3.connect(DB)) as db, db:
                sent_recently = db.execute(
                    "SELECT COUNT(*) FROM messages WHERE sender_email=? AND created>=?",
                    (identity["email"], minute_ago),
                ).fetchone()[0]
                if sent_recently >= 30:
                    self.reply(429, {"error": "Límite de mensajes alcanzado; espera un minuto"})
                    return
                message_id = secrets.token_hex(16)
                db.execute("""
                    INSERT INTO messages
                    (id,thread_email,sender_email,recipient_email,body,created,is_read)
                    VALUES (?,?,?,?,?,?,0)
                """, (message_id, thread_email, identity["email"], recipient_email, body, created))
            self.reply(201, {
                "id": message_id, "sender_email": identity["email"],
                "body": body, "created": created,
            })
            return
        if path == "/api/live-share":
            if identity is None or identity["role"] != "user":
                self.reply(403, {"error": "Solo una cuenta de usuario puede compartir la cámara"})
                return
            try:
                payload = self.read_payload()
                mode = payload.get("mode", "sos")
                if mode == "continuous":
                    with LIVE_SHARES_LOCK:
                        LIVE_SHARES[identity["email"]] = {
                            "alert_id": None, "mode": "continuous",
                            "updated": time.time(), "jpeg": None,
                        }
                    self.reply(201, {"active": True, "mode": "continuous"})
                    return
                if mode != "sos":
                    raise ValueError()
                alert_id = payload["alert_id"]
                if (not isinstance(alert_id, str) or len(alert_id) != 36
                        or any(char not in "0123456789abcdef-" for char in alert_id)):
                    raise ValueError()
            except (ValueError, TypeError, AttributeError, KeyError, json.JSONDecodeError):
                self.reply(400, {"error": "Alerta de ayuda inválida"})
                return
            alert_cutoff = (datetime.now(timezone.utc) - timedelta(minutes=15)).isoformat()
            with closing(sqlite3.connect(DB)) as db:
                owns_alert = db.execute("""
                    SELECT 1 FROM alerts
                    WHERE id=? AND owner_email=? AND kind='panico' AND created>=?
                """, (alert_id, identity["email"], alert_cutoff)).fetchone()
            if not owns_alert:
                self.reply(403, {"error": "La cámara solo se comparte durante una alerta propia de ayuda"})
                return
            with LIVE_SHARES_LOCK:
                LIVE_SHARES[identity["email"]] = {
                    "alert_id": alert_id, "mode": "sos",
                    "updated": time.time(), "jpeg": None,
                }
            self.reply(201, {"active": True})
            return
        if path == "/api/live-frame":
            if identity is None or identity["role"] != "user":
                self.reply(403, {"error": "Solo una cuenta de usuario puede enviar cuadros"})
                return
            requested_alert_id = parse_qs(urlsplit(self.path).query).get("alert_id", [""])[0]
            if requested_alert_id and (len(requested_alert_id) != 36
                    or any(char not in "0123456789abcdef-" for char in requested_alert_id)):
                self.reply(400, {"error": "Alerta de ayuda inválida"})
                return
            try:
                jpeg = self.read_image_payload(500_000)
                if not jpeg.startswith(b"\xff\xd8\xff") or not jpeg.endswith(b"\xff\xd9"):
                    raise ValueError("La imagen JPEG está incompleta.")
            except ValueError as error:
                self.reply(400, {"error": str(error)})
                return
            with LIVE_SHARES_LOCK:
                share = LIVE_SHARES.get(identity["email"])
                if share and time.time() - share["updated"] > 12:
                    LIVE_SHARES.pop(identity["email"], None)
                    share = None
                mode = share.get("mode", "sos") if share else None
                alert_id = share.get("alert_id") if share else None
            if not share:
                self.reply(409, {"error": "La transmisión ya no está activa"})
                return
            if mode == "sos":
                if (not alert_id or requested_alert_id != alert_id):
                    self.reply(409, {"error": "La transmisión de ayuda ya no está activa"})
                    return
                with closing(sqlite3.connect(DB)) as db:
                    active_alert = db.execute("""
                        SELECT 1 FROM alerts
                        WHERE id=? AND owner_email=? AND kind='panico'
                    """, (alert_id, identity["email"])).fetchone()
                if not active_alert:
                    with LIVE_SHARES_LOCK:
                        if LIVE_SHARES.get(identity["email"]) is share:
                            LIVE_SHARES.pop(identity["email"], None)
                    self.reply(409, {"error": "La alerta de ayuda ya no está disponible"})
                    return
            elif mode != "continuous" or requested_alert_id:
                self.reply(409, {"error": "La transmisión ya no está activa"})
                return
            with LIVE_SHARES_LOCK:
                current_share = LIVE_SHARES.get(identity["email"])
                active = current_share is not None and current_share is share
                too_fast = False
                if current_share is not None and current_share is share:
                    too_fast = bool(current_share.get("jpeg")
                                    and time.time() - current_share["updated"] < 0.2)
                    if not too_fast:
                        current_share["jpeg"] = jpeg
                        current_share["updated"] = time.time()
            if not active:
                self.reply(409, {"error": "La transmisión ya no está activa"})
                return
            if too_fast:
                self.reply(429, {"error": "La transmisión está limitada a cinco cuadros por segundo"})
                return
            self.reply(200, {"received": True})
            return
        if path == "/api/detect-objects":
            if identity is None:
                self.reply(401, {"error": "Inicia sesión para usar la detección de objetos"})
                return
            try:
                image = self.read_image_payload()
            except ValueError as error:
                self.reply(400, {"error": str(error)})
                return
            try:
                detections = detect_weapon_objects(image)
            except WeaponDetectorUnavailable as error:
                self.reply(503, {"error": str(error)})
                return
            except ImportError as error:
                self.log_error("Falta una dependencia para la inferencia de OWLv2: %s", error)
                self.reply(
                    503,
                    {"error": "Falta una dependencia binaria para OWLv2. Inicia la app con Python 3.13 e instala requirements.txt."},
                )
                return
            except (OSError, RuntimeError, ValueError) as error:
                self.log_error("Falló la inferencia de OWLv2: %s", error)
                self.reply(500, {"error": f"Falló la inferencia de OWLv2: {error}"})
                return
            self.reply(200, {"detections": detections})
            return
        if path == "/api/register-user":
            if self.expected_role() != "user":
                self.reply(403, {"error": "El registro de usuarios solo está disponible en su acceso"})
                return
            if not has_account():
                self.reply(503, {"error": "El administrador aún no ha configurado la aplicación"})
                return
            try:
                payload = self.read_payload()
                name = payload["name"].strip()
                email = payload["email"].strip().lower()
                password = payload["password"]
                if (not name or len(name) > 80
                        or len(email) > 254
                        or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email)
                        or not isinstance(password, str) or not 8 <= len(password) <= 128):
                    raise ValueError()
            except (ValueError, TypeError, AttributeError, KeyError, json.JSONDecodeError):
                self.reply(400, {
                    "error": "Revisa nombre, correo y contraseña (8 caracteres mínimo)"
                })
                return
            salt = secrets.token_bytes(16)
            user_id = secrets.token_hex(16)
            try:
                with closing(sqlite3.connect(DB)) as db, db:
                    db.execute(
                        "INSERT INTO app_users (id,name,email,password_salt,password_hash,created) "
                        "VALUES (?,?,?,?,?,?)",
                        (user_id, name, email, salt.hex(),
                         password_digest(password, salt).hex(),
                         datetime.now(timezone.utc).isoformat()),
                    )
            except sqlite3.IntegrityError:
                self.reply(409, {"error": "Ya existe una cuenta con ese correo"})
                return
            self.reply(201, {
                "authenticated": True, "name": name, "email": email,
            }, headers=self.create_session({
                "role": "user", "id": user_id, "email": email,
            }))
            return
        if path == "/api/users":
            if identity is None or identity["role"] != "admin":
                self.reply(403, {"error": "Solo el administrador puede gestionar usuarios"})
                return
            try:
                payload = self.read_payload()
                name = payload["name"].strip()
                email = payload["email"].strip().lower()
                password = payload["password"]
                if (not name or len(name) > 80
                        or len(email) > 254
                        or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email)
                        or not isinstance(password, str) or not 8 <= len(password) <= 128):
                    raise ValueError()
            except (ValueError, TypeError, AttributeError, KeyError, json.JSONDecodeError):
                self.reply(400, {"error": "Revisa nombre, correo y contraseña (8 caracteres mínimo)"})
                return
            salt = secrets.token_bytes(16)
            user_id = secrets.token_hex(16)
            try:
                with closing(sqlite3.connect(DB)) as db, db:
                    db.execute(
                        "INSERT INTO app_users (id,name,email,password_salt,password_hash,created) "
                        "VALUES (?,?,?,?,?,?)",
                        (user_id, name, email, salt.hex(),
                         password_digest(password, salt).hex(),
                         datetime.now(timezone.utc).isoformat()),
                    )
            except sqlite3.IntegrityError:
                self.reply(409, {"error": "Ya existe una cuenta con ese correo"})
                return
            self.reply(201, {"id": user_id, "name": name, "email": email})
            return
        if path == "/api/geocode":
            if identity is None:
                self.reply(401, {"error": "Inicia sesión para consultar la dirección"})
                return
            try:
                payload = self.read_payload(max_size=1024)
                lat, lon = payload["lat"], payload["lon"]
                if (isinstance(lat, bool) or isinstance(lon, bool)
                        or not isinstance(lat, (int, float))
                        or not isinstance(lon, (int, float))
                        or not math.isfinite(lat) or not math.isfinite(lon)
                        or abs(lat) > 90 or abs(lon) > 180):
                    raise ValueError()
            except (ValueError, TypeError, KeyError, json.JSONDecodeError):
                self.reply(400, {"error": "Coordenadas inválidas"})
                return
            global LAST_GEOCODE_REQUEST
            with GEOCODE_LOCK:
                now = time.monotonic()
                if now - LAST_GEOCODE_REQUEST < 1:
                    self.reply(429, {"error": "Espera antes de volver a consultar la dirección"})
                    return
                LAST_GEOCODE_REQUEST = now
            try:
                address = reverse_geocode(lat, lon)
            except (HTTPError, URLError, TimeoutError, ValueError, json.JSONDecodeError):
                self.reply(502, {"error": "No se pudo obtener la dirección desde OpenStreetMap"})
                return
            self.reply(200, {"address": address})
            return
        if path == "/api/emergency-contacts":
            if identity is None or identity["role"] != "admin":
                self.reply(401, {"error": "Inicia sesión para administrar contactos"})
                return
            try:
                payload = self.read_payload()
                name = payload["name"].strip()
                whatsapp, _ = normalize_whatsapp(payload["whatsapp"])
                if not name or len(name) > 80:
                    raise ValueError()
                contact_id = secrets.token_hex(16)
                with closing(sqlite3.connect(DB)) as db, db:
                    db.execute(
                        "INSERT INTO emergency_contacts (id,name,whatsapp) VALUES (?,?,?)",
                        (contact_id, name, whatsapp),
                    )
                self.reply(201, {"id": contact_id, "name": name, "whatsapp": whatsapp})
            except (ValueError, TypeError, AttributeError, KeyError, json.JSONDecodeError):
                self.reply(400, {"error": "Nombre o número de WhatsApp inválido"})
            return
        if path == "/api/whatsapp/location":
            if identity is None or identity["role"] != "admin":
                self.reply(401, {"error": "Inicia sesión para compartir ubicación"})
                return
            try:
                payload = self.read_payload()
                address = payload["address"].strip()
                lat, lon = payload.get("lat"), payload.get("lon")
                if not address or len(address) > 250:
                    raise ValueError()
                if lat is not None or lon is not None:
                    if not all(isinstance(value, (float, int)) and math.isfinite(value)
                               and abs(value) <= bound
                               for value, bound in [(lat, 90), (lon, 180)]):
                        raise ValueError()
                with closing(sqlite3.connect(DB)) as db:
                    account = db.execute("SELECT whatsapp FROM users WHERE id=1").fetchone()
                if not account:
                    self.reply(401, {"error": "No hay una cuenta configurada"})
                    return
            except (ValueError, TypeError, AttributeError, KeyError, json.JSONDecodeError):
                self.reply(400, {"error": "Dirección o coordenadas inválidas"})
                return
            self.reply(200, {
                "delivery": deliver_location(address, lat, lon, account[0]),
            })
            return
        if path == "/api/whatsapp/contact":
            if identity is None or identity["role"] != "admin":
                self.reply(401, {"error": "Inicia sesión para enviar una alerta"})
                return
            try:
                payload = self.read_payload()
                contact_id = payload["contact_id"]
                address = payload["address"].strip()
                lat, lon = payload.get("lat"), payload.get("lon")
                if (not re.fullmatch(r"[0-9a-f]{32}", contact_id)
                        or not address or len(address) > 250):
                    raise ValueError()
                if lat is not None or lon is not None:
                    if not all(isinstance(value, (float, int)) and math.isfinite(value)
                               and abs(value) <= bound
                               for value, bound in [(lat, 90), (lon, 180)]):
                        raise ValueError()
                with closing(sqlite3.connect(DB)) as db:
                    contact = db.execute(
                        "SELECT whatsapp FROM emergency_contacts WHERE id=?",
                        (contact_id,),
                    ).fetchone()
                if not contact:
                    self.reply(404, {"error": "Contacto de emergencia no encontrado"})
                    return
            except (ValueError, TypeError, AttributeError, KeyError, json.JSONDecodeError):
                self.reply(400, {"error": "Dirección, contacto o coordenadas inválidas"})
                return
            maps = f"https://www.google.com/maps?q={lat},{lon}" if lat is not None else ""
            self.reply(200, {
                "delivery": deliver_whatsapp(
                    "Alarma de pánico activada",
                    address,
                    maps,
                    contact[0],
                    "",
                ),
            })
            return
        if path == "/api/register":
            if self.expected_role() == "user":
                self.reply(403, {"error": "La cuenta administradora solo se configura en su puerto local"})
                return
            if has_account():
                self.reply(409, {"error": "La cuenta ya está creada; inicia sesión"})
                return
            if ALLOWED_ORIGIN and not REGISTRATION_KEY:
                self.reply(503, {
                    "error": "El registro público no está configurado. Contacta al administrador."
                })
                return
            try:
                payload = self.read_payload()
                if ALLOWED_ORIGIN:
                    registration_key = payload.get("registration_key")
                    if (not isinstance(registration_key, str)
                            or not hmac.compare_digest(registration_key, REGISTRATION_KEY)):
                        self.reply(403, {"error": "Código de configuración inicial incorrecto"})
                        return
                email = payload["email"].strip().lower()
                password = payload["password"]
                whatsapp, _ = normalize_whatsapp(payload["whatsapp"])
                if (len(email) > 254 or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email)
                        or not isinstance(password, str) or not 8 <= len(password) <= 128):
                    raise ValueError()
                salt = secrets.token_bytes(16)
                digest = password_digest(password, salt)
                with closing(sqlite3.connect(DB)) as db, db:
                    db.execute(
                        "INSERT INTO users (id,email,password_salt,password_hash,whatsapp) "
                        "VALUES (1,?,?,?,?)",
                        (email, salt.hex(), digest.hex(), whatsapp),
                    )
            except sqlite3.IntegrityError:
                self.reply(409, {"error": "La cuenta ya está creada; inicia sesión"})
                return
            except (ValueError, TypeError, AttributeError, KeyError, json.JSONDecodeError):
                self.reply(400, {
                    "error": "Revisa el correo, la contraseña (8 caracteres mínimo) y el número internacional de WhatsApp"
                })
                return
            self.reply(201, {"authenticated": True}, headers=self.create_session({
                "role": "admin", "id": "1", "email": email,
            }))
            return
        if path == "/api/login":
            try:
                payload = self.read_payload()
                email = payload["email"].strip().lower()
                password = payload["password"]
                if not isinstance(password, str) or len(password) > 128:
                    raise ValueError()
                with closing(sqlite3.connect(DB)) as db:
                    row = db.execute(
                        "SELECT password_salt,password_hash FROM users WHERE id=1 AND email=?",
                        (email,),
                    ).fetchone()
                    identity = {"role": "admin", "id": "1", "email": email}
                    if row is None:
                        row = db.execute(
                            "SELECT id,password_salt,password_hash FROM app_users WHERE email=?",
                            (email,),
                        ).fetchone()
                        if row:
                            identity = {"role": "user", "id": row[0], "email": email}
                            row = (row[1], row[2])
                if not row or not hmac.compare_digest(
                    password_digest(password, bytes.fromhex(row[0])).hex(), row[1]
                ):
                    self.reply(401, {"error": "Correo o contraseña incorrectos"})
                    return
                expected_role = self.expected_role()
                if expected_role and identity["role"] != expected_role:
                    role_name = "usuario" if expected_role == "user" else "administrador"
                    self.reply(403, {"error": f"Este acceso es exclusivo para cuentas de {role_name}"})
                    return
            except (ValueError, TypeError, AttributeError, KeyError, json.JSONDecodeError):
                self.reply(400, {"error": "Datos de inicio de sesión inválidos"})
                return
            self.reply(200, {"authenticated": True}, headers=self.create_session(identity))
            return
        if path == "/api/logout":
            identity = self.session_identity()
            if identity and identity["role"] == "user":
                with LIVE_SHARES_LOCK:
                    LIVE_SHARES.pop(identity["email"], None)
            token = self.session_token()
            if token:
                with SESSIONS_LOCK:
                    SESSIONS.pop(token, None)
                    SESSION_IDENTITIES.pop(token, None)
            self.reply(200, {"authenticated": False}, headers={
                "Set-Cookie": (
                    f"{self.session_cookie_name()}=; HttpOnly; SameSite=Strict; "
                    "Path=/; Max-Age=0"
                )
            })
            return
        if path != "/api/alertas":
            self.reply(404, {"error": "Recurso no encontrado"})
            return
        identity = self.session_identity()
        if identity is None:
            self.reply(401, {"error": "Inicia sesión para enviar alertas"})
            return
        try:
            payload = self.read_payload(LIMIT)
            alert_id, kind = payload["id"], payload["kind"]
            if (len(alert_id) != 36 or any(c not in "0123456789abcdef-" for c in alert_id)
                    or kind not in {"posible", "amenaza", "panico"}):
                raise ValueError()
            if identity["role"] != "admin" and kind != "panico":
                self.reply(403, {"error": "Las cuentas de usuario solo pueden enviar pánico manual"})
                return
            address = payload["address"].strip()
            if len(address) > 250:
                raise ValueError()
            details = payload.get("details", "").strip()
            if len(details) > 250 or (kind == "amenaza" and not details):
                raise ValueError()
            lat, lon = payload.get("lat"), payload.get("lon")
            if lat is not None or lon is not None:
                if not all(isinstance(v, (float, int)) and math.isfinite(v)
                           and abs(v) <= bound for v, bound in [(lat, 90), (lon, 180)]):
                    raise ValueError()
            photos = payload["photos"]
            if not isinstance(photos, list) or len(photos) > 3:
                raise ValueError()
            photos = [base64.b64decode(photo, validate=True) for photo in photos]
            if any(not photo.startswith(b"\xff\xd8\xff") or not photo.endswith(b"\xff\xd9")
                   or len(photo) > 1_500_000 for photo in photos):
                raise ValueError()
        except (ValueError, TypeError, AttributeError, KeyError, binascii.Error, json.JSONDecodeError):
            self.reply(400, {"error": "Datos de alerta inválidos"})
            return
        with closing(sqlite3.connect(DB)) as db:
            account = db.execute("SELECT email, whatsapp FROM users WHERE id=1").fetchone()
            if not account:
                self.reply(401, {"error": "No hay una cuenta configurada"})
                return
            with db:
                insert = db.execute("""
                    INSERT OR IGNORE INTO alerts
                    (id,created,kind,address,lat,lon,delivery,details,owner_email)
                    VALUES (?,?,?,?,?,?,?,?,?)
                """, (alert_id, datetime.now(timezone.utc).isoformat(),
                      kind, address, lat, lon, "Procesando avisos", details,
                      identity["email"]))
                created = insert.rowcount == 1
                if created:
                    db.executemany("INSERT INTO photos VALUES (?,?,?)",
                                   [(alert_id, index, photo) for index, photo in enumerate(photos)])
            if created:
                notification_args = None
                if identity["role"] == "admin":
                    status = deliver(kind, address, lat, lon, details, account[0], account[1])
                else:
                    dashboard = ALLOWED_ORIGIN or os.environ.get("RENDER_EXTERNAL_URL", "")
                    alert_details = (
                        f"{identity['email']}: {details or 'pánico activado'}. "
                        f"Revisa capturas y cámara en vivo en "
                        f"{dashboard or 'el panel de administración'}."
                    )
                    notification_args = (
                        alert_id, address, lat, lon, alert_details, account[0], account[1]
                    )
                    status = "Correo: envío en proceso · WhatsApp: pendiente de envío manual"
                with db:
                    db.execute("UPDATE alerts SET delivery=? WHERE id=?", (status, alert_id))
                if notification_args:
                    threading.Thread(
                        target=deliver_user_alert,
                        args=notification_args,
                        daemon=True,
                    ).start()
            else:
                status = db.execute("SELECT delivery FROM alerts WHERE id=?", (alert_id,)).fetchone()[0]
        self.reply(201 if created else 200, {"delivery": status})

    def do_PUT(self):
        if not self.guard():
            return
        identity = self.session_identity()
        if identity is None or identity["role"] != "admin":
            self.reply(401, {"error": "Inicia sesión para administrar contactos"})
            return
        match = re.fullmatch(r"/api/emergency-contacts/([0-9a-f]{32})", urlsplit(self.path).path)
        if not match:
            self.reply(404, {"error": "Recurso no encontrado"})
            return
        try:
            payload = self.read_payload()
            name = payload["name"].strip()
            whatsapp, _ = normalize_whatsapp(payload["whatsapp"])
            if not name or len(name) > 80:
                raise ValueError()
        except (ValueError, TypeError, AttributeError, KeyError, json.JSONDecodeError):
            self.reply(400, {"error": "Nombre o número de WhatsApp inválido"})
            return
        contact_id = match.group(1)
        with closing(sqlite3.connect(DB)) as db, db:
            updated = db.execute(
                "UPDATE emergency_contacts SET name=?,whatsapp=? WHERE id=?",
                (name, whatsapp, contact_id),
            ).rowcount
        if not updated:
            self.reply(404, {"error": "Contacto de emergencia no encontrado"})
            return
        self.reply(200, {"id": contact_id, "name": name, "whatsapp": whatsapp})

    def do_DELETE(self):
        if not self.guard():
            return
        identity = self.session_identity()
        if identity is None:
            self.reply(401, {"error": "Inicia sesión para eliminar evidencias"})
            return
        path = urlsplit(self.path).path
        if path == "/api/live-share":
            if identity["role"] != "user":
                self.reply(403, {"error": "Solo la cuenta que comparte puede detener la cámara"})
                return
            with LIVE_SHARES_LOCK:
                LIVE_SHARES.pop(identity["email"], None)
            self.reply(200, {"active": False})
            return
        if path == "/api/alert-audio":
            if identity["role"] != "user":
                self.reply(403, {"error": "Solo la cuenta de usuario puede borrar sus audios"})
                return
            with closing(sqlite3.connect(DB)) as db, db:
                deleted = db.execute("""
                    DELETE FROM alert_audio
                    WHERE alert_id IN (
                        SELECT id FROM alerts WHERE owner_email=?
                    )
                """, (identity["email"],)).rowcount
            self.reply(200, {"deleted": deleted})
            return
        audio_match = re.fullmatch(r"/api/alert-audio/([0-9a-f-]{36})", path)
        if audio_match:
            alert_id = audio_match.group(1)
            with closing(sqlite3.connect(DB)) as db:
                if identity["role"] != "admin":
                    owned = db.execute(
                        "SELECT 1 FROM alerts WHERE id=? AND owner_email=?",
                        (alert_id, identity["email"]),
                    ).fetchone()
                    if not owned:
                        self.reply(404, {"error": "Audio no encontrado"})
                        return
                with db:
                    deleted = db.execute(
                        "DELETE FROM alert_audio WHERE alert_id=?", (alert_id,)
                    ).rowcount
            self.reply(200, {"deleted": deleted > 0})
            return
        contact_match = re.fullmatch(r"/api/emergency-contacts/([0-9a-f]{32})", path)
        if contact_match:
            if identity["role"] != "admin":
                self.reply(403, {"error": "Solo el administrador puede eliminar contactos"})
                return
            with closing(sqlite3.connect(DB)) as db, db:
                deleted = db.execute(
                    "DELETE FROM emergency_contacts WHERE id=?",
                    (contact_match.group(1),),
                ).rowcount
            if not deleted:
                self.reply(404, {"error": "Contacto de emergencia no encontrado"})
                return
            self.reply(200, {"deleted": True})
            return
        if path == "/api/fotos":
            if identity["role"] != "admin":
                self.reply(403, {"error": "Solo el administrador puede eliminar todo el historial"})
                return
            with closing(sqlite3.connect(DB)) as db, db:
                deleted_photos = db.execute("DELETE FROM photos").rowcount
                deleted_audio = db.execute("DELETE FROM alert_audio").rowcount
                deleted_alerts = db.execute("DELETE FROM alerts").rowcount
            self.reply(200, {
                "deleted_alerts": deleted_alerts,
                "deleted_photos": deleted_photos,
                "deleted_audio": deleted_audio,
            })
            return
        match = re.fullmatch(r"/api/alertas/([0-9a-f-]{36})", path)
        if match:
            alert_id = match.group(1)
            with closing(sqlite3.connect(DB)) as db:
                if identity["role"] != "admin":
                    owned = db.execute(
                        "SELECT 1 FROM alerts WHERE id=? AND owner_email=?",
                        (alert_id, identity["email"]),
                    ).fetchone()
                    if not owned:
                        self.reply(404, {"error": "Alerta no encontrada"})
                        return
            with closing(sqlite3.connect(DB)) as db, db:
                deleted_photos = db.execute(
                    "DELETE FROM photos WHERE alert_id=?", (alert_id,)
                ).rowcount
                deleted_audio = db.execute(
                    "DELETE FROM alert_audio WHERE alert_id=?", (alert_id,)
                ).rowcount
                deleted_alerts = db.execute(
                    "DELETE FROM alerts WHERE id=?", (alert_id,)
                ).rowcount
            self.reply(200, {
                "deleted_alerts": deleted_alerts,
                "deleted_photos": deleted_photos,
                "deleted_audio": deleted_audio,
            })
            return
        self.reply(404, {"error": "Recurso no encontrado"})


def cleanup_inactive_live_shares():
    while True:
        time.sleep(1)
        now = time.time()
        with LIVE_SHARES_LOCK:
            for email, share in list(LIVE_SHARES.items()):
                if now - share["updated"] > 12:
                    LIVE_SHARES.pop(email, None)


if __name__ == "__main__":
    initialize()
    threading.Thread(target=cleanup_inactive_live_shares, daemon=True).start()
    servers = []
    try:
        for port in dict.fromkeys((USER_PORT, ADMIN_PORT)):
            servers.append(ThreadingHTTPServer((HOST, port), Handler))
    except OSError:
        for server in servers:
            server.server_close()
        raise
    user_server = servers[0]
    admin_server = servers[1] if len(servers) > 1 else None
    print(f"Acceso de usuario en http://{HOST}:{USER_PORT}")
    if admin_server:
        print(f"Acceso de administrador en http://{HOST}:{ADMIN_PORT}")
    try:
        if admin_server:
            threading.Thread(target=admin_server.serve_forever, daemon=True).start()
        user_server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if admin_server:
            admin_server.shutdown()
            admin_server.server_close()
        user_server.server_close()
