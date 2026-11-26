@echo off
rem Creates a "Partydrive" shortcut on the Desktop pointing at the
rem hidden launcher. Run this once (or again if the repo moves).
setlocal
cd /d "%~dp0"
powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $lnk = $ws.CreateShortcut([Environment]::GetFolderPath('Desktop') + '\Partydrive.lnk'); $lnk.TargetPath = '%~dp0Launch Partydrive.vbs'; $lnk.WorkingDirectory = '%~dp0'; $lnk.IconLocation = '%~dp0OverdriveServer\Logo.ico'; $lnk.Description = 'Overdrive server + 2D web client'; $lnk.Save()"
echo Desktop shortcut created.
pause
