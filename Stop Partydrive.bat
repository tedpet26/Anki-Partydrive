@echo off
rem Stop Partydrive: graceful car stop + server kill (see stop-server.ps1).
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop-server.ps1"
rem linger 3s so the window is readable, without blocking on console input
ping -n 4 127.0.0.1 >nul
