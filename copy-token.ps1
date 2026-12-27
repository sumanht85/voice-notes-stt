$encoded = kubectl --context minikube -n voice-notes-stt get secret speech-auth -o jsonpath='{.data.token}'
if (!$encoded) {throw 'Local speech-auth secret unavailable'}
[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded)) | Set-Clipboard
Write-Host 'Local token copied. Paste into Voice Notes, then clear your clipboard.'

