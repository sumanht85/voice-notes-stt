# Voice Notes STT

Multilingual speech recognition for microphone dictation and audio uploads. A Node.js 24 gateway serves the browser and calls a private Speaches container running Faster-Whisper Small on CPU. The default deployment uses no hosted transcription service or cloud API key.

## Run on Minikube

Install Docker Desktop with Linux containers, Minikube, kubectl, PowerShell and Node 24. From this folder run

    minikube start -p minikube
    ./local.ps1
    ./copy-token.ps1
    kubectl --context minikube -n voice-notes-stt port-forward service/speech-api 18081:8080 --address 127.0.0.1

Open http://127.0.0.1:18081, paste the token, clear your clipboard and select Start microphone. Allow microphone access only on a trusted origin. If the tunnel is already running, just copy the token. To stop a foreground tunnel press Ctrl+C. Re-run local.ps1 after source changes. The script reuses the local Secret.

The first install pulls container images and a pinned model snapshot from Hugging Face. The model pod uses emptyDir and downloads the weights again on replacement. Provision an approved model mirror or persistent cache before running in disconnected networks.

## How speech reaches the page

An AudioWorklet captures mono PCM. It sends independent WAV clips after a quiet pause from three seconds onward, with a hard cut at six seconds. Stop flushes the last voiced clip. Results appear in order as each HTTP request completes. A maximum of four pending clips bounds memory. If the model falls behind the page stops and warns of omitted audio.

Expect phrase-level delay. Hard cuts can split words. Quiet voices may be missed. Select a language for short clips where auto-detection is unreliable. The page offers 26 language hints plus automatic detection per clip. Evaluate mixed-language speech separately. This is segmented near-real-time transcription without partial word updates or speaker identification.

For file uploads send raw bytes to POST /v1/transcriptions. Optionally pass X-Language with a supported two-letter language code such as hi, te, es or en. Omit it for automatic detection. See [API and operations](OPERATIONS.md) for Docker Compose, limits, errors and rollout planning.

## OpenShift deployment

1. Build the Dockerfile and publish to your approved registry. Edit deploy/openshift/kustomization.yaml to reference that image. Mirror the model container and weights if required.
2. Choose an isolated project. Provision speech-auth with key token from your secret manager (32 to 128 random base64url characters). Never commit credentials.
3. Render with kubectl kustomize deploy/openshift and validate with oc apply --dry-run=server -k deploy/openshift -n YOUR_PROJECT. Then apply the same command without --dry-run=server.
4. Verify arbitrary UID compatibility and writable /cache under your restricted security policy. The overlay removes fixed UIDs. Verify network policy enforcement, pod resource quotas and model startup. Test with oc port-forward service/speech-api 18081:8080 -n YOUR_PROJECT.
5. For shared access put corporate authentication and TLS in front of the gateway. Never expose the internal speech service. Replace the browser's shared token with per-user sessions and shared quota enforcement before multi-user rollout. A remote browser requires HTTPS for microphone access.

## Development

Run node --test with Node 24. The suite uses simulated engine responses and checks capture framing, language forwarding, authentication, overload handling and timeouts. For a live smoke test speak a known phrase and verify both automatic and fixed-language output, including the last words after pressing Stop. Use synthetic audio for bug reports. Keep recordings and transcripts out of issues and logs.

[Speaches](https://speaches.ai/) and the [model weights](https://huggingface.co/Systran/faster-whisper-small) are external dependencies governed by their own terms.
