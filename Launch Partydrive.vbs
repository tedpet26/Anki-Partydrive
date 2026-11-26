' Partydrive launcher - runs launch-server.ps1 with no console window.
' Double-click this file to start the server and open the web client.
Dim folder, sh
folder = Left(WScript.ScriptFullName, InStrRev(WScript.ScriptFullName, "\"))
Set sh = CreateObject("WScript.Shell")
sh.Run "powershell -NoProfile -ExecutionPolicy Bypass -File """ & folder & "launch-server.ps1""", 0, False
