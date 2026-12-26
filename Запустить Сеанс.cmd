@echo off
setlocal
cd /d "%~dp0"
set "HOST=127.0.0.1"
set "PORT=3000"
if not exist node_modules\tsx call npm ci
if not exist dist\index.html call npm run build
node --import tsx server/launch.ts
if errorlevel 1 pause
