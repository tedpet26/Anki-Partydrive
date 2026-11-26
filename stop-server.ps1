# Graceful stop + kill for Partydrive.
# 1. tells a running server to stop all on-track cars over its WebSocket
#    (lineup_cancel) so cars don't keep driving after the server dies
# 2. kills the server process (matched by process name, not just command
#    line - a bare command-line match matches this script's own processes)
$ErrorActionPreference = 'SilentlyContinue'

Write-Output 'Stopping Partydrive...'

# 1. graceful: stop the cars
try {
    $ws = New-Object System.Net.WebSockets.ClientWebSocket
    $ct = New-Object System.Threading.CancellationToken
    $ws.ConnectAsync([Uri]'ws://localhost:7118', $ct).Wait(3000) | Out-Null
    if ($ws.State -eq [System.Net.WebSockets.WebSocketState]::Open) {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes('{"eventType":"lineup_cancel","payload":null}')
        $ws.SendAsync([ArraySegment[byte]]::new($bytes),
                      [System.Net.WebSockets.WebSocketMessageType]::Text,
                      $true, $ct).Wait(2000) | Out-Null
        Start-Sleep -Milliseconds 400   # let the server dispatch the BLE writes
        $ws.CloseAsync([System.Net.WebSockets.WebSocketCloseStatus]::NormalClosure, 'done', $ct).Wait(1000) | Out-Null
        Write-Output 'cars stopped'
    }
} catch { }

# 2. kill the server process
Get-CimInstance Win32_Process | Where-Object {
    ($_.Name -eq 'dotnet.exe' -or $_.Name -eq 'OverdriveServer.exe') -and
    $_.CommandLine -like '*OverdriveServer*'
} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Milliseconds 600

$p = Get-CimInstance Win32_Process | Where-Object {
    ($_.Name -eq 'dotnet.exe' -or $_.Name -eq 'OverdriveServer.exe') -and
    $_.CommandLine -like '*OverdriveServer*'
}
if ($p) { Write-Output 'still running!' } else { Write-Output 'stopped' }
