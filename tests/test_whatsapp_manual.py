import os
import unittest
from unittest.mock import patch

import app


class ManualWhatsAppTests(unittest.TestCase):
    def test_whatsapp_delivery_never_calls_twilio_even_when_configured(self):
        settings = {
            "TWILIO_ACCOUNT_SID": "AC" + "a" * 32,
            "TWILIO_AUTH_TOKEN": "test-auth-token",
            "TWILIO_WHATSAPP_FROM": "whatsapp:+17370000000",
            "TWILIO_CONTENT_SID": "HX" + "b" * 32,
        }

        with patch.dict(os.environ, settings), patch("app.urlopen") as urlopen:
            result = app.deliver_whatsapp(
                "Alerta",
                "Av. Central",
                "https://maps.example/?q=-2,-79",
                "+593987654321",
                "Agresión detectada",
            )

        self.assertEqual(result, "WhatsApp: pendiente de envío manual desde la página")
        urlopen.assert_not_called()

    def test_alerts_keep_recipients_but_only_report_manual_whatsapp(self):
        recipients = [("Mi cuenta", "+593987654321"), ("Jonathan", "+593991111111")]
        with (
            patch("app.whatsapp_recipients", return_value=recipients),
            patch("app.deliver_email", return_value="Correo: SMTP sin configurar"),
            patch("app.urlopen") as urlopen,
        ):
            result = app.deliver(
                "posible",
                "Av. Central",
                -2.0,
                -79.0,
                "Golpe detectado",
                "admin@example.com",
                "+593987654321",
            )

        self.assertIn("WhatsApp (Mi cuenta): pendiente de envío manual", result)
        self.assertIn("WhatsApp (Jonathan): pendiente de envío manual", result)
        urlopen.assert_not_called()

    def test_location_never_dispatches_whatsapp_automatically(self):
        with (
            patch("app.whatsapp_recipients", return_value=[
                ("Mi cuenta", "+593987654321"),
                ("Maricela", "+593992222222"),
            ]),
            patch("app.urlopen") as urlopen,
        ):
            result = app.deliver_location(
                "Av. Central",
                -2.0,
                -79.0,
                "+593987654321",
            )

        self.assertIn("WhatsApp (Mi cuenta): pendiente de envío manual", result)
        self.assertIn("WhatsApp (Maricela): pendiente de envío manual", result)
        urlopen.assert_not_called()


if __name__ == "__main__":
    unittest.main()
