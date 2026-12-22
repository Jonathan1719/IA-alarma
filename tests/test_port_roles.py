import sqlite3
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

import app


class FakeServer:
    def __init__(self, port):
        self.server_address = ("127.0.0.1", port)


class PortRoleTests(unittest.TestCase):
    def make_handler(self, port, path="/"):
        handler = app.Handler.__new__(app.Handler)
        handler.server = FakeServer(port)
        handler.path = path
        return handler

    def test_ports_map_to_their_roles(self):
        with patch.object(app, "USER_PORT", 8000), patch.object(app, "ADMIN_PORT", 8001):
            self.assertEqual(self.make_handler(8000).expected_role(), "user")
            self.assertEqual(self.make_handler(8001).expected_role(), "admin")

    def test_sessions_use_separate_cookies_for_each_role_port(self):
        admin = self.make_handler(8001)
        user = self.make_handler(8000)
        cookie_header = (
            "alarma_session_admin=admin-token; alarma_session_user=user-token"
        )
        admin.headers = {"Cookie": cookie_header}
        user.headers = {"Cookie": cookie_header}
        with (
            patch.object(app, "USER_PORT", 8000),
            patch.object(app, "ADMIN_PORT", 8001),
            patch.object(app, "SESSIONS", {
                "admin-token": time.time() + 60,
                "user-token": time.time() + 60,
            }),
            patch.object(app, "SESSION_IDENTITIES", {
                "admin-token": {"role": "admin", "id": "1", "email": "admin@example.com"},
                "user-token": {"role": "user", "id": "user-1", "email": "user@example.com"},
            }),
        ):
            self.assertEqual(admin.session_cookie_name(), "alarma_session_admin")
            self.assertEqual(user.session_cookie_name(), "alarma_session_user")
            self.assertEqual(admin.session_identity()["role"], "admin")
            self.assertEqual(user.session_identity()["role"], "user")

    def test_user_port_cannot_register_the_admin_account(self):
        handler = self.make_handler(8000, "/api/register")
        with (
            patch.object(app, "USER_PORT", 8000),
            patch.object(app, "ADMIN_PORT", 8001),
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=None),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_POST()

        reply.assert_called_once_with(
            403, {"error": "La cuenta administradora solo se configura en su puerto local"}
        )

    def test_user_can_self_register_on_the_user_port(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            database = Path(temp_dir) / "signup.sqlite3"
            with (
                patch.object(app, "DB", database),
                patch.object(app, "USER_PORT", 8000),
                patch.object(app, "ADMIN_PORT", 8001),
            ):
                app.initialize()
                with closing(sqlite3.connect(database)) as db, db:
                    db.execute(
                        "INSERT INTO users VALUES (1,?,?,?,?)",
                        ("admin@example.com", "01", "01", "0983625739"),
                    )

                handler = self.make_handler(8000, "/api/register-user")
                with (
                    patch.object(app.Handler, "guard", return_value=True),
                    patch.object(app.Handler, "session_identity", return_value=None),
                    patch.object(app.Handler, "read_payload", return_value={
                        "name": "New User", "email": "new@example.com",
                        "password": "password123",
                    }),
                    patch.object(app, "password_digest", return_value=b"hashed"),
                    patch.object(
                        app.Handler, "create_session",
                        return_value={"Set-Cookie": "alarma_session_user=test-token"},
                    ) as create_session,
                    patch.object(app.Handler, "reply") as reply,
                ):
                    handler.do_POST()

                status_code, response_body = reply.call_args.args
                self.assertEqual(status_code, 201)
                self.assertEqual(response_body, {
                    "authenticated": True, "name": "New User", "email": "new@example.com",
                })
                created_identity = create_session.call_args.args[0]
                self.assertEqual(created_identity["role"], "user")
                self.assertEqual(created_identity["email"], "new@example.com")
                with closing(sqlite3.connect(database)) as db:
                    row = db.execute(
                        "SELECT id,name,email,password_hash,created FROM app_users"
                    ).fetchone()
                self.assertEqual(
                    row[1:4], ("New User", "new@example.com", b"hashed".hex())
                )
                admin_handler = self.make_handler(8001, "/api/users")
                with (
                    patch.object(app.Handler, "guard", return_value=True),
                    patch.object(app.Handler, "session_identity", return_value={
                        "role": "admin", "id": "1", "email": "admin@example.com",
                    }),
                    patch.object(app.Handler, "reply") as admin_reply,
                ):
                    admin_handler.do_GET()
                self.assertEqual(admin_reply.call_args.args, (200, [{
                    "id": row[0], "name": "New User", "email": "new@example.com",
                    "created": row[4],
                }]))

    def test_admin_port_cannot_use_public_user_registration(self):
        handler = self.make_handler(8001, "/api/register-user")
        with (
            patch.object(app, "USER_PORT", 8000),
            patch.object(app, "ADMIN_PORT", 8001),
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=None),
            patch.object(app.Handler, "reply") as reply,
        ):
            handler.do_POST()

        reply.assert_called_once_with(
            403, {"error": "El registro de usuarios solo está disponible en su acceso"}
        )

    def test_login_is_restricted_to_the_role_assigned_to_each_port(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            database = Path(temp_dir) / "roles.sqlite3"
            with patch.object(app, "DB", database):
                app.initialize()
                with closing(sqlite3.connect(database)) as db, db:
                    db.execute(
                        "INSERT INTO users VALUES (1,?,?,?,?)",
                        ("admin@example.com", "01", "01", "0983625739"),
                    )
                    db.execute(
                        "INSERT INTO app_users VALUES (?,?,?,?,?,?)",
                        ("user-1", "Test User", "user@example.com", "01", "01",
                         "2026-12-21T00:00:00+00:00"),
                    )

                cases = (
                    (8000, "admin@example.com", "usuario"),
                    (8001, "user@example.com", "administrador"),
                )
                for port, email, role_name in cases:
                    with self.subTest(port=port, email=email):
                        handler = self.make_handler(port, "/api/login")
                        with (
                            patch.object(app, "USER_PORT", 8000),
                            patch.object(app, "ADMIN_PORT", 8001),
                            patch.object(app.Handler, "guard", return_value=True),
                            patch.object(app.Handler, "session_identity", return_value=None),
                            patch.object(
                                app.Handler, "read_payload",
                                return_value={"email": email, "password": "password"},
                            ),
                            patch.object(app, "password_digest", return_value=b"\x01"),
                            patch.object(app.Handler, "reply") as reply,
                        ):
                            handler.do_POST()

                        reply.assert_called_once_with(
                            403,
                            {"error": f"Este acceso es exclusivo para cuentas de {role_name}"},
                        )


if __name__ == "__main__":
    unittest.main()
