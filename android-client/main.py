from kivy.app import App
from kivy.clock import Clock
from kivy.metrics import dp
from kivy.storage.jsonstore import JsonStore
from kivy.uix.boxlayout import BoxLayout
from kivy.uix.button import Button
from kivy.uix.label import Label
from kivy.uix.textinput import TextInput
from kivy.utils import platform

from server_url import normalize_server_origin


class AlertaIAApp(App):
    title = "Alerta IA"

    def build(self):
        self.store = JsonStore(f"{self.user_data_dir}/settings.json")
        saved_origin = self.store.get("server")["origin"] if self.store.exists("server") else ""

        layout = BoxLayout(
            orientation="vertical",
            padding=dp(24),
            spacing=dp(16),
        )
        layout.add_widget(Label(
            text="Alerta IA",
            font_size="28sp",
            size_hint_y=None,
            height=dp(48),
        ))
        layout.add_widget(Label(
            text=(
                "Conéctate al servidor HTTPS de Alerta IA. "
                "El administrador y los usuarios deben usar el mismo servidor. "
                "Mantén la app abierta durante el monitoreo."
            ),
            halign="left",
            valign="middle",
        ))
        self.origin_input = TextInput(
            text=saved_origin,
            hint_text="https://tu-servidor.example",
            multiline=False,
            size_hint_y=None,
            height=dp(52),
        )
        layout.add_widget(self.origin_input)
        connect = Button(
            text="Conectar",
            size_hint_y=None,
            height=dp(52),
        )
        connect.bind(on_release=self.connect_to_server)
        layout.add_widget(connect)
        self.status = Label(text="", halign="left", valign="middle")
        layout.add_widget(self.status)
        return layout

    def connect_to_server(self, *_):
        try:
            origin = normalize_server_origin(self.origin_input.text)
        except ValueError as error:
            self.status.text = str(error)
            return

        if platform != "android":
            self.status.text = "Esta conexión solo está disponible en la app Android."
            return

        self.store.put("server", origin=origin)
        from android.permissions import Permission, request_permissions

        permissions = [
            Permission.CAMERA,
            Permission.RECORD_AUDIO,
            Permission.ACCESS_FINE_LOCATION,
            Permission.ACCESS_COARSE_LOCATION,
        ]
        request_permissions(
            permissions,
            lambda granted_permissions, results: Clock.schedule_once(
                lambda _dt: self.on_permissions(
                    origin,
                    granted_permissions,
                    results,
                ),
                0,
            ),
        )

    def on_permissions(self, origin, granted_permissions, results):
        from android.permissions import Permission

        if not granted_permissions or not results:
            self.status.text = "Android no confirmó los permisos. Inténtalo otra vez."
            return

        permissions = dict(zip(granted_permissions, results))
        if not permissions.get(Permission.CAMERA, False):
            self.status.text = "Permite el acceso a la cámara para continuar."
            return

        self.open_server(origin)

    def open_server(self, origin):
        from jnius import autoclass

        activity = autoclass("org.kivy.android.PythonActivity").mActivity
        launcher = autoclass("com.alertaia.WebViewLauncher")
        launcher.open(activity, origin)


if __name__ == "__main__":
    AlertaIAApp().run()
