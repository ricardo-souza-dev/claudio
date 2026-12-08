# Called only by the Windows release workflow, after the draft has its three verified files and
# only when the person started the workflow by hand and chose to publish.
# PUBLISH_MODE: 'pre-lancamento' (outside the updater channel) or 'versao-normal'.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (Test-Path variable:PSNativeCommandUseErrorActionPreference) { $PSNativeCommandUseErrorActionPreference = $false }

$tag = $env:RELEASE_TAG
$repository = $env:GITHUB_REPOSITORY
$mode = $env:PUBLISH_MODE
if ($tag -notmatch '^v(\d+\.\d+\.\d+)$' -or $repository -notmatch '^[\w.-]+/[\w.-]+$') { throw 'Tag ou repositorio de release invalido.' }
if ($mode -ne 'pre-lancamento' -and $mode -ne 'versao-normal') { throw "Destino invalido: $mode" }
$version = $tag.Substring(1)
$prerelease = ($mode -eq 'pre-lancamento')

# Exactly one draft with this tag, holding exactly the three expected files. Anything else stops here.
$releases = @()
$page = 1
do {
    $json = & gh api "repos/$repository/releases?per_page=100&page=$page"
    if ($LASTEXITCODE -ne 0) { throw "Falha ao consultar as releases (pagina $page)." }
    # Assign first, then enumerate: some PowerShell versions emit the whole array as one object.
    $parsed = ConvertFrom-Json -InputObject ($json -join "`n")
    $batch = @($parsed)
    $releases += @($batch | Where-Object { $null -ne $_ -and $_.tag_name -eq $tag })
    $page++
} while ($batch.Count -eq 100)
if ($releases.Count -ne 1) { throw "Esperava um unico rascunho para $tag, mas ha $($releases.Count) releases." }
$release = $releases[0]
if (!$release.draft -or $release.prerelease) { throw "A release $tag ja nao e um rascunho: nada foi alterado." }
$installer = "Claudio-Setup-$version-x64.exe"
foreach ($name in @($installer, "$installer.blockmap", 'latest.yml')) {
    $asset = @($release.assets | Where-Object { $_.name -eq $name })
    if ($asset.Count -ne 1 -or $asset[0].size -le 0) { throw "Arquivo ausente ou vazio no rascunho: $name" }
}

# Notes written by GitHub from the changes since the previous release.
$notesJson = & gh api "repos/$repository/releases/generate-notes" --method POST -f "tag_name=$tag"
if ($LASTEXITCODE -ne 0) { throw 'Falha ao gerar as notas da release.' }
$notes = ConvertFrom-Json -InputObject ($notesJson -join "`n")
$kind = if ($prerelease) { 'Pre-lancamento: fora do canal de atualizacao, para testes.' } else { 'Versao normal.' }
$body = "$kind Instalador para Windows x64, sem assinatura de codigo: o Windows pode mostrar um aviso.`n`n$($notes.body)"

$payload = ConvertTo-Json -Compress -InputObject @{ draft = $false; prerelease = $prerelease; name = $version; body = $body }
$result = $payload | & gh api "repos/$repository/releases/$($release.id)" --method PATCH --input -
if ($LASTEXITCODE -ne 0) { throw 'Falha ao publicar a release. Confira no GitHub antes de tentar novamente.' }
$published = ConvertFrom-Json -InputObject ($result -join "`n")
if ($published.draft -or $published.prerelease -ne $prerelease) { throw 'A release nao ficou no estado pedido. Confira no GitHub.' }
Write-Host "Release $tag publicada como $mode."
