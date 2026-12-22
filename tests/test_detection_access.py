import unittest
from unittest.mock import patch

import app


class ObjectDetectionAccessTests(unittest.TestCase):
    def make_handler(self):
        handler = app.Handler.__new__(app.Handler)
        handler.path = "/api/detect-objects"
        return handler

    def test_authenticated_user_can_use_object_detection(self):
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(
                app.Handler,
                "session_identity",
                return_value={"role": "user", "id": "user-id", "email": "user@example.com"},
            ),
            patch.object(app.Handler, "read_image_payload", return_value=b"jpeg"),
            patch.object(app.Handler, "reply") as reply,
            patch.object(app, "detect_weapon_objects", return_value=[]),
        ):
            self.make_handler().do_POST()

        reply.assert_called_once_with(200, {"detections": []})

    def test_object_detection_still_requires_authentication(self):
        with (
            patch.object(app.Handler, "guard", return_value=True),
            patch.object(app.Handler, "session_identity", return_value=None),
            patch.object(app.Handler, "reply") as reply,
            patch.object(app, "detect_weapon_objects") as detect,
        ):
            self.make_handler().do_POST()

        reply.assert_called_once_with(
            401,
            {"error": "Inicia sesión para usar la detección de objetos"},
        )
        detect.assert_not_called()


if __name__ == "__main__":
    unittest.main()
