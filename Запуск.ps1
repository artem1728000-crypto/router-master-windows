param([switch]$Console)
$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$nodePath = Join-Path $PSScriptRoot 'node.exe'
if (!(Test-Path -LiteralPath $nodePath -PathType Leaf)) {
    $nodePath = (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
}
if ($nodePath) {
    $version = & $nodePath --version
}
if (!$nodePath -or $LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 22) {
    Write-Host 'Нужен Node.js 22 или новее. Можно положить node.exe из официального ZIP для Windows рядом с Запуск.cmd и запустить батник снова.'
    Write-Host 'Загрузка — https://nodejs.org/en/download'
    exit 1
}

Write-Host 'Мастер роутеров для Windows'
if ($Console) {
    Write-Host '1 — настроить роутер'
    Write-Host '2 — выключить автосогласование WAN/LAN на настроенном AX12 Pro'
    $choice = Read-Host 'Выбери действие [1]'
    $mode = switch ($choice) { '' { 'setup' } '1' { 'setup' } '2' { 'wan' } default { throw 'Выбери 1 или 2.' } }
} else {
    & $nodePath (Join-Path $PSScriptRoot 'studio.mjs')
    switch ($LASTEXITCODE) {
        0 { exit 0 }
        10 { $mode = 'setup' }
        11 { $mode = 'wan' }
        12 {
            & (Join-Path $PSScriptRoot 'install.ps1')
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'Запуск.ps1')
            exit $LASTEXITCODE
        }
        default { throw 'Не удалось запустить мастер. Для режима Tenda запусти Запуск.cmd -Console.' }
    }
}
$configs = @(Get-NetIPConfiguration | Where-Object {
    $_.NetAdapter.Status -eq 'Up' -and $_.IPv4DefaultGateway -and
    @($_.IPv4Address | Where-Object { $_.IPAddress -notlike '169.254.*' }).Count -gt 0
})
$candidates = @($configs | Where-Object { $_.IPv4DefaultGateway.NextHop -contains '192.168.0.1' })
if ($candidates.Count -eq 1) {
    $config = $candidates[0]
    $gateway = '192.168.0.1'
} else {
    $gateway = Read-Host 'Адрес шлюза подключённого Tenda [192.168.0.1]'
    if (!$gateway) { $gateway = '192.168.0.1' }
    $matching = @($configs | Where-Object { $_.IPv4DefaultGateway.NextHop -contains $gateway })
    if ($matching.Count -ne 1) { throw 'Windows не определил единственный интерфейс с этим шлюзом. Проверь подключение к Tenda.' }
    $config = $matching[0]
}
$wireless = [int]$config.NetAdapter.NdisPhysicalMedium -in @(1,9)
$wifiInterface = if ($wireless) { $config.InterfaceAlias } else { '' }
$probe = [Net.Sockets.TcpClient]::new()
try {
    $connect = $probe.ConnectAsync($gateway, 80)
    if (!$connect.Wait(2500) -or !$probe.Connected) { throw 'Шлюз не ответил на порту 80.' }
} catch {
    throw "Страница шлюза $gateway недоступна. Проверь подключение к роутеру."
} finally { $probe.Dispose() }
Write-Host "Шлюз $gateway доступен через $($config.InterfaceAlias)."
$passwordFile = Join-Path $env:LOCALAPPDATA 'RouterMaster/last-password.txt'
$lastPassword = ''
if (Test-Path -LiteralPath $passwordFile) {
    try {
        $saved = (Get-Content -LiteralPath $passwordFile -Raw).Trim() | ConvertTo-SecureString
        try {
            $lastPassword = [Net.NetworkCredential]::new('', $saved).Password
        } finally {
            $saved.Dispose()
        }
        if ($lastPassword -cnotmatch '\A[ -~]{8,63}\z') { $lastPassword = '' }
    } catch {
        Write-Warning 'Не удалось прочитать последний пароль.'
    }
}

$password = $lastPassword
$quickPasswords = @('admin1234')
$presetFile = Join-Path $env:LOCALAPPDATA 'RouterMaster/scenarios/password-preset.bin'
if (Test-Path -LiteralPath $presetFile -PathType Leaf) {
    try {
        Add-Type -AssemblyName System.Security
        $encrypted = [Convert]::FromBase64String([IO.File]::ReadAllText($presetFile))
        $personal = [Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($encrypted,$null,'CurrentUser'))
        if ($personal -cmatch '\A[ -~]{8,63}\z' -and $personal -cnotin $quickPasswords) { $quickPasswords += $personal }
    } catch { Write-Warning 'Windows не удалось прочитать личный пароль.' }
}
for ($i = 0; $i -lt $quickPasswords.Count; $i++) {
    Write-Host "$($i+1) — $($quickPasswords[$i])"
}
while ($true) {
    $prompt = if ($password) { "Пароль Wi-Fi и учётной записи [$password]" } else { 'Пароль Wi-Fi и учётной записи' }
    $entry = Read-Host "$prompt (номер, свой пароль или Г — сгенерировать)"
    if ($entry -match '^[12]$' -and [int]$entry -le $quickPasswords.Count) {
        $password = $quickPasswords[([int]$entry - 1)]
        continue
    }
    if ($entry -eq 'г') {
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try {
            $byte = [byte[]]::new(1)
            $password = -join (1..4 | ForEach-Object {
                do { $rng.GetBytes($byte) } while ($byte[0] -ge 250)
                [string]($byte[0] % 10) * 2
            })
        } finally {
            $rng.Dispose()
        }
        continue
    }
    if ($entry -cnotmatch '\A[ -~]{8,63}\z' -and ($entry -ne '' -or !$password)) {
        Write-Host 'Пароль должен содержать 8–63 печатных символа ASCII.'
        continue
    }
    if ($entry -ne '') { $password = $entry }
    break
}

try {
    if ($password -cne $lastPassword) {
        try {
            $null = [IO.Directory]::CreateDirectory((Split-Path -Parent $passwordFile))
            $secure = ConvertTo-SecureString -String $password -AsPlainText -Force
            try {
                ConvertFrom-SecureString -SecureString $secure | Set-Content -LiteralPath $passwordFile -Encoding ASCII
            } finally {
                $secure.Dispose()
            }
        } catch {
            Write-Warning 'Не удалось сохранить последний пароль.'
        }
    }
    $payload = @{ gateway = $gateway; password = $password; mode = $mode; wifiInterface = $wifiInterface } | ConvertTo-Json -Compress
    $payload | & $nodePath (Join-Path $PSScriptRoot 'router-master.mjs')
    if ($LASTEXITCODE) { throw 'Сценарий завершился с ошибкой.' }
} finally {
    $password = $null
    $lastPassword = $null
    $entry = $null
    $payload = $null
}
