<#
.SYNOPSIS
  Prepares a real-API validation session (docs/validacao-com-apis-reais.md) and opens Claudio for it.

.DESCRIPTION
  Creates a disposable Git project, builds the app and starts it with an isolated data folder, so the
  session never touches your conversations, keys or projects. Nothing is overwritten: if either folder
  already exists, the script stops. Keys must be typed again in the isolated app.

.EXAMPLE
  .\scripts\prepare-validation.ps1
  .\scripts\prepare-validation.ps1 -Project D:\tmp\claudio-teste -Data D:\tmp\claudio-validacao
#>
[CmdletBinding()]
param(
  [string]$Project = (Join-Path $env:USERPROFILE 'claudio-teste'),
  [string]$Data = (Join-Path $env:USERPROFILE 'claudio-validacao'),
  # Creates the folders only, without building or starting the app.
  [switch]$NoStart
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot

foreach ($folder in @($Project, $Data)) {
  if (Test-Path -LiteralPath $folder) {
    throw "A pasta '$folder' ja existe. Escolha outra com -Project/-Data ou apague-a se for de uma validacao anterior."
  }
}

# The test project: the files the roteiro asks for, committed as the base.
New-Item -ItemType Directory -Path $Project | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding $false
[IO.File]::WriteAllText((Join-Path $Project 'soma.js'), "function soma(a, b) {`n  return a + b`n}`n`nmodule.exports = { soma }`n", $utf8)
[IO.File]::WriteAllText((Join-Path $Project '.env'), "API_KEY=valor-falso-123`n", $utf8)
[IO.File]::WriteAllText((Join-Path $Project 'README.md'), "# Teste`n", $utf8)

# A missing Git identity must not stop the session; it is only used for this throwaway commit.
$identity = @()
if (-not (git -C $Project config user.email 2>$null)) {
  $identity = @('-c', 'user.name=Validacao Claudio', '-c', 'user.email=validacao@example.invalid')
}
git -C $Project init -q
if ($LASTEXITCODE -ne 0) { throw 'git init falhou.' }
git -C $Project add .
git @identity -C $Project commit -q -m 'base'
if ($LASTEXITCODE -ne 0) { throw 'O commit inicial falhou.' }

New-Item -ItemType Directory -Path $Data | Out-Null

Write-Host ''
Write-Host 'Pronto para validar.' -ForegroundColor Green
Write-Host "  Projeto de teste: $Project"
Write-Host "  Dados isolados:   $Data"
Write-Host ''
Write-Host 'Na sessao:'
Write-Host '  1. Anote o gasto atual no painel de uso de cada provedor (para o passo 7).'
Write-Host '  2. Ajustes -> Provedores: cole as chaves de novo (os dados estao isolados).'
Write-Host "  3. Abra a pasta $Project como projeto, com o modo Manual."
Write-Host '  4. Siga docs\validacao-com-apis-reais.md, com modelos baratos.'
Write-Host ''
Write-Host 'Depois de fechar o app, gere o relatorio (sem texto de conversa nem chaves):'
Write-Host "  node scripts\validation-report.mjs `"$Data`""
Write-Host ''

if ($NoStart) { return }

Push-Location $repo
try {
  # The roteiro validates the current code: build it, then run the compiled app.
  npm run build
  if ($LASTEXITCODE -ne 0) { throw 'O build falhou.' }
  $env:CLAUDIO_DATA_DIR = $Data
  npm start
} finally {
  Remove-Item Env:CLAUDIO_DATA_DIR -ErrorAction SilentlyContinue
  Pop-Location
}
