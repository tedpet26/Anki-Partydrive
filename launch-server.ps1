# Partydrive launcher worker (hidden by "Launch Partydrive.vbs",
# or run visibly via launch-server.bat for debugging).
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $MyInvocation.MyCommand.Path
$dll  = Join-Path $repo 'OverdriveServer\bin\Debug\net8.0-windows10.0.22621.0\OverdriveServer.dll'
$log  = Join-Path $repo 'server-log.txt'
$srvDir = Join-Path $repo 'OverdriveServer'
$portable = Join-Path $repo '..\.dotnet\dotnet.exe'

# dotnet: portable SDK (sibling .dotnet of the repo), else system dotnet
if (Test-Path $portable) {
    $dotnet = $portable
    $env:DOTNET_ROOT = Split-Path -Parent $portable
} else {
    $dotnet = 'dotnet'
}

function Server-Up {
    # Raw TCP check - proxy-immune. Invoke-WebRequest honors system proxy
    # settings, which on some machines fails even for localhost (observed).
    try {
        $tcp = New-Object System.Net.Sockets.TcpClient
        $ok = $tcp.ConnectAsync('127.0.0.1', 7117).Wait(800)
        $tcp.Dispose()
        return $ok
    } catch { return $false }
}

function Kill-Server {
    # Match by process NAME (dotnet.exe / OverdriveServer.exe) AND command
    # line - a bare command-line match matches this script's own processes.
    Get-CimInstance Win32_Process | Where-Object {
        ($_.Name -eq 'dotnet.exe' -or $_.Name -eq 'OverdriveServer.exe') -and
        $_.CommandLine -like '*OverdriveServer*'
    } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

# already running? just open the client
if (Server-Up) {
    Start-Process 'http://localhost:7117/'
    Write-Output 'Server already running - opened http://localhost:7117/'
    exit 0
}

# clean up any hung instance before starting fresh
Kill-Server
Start-Sleep -Milliseconds 500

# first run: build the server
if (-not (Test-Path $dll)) {
    Write-Output 'First run - building the server, this takes a minute...'
    Push-Location $srvDir
    & $dotnet build OverdriveServer.csproj -f net8.0-windows10.0.22621.0
    Pop-Location
    if (-not (Test-Path $dll)) {
        Write-Output 'Build failed. A portable .NET SDK can live at ..\.dotnet next to this repo (see README).'
        exit 1
    }
}

# start the server hidden.
# The server serves its web files from the CURRENT directory's ControlPanel
# folder (upstream contract), so it must run with cwd = OverdriveServer.
$errLog = "$log.err"
Start-Process -FilePath $dotnet -ArgumentList "`"$dll`"" `
    -WorkingDirectory $srvDir -WindowStyle Hidden `
    -RedirectStandardOutput $log -RedirectStandardError $errLog

# wait until the web client answers, then open it
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Seconds 1
    if (Server-Up) {
        Start-Process 'http://localhost:7117/'
        Write-Output 'Partydrive running at http://localhost:7117/ (log: server-log.txt)'
        exit 0
    }
}
Write-Output 'Server did not come up within 40 seconds - check server-log.txt'
exit 1
