param(
  [switch]$Dev,
  [switch]$Rebuild,
  [switch]$CollectorOnly
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Set-Location -Path $PSScriptRoot

Write-Host "==================================================" -ForegroundColor DarkCyan
Write-Host "  HC Promet - Lokalno i interno pokretanje" -ForegroundColor Cyan
Write-Host "==================================================" -ForegroundColor DarkCyan
Write-Host ""

# 1. Provjera Node.js i npm alata
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host "[GRESKA] Node.js nije instaliran ili nije u PATH varijabli." -ForegroundColor Red
  Write-Host "Preuzmite Node.js 22 LTS s https://nodejs.org/ i pokusajte ponovno." -ForegroundColor Yellow
  exit 1
}

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  Write-Host "[GRESKA] npm nije pronaden." -ForegroundColor Red
  exit 1
}

$nodeVersion = & node -v
Write-Host "[OK] Pronaden Node.js $nodeVersion" -ForegroundColor Green

# 2. Priprema .env datoteke
$envPath = Join-Path $PSScriptRoot ".env"
$envExamplePath = Join-Path $PSScriptRoot ".env.example"

if (-not (Test-Path $envPath)) {
  if (Test-Path $envExamplePath) {
    Copy-Item -Path $envExamplePath -Destination $envPath
    Write-Host ""
    Write-Host "[INFO] Kreirana je nova .env datoteka iz predloska .env.example." -ForegroundColor Yellow
    Write-Host "       Za automatsko 5-minutno prikupljanje s b2b.promet-info.hr upisite" -ForegroundColor Yellow
    Write-Host "       PROMET_INFO_USERNAME i PROMET_INFO_PASSWORD u .env datoteku." -ForegroundColor Yellow
    Write-Host ""
  } else {
    Write-Host "[UPOZORENJE] Nema .env ni .env.example datoteke." -ForegroundColor Yellow
  }
}

# Citaj PORT iz .env ako je definiran
$port = "3000"
if (Test-Path $envPath) {
  $portLine = Get-Content $envPath | Where-Object { $_ -match '^\s*PORT\s*=' } | Select-Object -Last 1
  if ($portLine) {
    $parsedPort = ($portLine -split '=', 2)[1].Trim().Trim('"').Trim("'")
    if ($parsedPort -match '^\d+$') {
      $port = $parsedPort
    }
  }
}

# 3. Instalacija paketa ako nedostaju
$nodeModulesPath = Join-Path $PSScriptRoot "node_modules"
if (-not (Test-Path $nodeModulesPath)) {
  Write-Host "[INFO] Instaliranje npm ovisnosti (prvo pokretanje)..." -ForegroundColor Cyan
  & npm install
  if ($LASTEXITCODE -ne 0) {
    Write-Host "[GRESKA] Instalacija paketa nije uspjela." -ForegroundColor Red
    exit $LASTEXITCODE
  }
}

$tsxBin = Join-Path $PSScriptRoot "node_modules\.bin\tsx.cmd"

if ($CollectorOnly) {
  $env:NODE_ENV = "production"
  Write-Host "[NACIN] Samo proces prikupljanja i ETL obrade (collector-worker.ts)" -ForegroundColor Green
  if (Test-Path $tsxBin) {
    & $tsxBin collector-worker.ts
  } else {
    & node collector-worker.ts
  }
  exit $LASTEXITCODE
}

# 4. Produkcijski build (osim u -Dev nacinu)
$distIndexPath = Join-Path $PSScriptRoot "dist\index.html"
if (-not $Dev) {
  if ($Rebuild -or -not (Test-Path $distIndexPath)) {
    Write-Host "[INFO] Gradnja produkcijskog sucelja (npm run build)..." -ForegroundColor Cyan
    & npm run build
    if ($LASTEXITCODE -ne 0) {
      Write-Host "[GRESKA] Produkcijska gradnja nije uspjela." -ForegroundColor Red
      exit $LASTEXITCODE
    }
  } else {
    Write-Host "[OK] Pronaden postojeci produkcijski build (dist/)." -ForegroundColor Green
    Write-Host "     Za ponovnu gradnju pokrenite: .\pokreni.ps1 -Rebuild" -ForegroundColor DarkGray
  }
}

# 5. Odredivanje lokalne LAN IP adrese za interni pristup
$lanIp = $null
try {
  $lanIp = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object {
      $_.IPAddress -ne "127.0.0.1" -and
      $_.IPAddress -notlike "169.254.*" -and
      $_.PrefixOrigin -ne "WellKnown"
    } |
    Select-Object -First 1 -ExpandProperty IPAddress
} catch {
  $lanIp = $null
}

Write-Host ""
Write-Host "Pokretanje HC Promet sustava (2 odvojena procesa)..." -ForegroundColor Cyan
Write-Host "  1) Collector / ETL proces (5 min, 15m/1h/24h podbaze, V85)" -ForegroundColor DarkGray
Write-Host "  2) Web sucelje za vizualizaciju:" -ForegroundColor DarkGray
Write-Host "     Lokalno:  http://localhost:$port" -ForegroundColor White
if ($lanIp) {
  Write-Host "     Mreza:    http://${lanIp}:$port" -ForegroundColor White
}
Write-Host "  Baza:     $(Join-Path $PSScriptRoot 'data\hc_traffic.db')" -ForegroundColor DarkGray
Write-Host "  Prekid:   Ctrl + C" -ForegroundColor DarkGray
Write-Host ""

if ($Dev) {
  $env:NODE_ENV = "development"
  Write-Host "[NACIN] Razvojni nacin (npm run dev)" -ForegroundColor Yellow
  & npm run dev
} else {
  $env:NODE_ENV = "production"
  $env:EXTERNAL_WORKER = "true"
  Write-Host "[NACIN] Produkcijski nacin (odvojeni Collector/ETL + Web vizualizacija)" -ForegroundColor Green

  $workerExe = if (Test-Path $tsxBin) { $tsxBin } else { "node" }
  $workerProc = Start-Process -FilePath $workerExe -ArgumentList "collector-worker.ts" -WorkingDirectory $PSScriptRoot -NoNewWindow -PassThru
  Write-Host "[OK] Pokrenut Collector/ETL proces (PID $($workerProc.Id))" -ForegroundColor Green

  try {
    if (Test-Path $tsxBin) {
      & $tsxBin server.ts
    } else {
      & node server.ts
    }
  } finally {
    if ($workerProc -and -not $workerProc.HasExited) {
      Write-Host "[INFO] Zaustavljanje Collector/ETL procesa (PID $($workerProc.Id))..." -ForegroundColor Yellow
      Stop-Process -Id $workerProc.Id -Force -ErrorAction SilentlyContinue
    }
  }
}
