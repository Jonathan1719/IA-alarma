import base64
import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import app


ADMIN = {"role": "admin", "id": "admin", "email": "admin@example.com"}
USER = {"role": "user", "id": "user-1", "email": "user@example.com"}
ALERT_ID = "12345678-1234-1234-1234-123456789abc"


class ChatAndLiveShareTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.db_path = Path(self.temp_dir.name) / "test.sqlite3"
        self.db_patch = patch.object(app, "DB", self.db_path)
        self.db_patch.start()
        app.initialize()
        app.LIVE_SHARES.clear()
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute(
                "INSERT INTO users VALUES (1,?,?,?,?)",
                ("admin@example.com", "salt", "hash", "0983625739"),
            )
            db.execute(
                "INSERT INTO app_users VALUES (?,?,?,?,?,?)",
                ("user-1", "Test User", "user@example.com", "salt", "hash",
                 datetime.now(timezone.utc).isoformat()),
            )

    def tearDown(self):
        app.LIVE_SHARES.clear()
        self.db_patch.stop()
        self.temp_dir.cleanup()

    def make_handler(self, path):
        handler = app.Handler.__new__(app.Handler)
        handler.path = path
        return handler

    def test_user_cannot_send_manual_chat_message(self):
        handler = self.make_handler("/api/chat/messages")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_POST()

        reply.assert_called_once_with(403, {
            "error": "Las alertas se envían automáticamente; este chat es para respuestas del administrador"
        })
        with closing(sqlite3.connect(self.db_path)) as db, db:
            count = db.execute("SELECT COUNT(*) FROM messages").fetchone()[0]
        self.assertEqual(count, 0)

    def test_admin_can_reply_in_the_same_direct_message_thread(self):
        handler = self.make_handler("/api/chat/messages")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=ADMIN),
            patch.object(
                app.Handler, "read_payload",
                return_value={"user": USER["email"], "body": "¿Estás a salvo?"},
            ),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_POST()

        self.assertEqual(reply.call_args.args[0], 201)
        with closing(sqlite3.connect(self.db_path)) as db:
            row = db.execute(
                "SELECT thread_email,sender_email,recipient_email,body FROM messages"
            ).fetchone()
        self.assertEqual(
            row,
            ("user@example.com", "admin@example.com", "user@example.com", "¿Estás a salvo?"),
        )

    def test_admin_can_read_user_thread_and_marks_messages_read(self):
        created = datetime.now(timezone.utc).isoformat()
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute("""
                INSERT INTO messages
                (id,thread_email,sender_email,recipient_email,body,created,is_read)
                VALUES (?,?,?,?,?,?,0)
            """, ("message-1", USER["email"], USER["email"], ADMIN["email"], "Ayuda", created))
        handler = self.make_handler(f"/api/chat/messages?user={USER['email']}")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=ADMIN),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_GET()

        self.assertEqual(reply.call_args.args[0], 200)
        self.assertEqual(reply.call_args.args[1][0]["body"], "Ayuda")
        with closing(sqlite3.connect(self.db_path)) as db, db:
            is_read = db.execute("SELECT is_read FROM messages WHERE id='message-1'").fetchone()[0]
        self.assertEqual(is_read, 1)

    def test_user_cannot_select_another_users_conversation(self):
        created = datetime.now(timezone.utc).isoformat()
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute(
                "INSERT INTO app_users VALUES (?,?,?,?,?,?)",
                ("user-2", "Other User", "other@example.com", "salt", "hash", created),
            )
            db.execute("""
                INSERT INTO messages
                (id,thread_email,sender_email,recipient_email,body,created,is_read)
                VALUES (?,?,?,?,?,?,0)
            """, (
                "private-message", "other@example.com", "other@example.com",
                ADMIN["email"], "Private", created,
            ))
        handler = self.make_handler("/api/chat/messages?user=other@example.com")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_GET()

        self.assertEqual(reply.call_args.args, (200, []))
        with closing(sqlite3.connect(self.db_path)) as db, db:
            is_read = db.execute(
                "SELECT is_read FROM messages WHERE id='private-message'"
            ).fetchone()[0]
        self.assertEqual(is_read, 0)

    def test_live_feed_is_not_available_to_user_accounts(self):
        app.LIVE_SHARES["user@example.com"] = {
            "alert_id": ALERT_ID, "updated": 1, "jpeg": b"private",
        }
        handler = self.make_handler("/api/live-feed")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_GET()

        reply.assert_called_once_with(
            403, {"error": "Solo el administrador puede ver transmisiones activas"}
        )

    def test_live_share_requires_a_recent_panic_alert_owned_by_user(self):
        now = datetime.now(timezone.utc).isoformat()
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute("""
                INSERT INTO alerts
                (id,created,kind,address,lat,lon,delivery,details,owner_email)
                VALUES (?,?,?,?,?,?,?,?,?)
            """, (
                ALERT_ID, now, "panico", "Sin ubicación", None, None,
                "Pendiente", "", USER["email"],
            ))
        handler = self.make_handler("/api/live-share")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "read_payload", return_value={"alert_id": ALERT_ID}),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_POST()

        reply.assert_called_once_with(201, {"active": True})
        self.assertEqual(app.LIVE_SHARES[USER["email"]]["alert_id"], ALERT_ID)
        self.assertEqual(app.LIVE_SHARES[USER["email"]]["mode"], "sos")

    def test_user_can_start_continuous_live_share_without_panic_alert(self):
        handler = self.make_handler("/api/live-share")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "read_payload", return_value={"mode": "continuous"}),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_POST()

        reply.assert_called_once_with(201, {"active": True, "mode": "continuous"})
        self.assertEqual(app.LIVE_SHARES[USER["email"]]["mode"], "continuous")
        self.assertIsNone(app.LIVE_SHARES[USER["email"]]["alert_id"])

    def test_admin_cannot_start_continuous_user_camera_share(self):
        handler = self.make_handler("/api/live-share")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=ADMIN),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_POST()

        reply.assert_called_once_with(403, {
            "error": "Solo una cuenta de usuario puede compartir la cámara"
        })

    def test_user_can_send_continuous_live_frame_without_alert_id(self):
        app.LIVE_SHARES[USER["email"]] = {
            "alert_id": None, "mode": "continuous", "updated": app.time.time(),
            "jpeg": None,
        }
        handler = self.make_handler("/api/live-frame")
        jpeg = b"\xff\xd8\xffframe\xff\xd9"
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=USER),
            patch.object(app.Handler, "read_image_payload", return_value=jpeg),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_POST()

        reply.assert_called_once_with(200, {"received": True})
        self.assertEqual(app.LIVE_SHARES[USER["email"]]["jpeg"], jpeg)

    def test_admin_can_view_continuous_camera_feed(self):
        app.LIVE_SHARES[USER["email"]] = {
            "alert_id": None, "mode": "continuous", "updated": app.time.time(),
            "jpeg": b"\xff\xd8\xffframe\xff\xd9",
        }
        handler = self.make_handler("/api/live-feed")
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=ADMIN),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_GET()

        feeds = reply.call_args.args[1]
        self.assertEqual(reply.call_args.args[0], 200)
        self.assertEqual(feeds[0]["mode"], "continuous")
        self.assertEqual(feeds[0]["alert_id"], None)
        self.assertEqual(feeds[0]["name"], "Test User")
        self.assertEqual(feeds[0]["jpeg"], base64.b64encode(
            b"\xff\xd8\xffframe\xff\xd9"
        ).decode("ascii"))


if __name__ == "__main__":
    unittest.main()
