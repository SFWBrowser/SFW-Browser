# Installs SFW Browser on Windows 10 or 11 (x64), or puts the newest version over an older one. In PowerShell:
#   irm https://sfwbrowser.vercel.app/install.ps1 | iex
# The installer comes from the project's GitHub releases and is checked against the release's SHA256SUMS.txt.
# It installs for you only, so Windows asks for no administrator. $env:SFWB_OPEN = '0' doesn't open it at the end.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'   # Windows PowerShell's progress bar makes downloads many times slower
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  if (-not [Environment]::Is64BitOperatingSystem) { throw 'SFW Browser needs 64-bit Windows.' }
  $releases = 'https://github.com/SFWBrowser/SFW-Browser/releases'
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('sfwb-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory $tmp | Out-Null
  try {
    Invoke-WebRequest -UseBasicParsing "$releases/latest/download/SHA256SUMS.txt" -OutFile "$tmp\sums.txt"
    $found = Select-String -Path "$tmp\sums.txt" -Pattern '^([0-9a-f]{64}) [ *](SFW-Browser-Setup-(\d+\.\d+\.\d+)\.exe)$' | Select-Object -First 1
    if (-not $found) { throw 'The newest release has no file for Windows.' }
    $sum, $name, $version = $found.Matches[0].Groups[1..3].Value
    Write-Host "Downloading SFW Browser $version (about 120 MB)"
    Invoke-WebRequest -UseBasicParsing "$releases/download/v$version/$name" -OutFile "$tmp\$name"
    if ((Get-FileHash "$tmp\$name" -Algorithm SHA256).Hash -ne $sum) { throw 'The download is damaged (its checksum is wrong). Nothing was installed.' }
    Write-Host 'Installing'
    $p = Start-Process "$tmp\$name" -ArgumentList '/S', '/currentuser' -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "The installer ended with code $($p.ExitCode)." }
    $app = Join-Path ([Environment]::GetFolderPath('Programs')) 'SFW Browser.lnk'
    if (-not (Test-Path $app)) { throw 'The installer ended without installing.' }
    Write-Host 'SFW Browser is installed. You will find it in the Start menu.'
    if ($env:SFWB_OPEN -ne '0') { Start-Process $app }
  } finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
}
