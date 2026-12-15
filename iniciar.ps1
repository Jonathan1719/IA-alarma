$ErrorActionPreference = "Stop"

$python = Join-Path $PSScriptRoot "..\.venv-313\Scripts\python.exe"
if (-not (Test-Path -LiteralPath $python)) {
    throw "No se encontró Python 3.13 en ..\.venv-313. Selecciona ese entorno o créalo antes de iniciar la app."
}

Set-Location $PSScriptRoot
& $python .\app.py
