param([string]$OutputPath)
$ErrorActionPreference = 'Stop'
$desktopRoot = Split-Path $PSScriptRoot -Parent
$outputRoot = if ($OutputPath) { [IO.Path]::GetFullPath($OutputPath) } else { Join-Path $desktopRoot 'native-bin/desktop' }
New-Item -ItemType Directory -Force -Path $outputRoot | Out-Null
$frameworkRoot = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319'
$references = @('System.dll', 'System.Core.dll', 'Microsoft.CSharp.dll', 'System.Web.Extensions.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'Accessibility.dll')
$references += @('UIAutomationClient.dll', 'UIAutomationTypes.dll', 'WindowsBase.dll') | ForEach-Object { Join-Path $frameworkRoot "WPF/$_" }
$compilerArgs = @('/nologo', '/target:exe', '/platform:x64', '/optimize+', '/out:EngramDesktop.exe')
$compilerArgs += $references | ForEach-Object { "/reference:$_" }
$compilerArgs += (Get-ChildItem (Join-Path $desktopRoot 'native/desktop') -Filter '*.cs').FullName
$compiler = Join-Path $frameworkRoot 'csc.exe'
Push-Location $outputRoot
try { & $compiler @compilerArgs }
finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw 'Desktop helper compilation failed' }
$ProgressPreference = 'SilentlyContinue'
$speech = (Get-Content -Raw (Join-Path $desktopRoot 'src/main/speech-model.json') | ConvertFrom-Json).runtime
$runtimeRoot = Join-Path $desktopRoot 'native-bin/speech-runtime'
New-Item -ItemType Directory -Force -Path $runtimeRoot | Out-Null
$archive = Join-Path $runtimeRoot 'sherpa-onnx.tar.bz2'
if (-not (Test-Path $archive) -or (Get-FileHash $archive -Algorithm SHA256).Hash -ne $speech.sha256) {
  Invoke-WebRequest -UseBasicParsing -Uri $speech.url -OutFile "$archive.part"
  if ((Get-FileHash "$archive.part" -Algorithm SHA256).Hash -ne $speech.sha256) { Remove-Item "$archive.part"; throw 'Speech runtime download is damaged' }
  Move-Item -Force "$archive.part" $archive
}
& (Join-Path $env:WINDIR 'System32/tar.exe') -xjf $archive -C $runtimeRoot
if ($LASTEXITCODE -ne 0) { throw 'Speech runtime extraction failed' }
Get-ChildItem $runtimeRoot -Recurse -Include 'sherpa-onnx-c-api.dll', 'onnxruntime.dll', 'onnxruntime_providers_shared.dll' | Copy-Item -Destination $outputRoot
@('msvcp140.dll', 'msvcp140_1.dll', 'vcruntime140.dll', 'vcruntime140_1.dll') | ForEach-Object { Copy-Item (Join-Path $env:WINDIR "System32/$_") $outputRoot }
