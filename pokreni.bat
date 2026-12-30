@echo off
chcp 65001 >nul
setlocal

where powershell >nul 2>nul
if errorlevel 1 (
  echo [GRESKA] PowerShell nije pronaden na sustavu.
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0pokreni.ps1" %*
set EXIT_CODE=%ERRORLEVEL%

echo.
if not "%EXIT_CODE%"=="0" (
  echo Pokretanje je zavrsilo s greskom ^(kod %EXIT_CODE%^).
) else (
  echo Posluzitelj je zaustavljen.
)
pause
exit /b %EXIT_CODE%
