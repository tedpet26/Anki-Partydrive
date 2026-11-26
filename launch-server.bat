@echo off
rem Visible launcher - run this directly for debugging output.
rem (The hidden path is "Launch Partydrive.vbs".)
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch-server.ps1"
rem linger 3s so the window is readable, without blocking on console input
ping -n 4 127.0.0.1 >nul
