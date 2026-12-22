[app]

title = Alerta IA
package.name = alertaia
package.domain = org.alertaia
source.dir = .
source.include_exts = py,kv,png,jpg,atlas
version = 0.1.0
# Use a universal wheel; python-for-android's host pip rejects the Android-specific wheel.
requirements = python3,kivy==2.3.1,pyjnius,charset_normalizer==3.4.3
orientation = portrait
fullscreen = 0

android.permissions = INTERNET,CAMERA,RECORD_AUDIO,ACCESS_FINE_LOCATION,ACCESS_COARSE_LOCATION
android.api = 35
android.minapi = 24
android.archs = arm64-v8a
android.add_src = src
android.accept_sdk_license = True
android.skip_update = True

[buildozer]
log_level = 2
warn_on_root = 1
