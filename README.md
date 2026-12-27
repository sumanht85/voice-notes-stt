# Voice Notes STT

Self-hosted multilingual dictation and audio transcription. A single FastAPI process loads Faster-Whisper through CTranslate2, runs Silero voice detection and serves the microphone page. Speech stays on the configured server. No external transcription account, Node.js runtime or separate inference service is required.

| Endpoint | Purpose |
| --- | --- |
| / | Microphone interface with editable language choice and automatic detection |
| /v1/live | WebSocket with provisional and final text |
| POST /v1/transcriptions | Raw file upload with optional X-Language header |
| /docs and /openapi.json | Swagger UI and machine-readable HTTP contract |
| /livez and /readyz | Process and model startup checks |

## Minikube on Windows

Use Docker Desktop with Linux containers, Minikube, kubectl and PowerShell. From this project directory run

    minikube start -p minikube
    ./local.ps1
    ./copy-token.ps1
    kubectl --context minikube -n voice-notes-stt port-forward service/speech-api 18081:8080 --address 127.0.0.1

Open [Voice Notes](http://127.0.0.1:18081). Paste the local token, clear the clipboard, choose your spoken language or Auto-detect and click Start microphone. Allow microphone access on a trusted origin. Click Stop to finalize the last phrase.

If the tunnel is already running, skip the last command. A port-forward is tied to one pod. Restart it after a rollout or a cluster restart. The script reuses the speech-auth Kubernetes Secret. Anyone with that token can access this instance. Never post it in a ticket or commit it.

## Docker Compose

Set STT_TOKEN to a random 32–128 character base64url value. In PowerShell use

    $env:STT_TOKEN = (python -c "import secrets; print(secrets.token_urlsafe(32))")
    docker compose up --build -d
    $env:STT_TOKEN | Set-Clipboard

Open http://127.0.0.1:8080. The build downloads the pinned Tiny and Small model revisions from Hugging Face. The finished image runs inference offline. The interactive Swagger page uses CDN assets, so use /openapi.json on isolated networks.

## Using the service

For the Minikube tunnel, submit raw audio from PowerShell with a token already in STT_TOKEN.

    Invoke-RestMethod -Method Post -Uri http://127.0.0.1:18081/v1/transcriptions -Headers @{Authorization="Bearer $env:STT_TOKEN"; "X-Language"="en"} -ContentType audio/wav -InFile sample.wav

Remove X-Language for automatic detection. Other examples include hi, te, ta and es. Response fields are text, language, model and request_id. Accepted MIME types are audio/wav, audio/mpeg, audio/mp4, audio/ogg, audio/webm and audio/flac. The file limit is 24 MB and five decoded minutes. Use shorter files on slower hardware.

### Live protocol

1. Open a WebSocket at /v1/live. Use wss over HTTPS. Browsers must have the same origin. Send a JSON object such as `{"token":"YOUR_TOKEN","language":"en"}` within five seconds. Omit language for detection.
2. Wait for a JSON message with type ready. Stream 16 kHz mono signed little-endian PCM16. The page sends 800 samples per binary frame, every 50 ms. Maximum frame size is 3,200 bytes.
3. Replace the current draft with each partial message's text. Append final text once and clear the draft. Send the text frame `stop` and wait for done before closing.
4. Handle disconnects and overload explicitly. The server retains no session state after disconnection.

Tiny revisits the current utterance roughly every 600 ms when capacity allows. Silero checks for speech about every 200 ms. A pause of about half a second or an eight-second maximum triggers a final pass. This is rolling recognition. Early drafts can change, and hard cuts can split words. For best results on short clips set a known language. File uploads use the larger Small model.

## Development and deployment

Run `docker build --target test .` for pytest without downloading model weights. Run `docker build -t speech-api:0.2.0 .` for the CPU image. See [operations and benchmarks](OPERATIONS.md) for the GPU build, OpenShift, rollback, resource limits and local performance measurements.

## License

The original code is available under the [MIT License](LICENSE). Review the terms for [Faster-Whisper](https://github.com/SYSTRAN/faster-whisper), [Tiny](https://huggingface.co/Systran/faster-whisper-tiny), [Small](https://huggingface.co/Systran/faster-whisper-small) and other third-party components separately.
