from urllib.parse import urlsplit


def normalize_server_origin(value):
    parsed = urlsplit(value.strip())
    try:
        parsed.port
    except ValueError as error:
        raise ValueError("El puerto del servidor HTTPS no es válido.") from error

    if (parsed.scheme != "https" or not parsed.hostname
            or parsed.username or parsed.password
            or parsed.path not in ("", "/")
            or parsed.query or parsed.fragment):
        raise ValueError("Ingresa solo el origen HTTPS del servidor, sin rutas ni claves.")

    return f"https://{parsed.netloc}"
