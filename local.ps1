$ErrorActionPreference='Stop'
function Invoke-LocalKubectl {
  & kubectl --context minikube -n voice-notes-stt @args
  if ($LASTEXITCODE) {throw "kubectl failed"}
}
Push-Location $PSScriptRoot
try {
  if (!(Invoke-LocalKubectl get namespace voice-notes-stt --ignore-not-found -o name)) { Invoke-LocalKubectl create namespace voice-notes-stt }

  minikube -p minikube image build -t speech-api:local .
  if ($LASTEXITCODE) {throw 'Image build failed'}
  if (!(Invoke-LocalKubectl get secret speech-auth --ignore-not-found -o name)) {
    $token = node -p "require('crypto').randomBytes(32).toString('hex')"
    if (!$token) {throw 'Install Node 24'}
    @{apiVersion='v1';kind='Secret';metadata=@{name='speech-auth'};stringData=@{token=$token}} |
      ConvertTo-Json | kubectl --context minikube -n voice-notes-stt create -f -
    if ($LASTEXITCODE) {throw 'Secret creation failed'}
  }
  Invoke-LocalKubectl apply -k deploy/base
  Invoke-LocalKubectl rollout restart deployment/speech-api
  Invoke-LocalKubectl rollout status deployment/speech --timeout=20m
  Invoke-LocalKubectl rollout status deployment/speech-api --timeout=3m
} finally { Pop-Location }


