$ErrorActionPreference='Stop'
function Invoke-LocalKubectl {
  & kubectl --context minikube -n voice-notes-stt @args
  if ($LASTEXITCODE) {throw "kubectl failed"}
}
Push-Location $PSScriptRoot
try {
  if (!(Invoke-LocalKubectl get namespace voice-notes-stt --ignore-not-found -o name)) { Invoke-LocalKubectl create namespace voice-notes-stt }

  minikube -p minikube image build -t speech-api:0.2.0 .
  if ($LASTEXITCODE) {throw 'Image build failed'}
  if (!(Invoke-LocalKubectl get secret speech-auth --ignore-not-found -o name)) {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $token = [BitConverter]::ToString($bytes).Replace('-', '')
    @{apiVersion='v1';kind='Secret';metadata=@{name='speech-auth'};stringData=@{token=$token}} |
      ConvertTo-Json | kubectl --context minikube -n voice-notes-stt create -f -
    if ($LASTEXITCODE) {throw 'Secret creation failed'}
  }
  Invoke-LocalKubectl apply -k deploy/base
  Invoke-LocalKubectl rollout restart deployment/speech-api
  Invoke-LocalKubectl rollout status deployment/speech-api --timeout=3m
} finally { Pop-Location }


