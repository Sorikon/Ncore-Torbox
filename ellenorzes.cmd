@echo off
chcp 65001 >nul
where node >nul 2>nul
if errorlevel 1 (
  echo A futtatashoz Node.js 20 vagy ujabb kell: https://nodejs.org
  pause
  exit /b 4
)
node "%~dp0ellenorzes.mjs" %*
echo.
pause
