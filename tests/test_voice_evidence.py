from io import BytesIO
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timezone
from email.message import Message
from pathlib import Path
from unittest.mock import patch

import app


ADMIN = {"role": "admin", "id": "admin", "email": "admin@example.com"}
USER = {"role": "user", "id": "user-1", "email": "user@example.com"}
OTHER = {"role": "user", "id": "user-2", "email": "other@example.com"}
ALERT_ID = "12345678-1234-1234-1234-123456789abc"
OTHER_ALERT_ID = "87654321-4321-4321-4321-cba987654321"


class VoiceEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / "test.sqlite3"
        self.db_patch = patch.object(app, "DB", self.db_path)
        self.db_patch.start()
        app.initialize()
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute(
                "INSERT INTO users VALUES (1,?,?,?,?)",
                ("admin@example.com", "salt", "hash", "0983625739"),
            )
            for identity in (USER, OTHER):
                db.execute(
                    "INSERT INTO app_users VALUES (?,?,?,?,?,?)",
                    (
                        identity["id"], identity["email"], identity["email"],
                        "salt", "hash", datetime.now(timezone.utc).isoformat(),
                    ),
                )
            for alert_id, owner in ((ALERT_ID, USER), (OTHER_ALERT_ID, OTHER)):
                db.execute("""
                    INSERT INTO alerts
                    (id,created,kind,address,lat,lon,delivery,details,owner_email)
                    VALUES (?,?,?,?,?,?,?,?,?)
                """, (
                    alert_id, datetime.now(timezone.utc).isoformat(), "panico",
                    "Sin ubicación", None, None, "Pendiente", "Amenaza verbal", owner["email"],
                ))

    def tearDown(self):
        self.db_patch.stop()
        self.temp_dir.cleanup()

    def make_handler(self, path, content_type="audio/webm"):
        handler = app.Handler.__new__(app.Handler)
        handler.path = path
        handler.headers = Message()
        handler.headers["Content-Type"] = content_type
        return handler

    def test_user_upload_is_available_to_admin_and_owner(self):
        handler = self.make_handler(f"/api/alert-audio?alert_id={ALERT_ID}")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "read_audio_payload", return_value=b"audio-data"),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_POST()
        reply.assert_called_once_with(201, {"stored": True})

        for identity in (USER, ADMIN):
            handler = self.make_handler(f"/api/alert-audio/{ALERT_ID}")
            with (
                patch.object(app.Handler, "guard", return_value=True),
                patch.object(app.Handler, "session_identity", return_value=identity),
                patch.object(app.Handler, "reply") as reply,
            ):
                handler.do_GET()
            reply.assert_called_once_with(200, b"audio-data", "audio/webm")

    def test_user_cannot_upload_audio_for_another_users_alert(self):
        handler = self.make_handler(f"/api/alert-audio?alert_id={OTHER_ALERT_ID}")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "read_audio_payload", return_value=b"audio-data"),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_POST()

        reply.assert_called_once_with(404, {"error": "Alerta no encontrada"})
        with closing(sqlite3.connect(self.db_path)) as db:
            count = db.execute("SELECT COUNT(*) FROM alert_audio").fetchone()[0]
        self.assertEqual(count, 0)

    def test_user_cannot_read_another_users_audio(self):
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute(
                "INSERT INTO alert_audio VALUES (?,?,?,?)",
                (OTHER_ALERT_ID, "audio/webm", b"private-audio",
                 datetime.now(timezone.utc).isoformat()),
            )
        handler = self.make_handler(f"/api/alert-audio/{OTHER_ALERT_ID}")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_GET()

        reply.assert_called_once_with(404, {"error": "Audio no encontrado"})

    def test_user_can_delete_only_their_own_audio(self):
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.executemany(
                "INSERT INTO alert_audio VALUES (?,?,?,?)",
                [
                    (ALERT_ID, "audio/webm", b"own-audio",
                     datetime.now(timezone.utc).isoformat()),
                    (OTHER_ALERT_ID, "audio/webm", b"private-audio",
                     datetime.now(timezone.utc).isoformat()),
                ],
            )
        handler = self.make_handler(f"/api/alert-audio/{ALERT_ID}")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_DELETE()
        reply.assert_called_once_with(200, {"deleted": True})

        handler = self.make_handler(f"/api/alert-audio/{OTHER_ALERT_ID}")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_DELETE()
        reply.assert_called_once_with(404, {"error": "Audio no encontrado"})
        with closing(sqlite3.connect(self.db_path)) as db:
            audio = db.execute(
                "SELECT audio FROM alert_audio WHERE alert_id=?", (OTHER_ALERT_ID,)
            ).fetchone()[0]
        self.assertEqual(audio, b"private-audio")

    def test_user_can_clear_their_audio_without_deleting_another_users(self):
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.executemany(
                "INSERT INTO alert_audio VALUES (?,?,?,?)",
                [
                    (ALERT_ID, "audio/webm", b"own-audio",
                     datetime.now(timezone.utc).isoformat()),
                    (OTHER_ALERT_ID, "audio/webm", b"private-audio",
                     datetime.now(timezone.utc).isoformat()),
                ],
            )
        handler = self.make_handler("/api/alert-audio")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_DELETE()
        reply.assert_called_once_with(200, {"deleted": 1})

        with closing(sqlite3.connect(self.db_path)) as db:
            remaining = db.execute(
                "SELECT alert_id,audio FROM alert_audio"
            ).fetchall()
        self.assertEqual(remaining, [(OTHER_ALERT_ID, b"private-audio")])

    def test_admin_cannot_use_user_bulk_audio_delete(self):
        handler = self.make_handler("/api/alert-audio")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=ADMIN),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_DELETE()
        reply.assert_called_once_with(
            403, {"error": "Solo la cuenta de usuario puede borrar sus audios"}
        )

    def test_audio_payload_requires_allowed_mime_and_bounded_size(self):
        handler = self.make_handler("/api/alert-audio")
        handler.headers["Content-Length"] = "5"
        handler.rfile = BytesIO(b"audio")
        self.assertEqual(app.Handler.read_audio_payload(handler), b"audio")

        handler.headers["Content-Type"] = "text/plain"
        with self.assertRaises(ValueError):
            app.Handler.read_audio_payload(handler)

        handler.headers["Content-Type"] = "audio/webm"
        handler.headers["Content-Length"] = "1500001"
        with self.assertRaises(ValueError):
            app.Handler.read_audio_payload(handler)

    def test_deleting_alert_also_deletes_its_audio(self):
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute(
                "INSERT INTO alert_audio VALUES (?,?,?,?)",
                (ALERT_ID, "audio/webm", b"audio-data",
                 datetime.now(timezone.utc).isoformat()),
            )
        handler = self.make_handler(f"/api/alertas/{ALERT_ID}")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_DELETE()

        reply.assert_called_once_with(200, {
            "deleted_alerts": 1, "deleted_photos": 0, "deleted_audio": 1,
        })
        with closing(sqlite3.connect(self.db_path)) as db:
            count = db.execute("SELECT COUNT(*) FROM alert_audio").fetchone()[0]
        self.assertEqual(count, 0)

    def test_admin_clear_history_deletes_audio_too(self):
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute(
                "INSERT INTO alert_audio VALUES (?,?,?,?)",
                (ALERT_ID, "audio/webm", b"audio-data",
                 datetime.now(timezone.utc).isoformat()),
            )
        handler = self.make_handler("/api/fotos")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=ADMIN),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_DELETE()

        reply.assert_called_once_with(200, {
            "deleted_alerts": 2, "deleted_photos": 0, "deleted_audio": 1,
        })
        with closing(sqlite3.connect(self.db_path)) as db:
            audio_count = db.execute("SELECT COUNT(*) FROM alert_audio").fetchone()[0]
            alert_count = db.execute("SELECT COUNT(*) FROM alerts").fetchone()[0]
        self.assertEqual(audio_count, 0)
        self.assertEqual(alert_count, 0)

    def test_alert_history_marks_audio_available(self):
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute(
                "INSERT INTO alert_audio VALUES (?,?,?,?)",
                (ALERT_ID, "audio/webm", b"audio-data",
                 datetime.now(timezone.utc).isoformat()),
            )
        handler = self.make_handler("/api/alertas")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=ADMIN),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_GET()

        self.assertEqual(reply.call_args.args[0], 200)
        alert = next(row for row in reply.call_args.args[1] if row["id"] == ALERT_ID)
        self.assertTrue(alert["has_audio"])


if __name__ == "__main__":
    unittest.main()
