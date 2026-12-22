@echo off
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
if errorlevel 1 (
  echo.
  echo Install failed. See the message above.
) else (
  echo.
  echo Done. Refresh DeepSeek Harness; restart it only if the new HUD does not appear.
)
pause
