# install.ps1 — tambahkan folder proyek ini ke PATH pengguna agar `rp` bisa
# dipanggil dari terminal mana pun. Tidak perlu Administrator.
#
#   pwsh -File .\install.ps1        (atau: powershell -ExecutionPolicy Bypass -File .\install.ps1)
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$cur = [Environment]::GetEnvironmentVariable('Path', 'User')
if ($null -eq $cur) { $cur = '' }
$entries = $cur -split ';' | Where-Object { $_ }
if ($entries -contains $dir) {
    Write-Host "Sudah ada di PATH pengguna: $dir"
} else {
    $new = (($entries + $dir) -join ';')
    [Environment]::SetEnvironmentVariable('Path', $new, 'User')
    Write-Host "Ditambahkan ke PATH pengguna: $dir"
}
Write-Host "Tutup dan buka lagi terminal Anda, lalu jalankan: rp doctor"
