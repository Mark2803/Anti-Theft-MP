# Установка и обновление приложения «Антивор» на Windows 11.
# Запуск (PowerShell, обычный, не от администратора):
#   irm https://raw.githubusercontent.com/Mark2803/Anti-Theft-MP/main/pc/install.ps1 | iex
# Повторный запуск = обновление: ключ, расписание и профиль браузера сохраняются.

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$Root = Join-Path $env:LOCALAPPDATA 'Antivor'
$App = Join-Path $Root 'app'
$Cfg = Join-Path $Root 'config.json'
New-Item -ItemType Directory -Force -Path $Root | Out-Null
function Step($t) { Write-Host ''; Write-Host "=== $t ===" -ForegroundColor Cyan }

# --- 1. Node.js ---
Step '1/5 Node.js'
function Find-Node {
  $c = Get-Command node -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  foreach ($p in @("$env:ProgramFiles\nodejs\node.exe", "${env:ProgramFiles(x86)}\nodejs\node.exe")) { if (Test-Path $p) { return $p } }
  return $null
}
$Node = Find-Node
if (-not $Node) {
  Write-Host 'Node.js не найден — устанавливаю через winget (может попросить подтверждение)…'
  winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  $Node = Find-Node
  if (-not $Node) { throw 'Node.js не установился. Установите его с https://nodejs.org (кнопка LTS) и запустите эту команду ещё раз.' }
}
$ver = & $Node -v
if ([int]($ver.TrimStart('v').Split('.')[0]) -lt 20) { throw "Нужен Node.js 20 или новее, а установлен $ver. Обновите его с https://nodejs.org" }
$Npm = Join-Path (Split-Path $Node) 'npm.cmd'
Write-Host "Node.js $ver"

# --- 2. Программа ---
Step '2/5 Скачиваю «Антивор»'
# Закрываем открытую страницу «Антивора» (старую версию), иначе ярлык покажет её же. Идущий прогон не трогаем.
Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -like '*Antivor*agent.js*' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
$zip = Join-Path $env:TEMP 'antivor.zip'
$tmp = Join-Path $env:TEMP 'antivor-unpack'
Invoke-WebRequest -UseBasicParsing 'https://codeload.github.com/Mark2803/Anti-Theft-MP/zip/refs/heads/main' -OutFile $zip
if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
Expand-Archive -Path $zip -DestinationPath $tmp -Force
$src = Get-ChildItem $tmp -Directory | Select-Object -First 1
if (Test-Path $App) {
  # Обновление: старые файлы программы заменяем, библиотеки (node_modules) оставляем.
  Get-ChildItem $App -Force | Where-Object { $_.Name -ne 'node_modules' } | Remove-Item -Recurse -Force
} else { New-Item -ItemType Directory -Force -Path $App | Out-Null }
Copy-Item -Path (Join-Path $src.FullName '*') -Destination $App -Recurse -Force
Remove-Item -Recurse -Force $tmp, $zip

# --- 3. Библиотеки ---
Step '3/5 Библиотеки'
$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'   # браузер — ваш Chrome, отдельно не скачиваем
$env:ONNXRUNTIME_NODE_INSTALL = 'skip'       # нейросеть проверки: без лишних файлов для видеокарт
Push-Location $App
& $Npm install --omit=dev --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'npm install не прошёл' }
Pop-Location

# --- 4. Браузер ---
Step '4/5 Браузер'
$Browser = $null
foreach ($p in @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe")) {
  if (Test-Path $p) { $Browser = $p; break }
}
if (-not $Browser) { throw 'Не нашёл ни Google Chrome, ни Microsoft Edge. Установите Chrome и запустите команду ещё раз.' }
Write-Host "Робот будет работать через: $Browser"

# --- 5. Настройки и ярлык ---
Step '5/5 Настройки и ярлык'
$conf = @{}
if (Test-Path $Cfg) {
  try { $old = Get-Content $Cfg -Raw -Encoding UTF8 | ConvertFrom-Json; $old.PSObject.Properties | ForEach-Object { $conf[$_.Name] = $_.Value } } catch { }
}
if (-not $conf.server) { $conf.server = 'https://tea-master-team.ru/management/anti-theft' }
if (-not $conf.schedule) { $conf.schedule = @{ enabled = $false; time = '21:00' } }
$conf.browser = $Browser
if (-not $conf.token) {
  Write-Host ''
  Write-Host 'Нужен ключ робота с сервера (строка AGENT_TOKEN, команда для его получения — в инструкции).' -ForegroundColor Yellow
  $conf.token = (Read-Host 'Вставьте ключ и нажмите Enter').Trim()
}
$json = $conf | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText($Cfg, $json, (New-Object Text.UTF8Encoding $false))

# Запуск без чёрного окна-терминала: маленькие сценарии Windows (.vbs) запускают программу скрыто.
function Write-Vbs($file, $script, $wait) {
  $vbs = @(
    'Set sh = CreateObject("WScript.Shell")',
    ('sh.CurrentDirectory = "' + $App + '"'),
    'arg = ""',
    'If WScript.Arguments.Count > 0 Then arg = " """ & WScript.Arguments(0) & """"',
    ('sh.Run """' + $Node + '"" ""' + (Join-Path $App $script) + '""" & arg, 0, ' + $wait)
  ) -join "`r`n"
  [IO.File]::WriteAllText((Join-Path $Root $file), $vbs, [Text.Encoding]::Unicode)
}
Write-Vbs 'start.vbs' 'pc\agent.js' 'False'
Write-Vbs 'run-scan.vbs' 'pc\scan-pc.js' 'True'
Write-Vbs 'run-wb.vbs' 'pc\scan-wb-pc.js' 'True'
$Wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$StartVbs = Join-Path $Root 'start.vbs'

# Ярлык «Антивор» на рабочем столе и в меню «Пуск». Название собрано из кодов букв:
# при запуске через «irm | iex» русские буквы в тексте скрипта могут прочитаться неверно.
$Name = -join [char[]](0x0410, 0x043D, 0x0442, 0x0438, 0x0432, 0x043E, 0x0440)
$sh = New-Object -ComObject WScript.Shell
$places = @([Environment]::GetFolderPath('Desktop'), (Join-Path ([Environment]::GetFolderPath('StartMenu')) 'Programs'))
foreach ($dir in $places) {
  try {
    $lnk = $sh.CreateShortcut((Join-Path $dir "$Name.lnk"))
    $lnk.TargetPath = $Wscript
    $lnk.Arguments = '"' + $StartVbs + '"'
    $lnk.WorkingDirectory = $App
    $lnk.IconLocation = "$Browser,0"
    $lnk.WindowStyle = 7
    $lnk.Save()
    Write-Host "Shortcut: $(Join-Path $dir "$Name.lnk")"
  } catch { Write-Host "Shortcut error ($dir): $($_.Exception.Message)" -ForegroundColor Yellow }
}

# Ссылки antivor://run и antivor://open со страницы «Антивора» в «Менеджменте» запускают это приложение.
try {
  $base = 'HKCU:\Software\Classes\antivor'
  $cmd = '"' + $Wscript + '" "' + $StartVbs + '" "%1"'
  New-Item -Path $base -Force | Out-Null
  Set-ItemProperty -Path $base -Name '(Default)' -Value 'URL:Antivor'
  New-ItemProperty -Path $base -Name 'URL Protocol' -Value '' -PropertyType String -Force | Out-Null
  New-Item -Path "$base\shell\open\command" -Force | Out-Null
  Set-ItemProperty -Path "$base\shell\open\command" -Name '(Default)' -Value $cmd
  Write-Host 'Link antivor:// registered'
} catch { Write-Host "Link antivor:// error: $($_.Exception.Message)" -ForegroundColor Yellow }

# Если расписание было включено — обновим задачу (путь к программе мог измениться).
if ($conf.schedule.enabled) {
  & $Node (Join-Path $App 'pc\set-schedule.js') $conf.schedule.time
}

Write-Host ''
Write-Host 'OK. Antivor installed:' $Root -ForegroundColor Green
Start-Process -FilePath $Wscript -ArgumentList ('"' + $StartVbs + '"')
