# Speech-to-text service and rollout plan

The caller sends one completed recording to a Node.js 24 gateway. It checks the bearer token, process limits, media type, size and file signature, then submits multipart audio to one configured engine. It returns text in the source language. There is no automatic cloud fallback. This version targets short clips from trusted clients. The separate /v1/live WebSocket handles microphone input in local mode.

## Local quickstart

Use Docker Desktop with Linux containers and Node 24 for the test command. In PowerShell in this directory run

    $env:STT_TOKEN = node -p "require('crypto').randomBytes(32).toString('hex')"
    docker compose up --build -d --wait
    curl.exe -H "Authorization: Bearer $env:STT_TOKEN" -H "Content-Type: audio/wav" --data-binary "@sample.wav" http://127.0.0.1:8080/v1/transcriptions

Supply your own sample.wav. Initial startup downloads images and multilingual Whisper small weights. The model cache persists across docker compose down. Speaches runs on CPU on the Compose network with no published model port. Only the gateway binds to host loopback. No OpenAI key is needed. For isolated deployments provision weights first, restrict egress and verify cold starts with the network blocked.

## Managed alternative

Stop Compose to free port 8080. Run npm ci. Keep STT_TOKEN set and inject OPENAI_API_KEY separately through your secret manager. Run in PowerShell

    $env:PROVIDER = "openai"
    node server.mjs

Use the same curl request. Managed mode sends the recording to OpenAI for gpt-transcribe. Confirm data handling terms and budget before enabling. Compose explicitly selects local mode.

## HTTP contract

POST /v1/transcriptions takes raw binary audio, one recording per request, no multipart wrapper. Accepted Content-Type values are audio/wav, audio/mpeg (MP3), audio/mp4 (M4A), audio/webm, audio/ogg and audio/flac. Limit 24,000,000 bytes. Signature checks are preliminary. The engine validates decoding. A byte limit alone does not bound recording duration.

    {"text":"See you tomorrow.","model":"Systran/faster-whisper-small","request_id":"example-id"}

Errors use {"error":{"code":"invalid_audio"},"request_id":"example-id"}. Match X-Request-Id with gateway logs. Fix 400/401/404/405/413/415/422 before retrying. Respect Retry-After for 429 and busy 503. For 502/503/504 use bounded backoff with jitter only if duplicate processing and billing are acceptable. No idempotency guarantee. Very large uploads can see a closed connection before reading 413.

GET /livez checks gateway liveness. GET /readyz checks drain state and local engine HTTP health. Neither runs inference. Monitor the model separately. Gateway logs for admitted requests contain IDs, byte counts, elapsed milliseconds and status codes. It buffers audio in memory and writes no audio or transcript files. Audit engine and proxy logs separately.

## Release plan

1. Establish acceptance targets with product owners. Collect consented, manually transcribed samples for each language, accent, noise level and clip length. Include silence, names and numbers. Keep a held-out set.
2. Run npm ci and node --test. Run real end-to-end uploads including malformed audio, silence and concurrent requests. Measure word or character error rate, critical term accuracy, p95 latency by duration, peak RAM and cost per audio hour. Include idle compute and maintenance for local inference. Compare managed mode only on approved samples. Choose the least expensive option meeting quality, privacy and latency targets.
3. Harden deployment. Pin tested container digests and model revisions, scan images, isolate the inference network and set CPU and memory limits. Put TLS, identity checks, per-client quotas and a matching upload cap at ingress. Keep the shared token server-side and rotate it. For untrusted uploads add sandboxed media inspection and enforce decoded duration before inference. Review retention, access and logging across all components.
4. Load test the default four concurrent requests and 30 starts per minute per process. Tune capacity to hardware and use shared quotas across replicas. Allow for multiple in-memory copies per upload. Gateway upload timeout is approximately 30 seconds and inference timeout is 90 seconds. Set ingress deadlines accordingly. Use a queue, encrypted expiring storage and job IDs for longer files.
5. Canary a small traffic share. Alert on latency, failures, saturation, memory and spend. Run a synthetic known-phrase probe. Roll back to the last tested image and model pair on regression. Confirm shutdown drains before replacing replicas.

## References

[Speaches installation](https://speaches.ai/installation/) · [Transcription API](https://speaches.ai/usage/speech-to-text/) · [Configuration](https://speaches.ai/configuration/) · [OpenAI speech guide](https://developers.openai.com/api/docs/guides/speech-to-text)

