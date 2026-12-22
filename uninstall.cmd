@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall.ps1"
if errorlevel 1 (
  echo.
  echo Uninstall failed. See the message above.
) else (
  echo.
  echo Done. Refresh DeepSeek Harness, or restart it if the HUD is still visible.
)
pause
