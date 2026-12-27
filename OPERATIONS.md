# Operating Voice Notes STT 0.2.0

## Migration from 0.1.0

The browser, local token, service name and main endpoints remain the same. FastAPI now owns both models. There is no Speaches dependency or hosted fallback. Deploy the CPU manifest into the existing namespace. Verify the version at /openapi.json, exercise the microphone and a real file, then retire only the former speech Deployment, speech Service and speech-private NetworkPolicy. The speech-api Deployment, speech-api Service and speech-auth Secret remain.

Rollback requires the 0.1.0 manifests and gateway image, including the separate model deployment. A deployment rollback alone will not recreate it. Check out the old tag in a separate worktree, run its local.ps1 and restart the tunnel. Preserve the Secret. For shared environments use immutable image digests, staged traffic and your normal release process.

## Local benchmark

Two sequential Edge runs per build on the same Minikube cluster, with an English language hint and a synthetic two-sentence microphone recording. Times start at the first binary audio frame and include capture buffering. Both final transcripts preserved the words in the sample.

| Local build | First draft, run 1 | First draft, run 2 | Last final, run 1 | Last final, run 2 |
| --- | ---: | ---: | ---: | ---: |
| 0.1.0 Node.js and Speaches | 2.555 s | 1.908 s | 8.738 s | 8.607 s |
| 0.2.0 Python and direct inference | 0.964 s | 0.946 s | 7.368 s | 8.178 s |

These are smoke tests. The service also changed its draft interval, decoding settings, voice detection and startup warm-up. This comparison cannot isolate the effect of Python. Early drafts sometimes contained incorrect words. Before deployment measure first useful text, finalization delay after speech ends, word or character error rate, peak RAM and concurrent throughput across representative languages and environments. Test real microphones, background noise and code switching with consent.

## Configuration and capacity

Use one Uvicorn worker per container. Extra processes duplicate weights. CPU defaults are STT_DEVICE=cpu, STT_COMPUTE=int8, STT_THREADS=4 and STT_MODELS=models. The image embeds pinned model revisions and sets HF_HUB_OFFLINE=1. The CPU deployment requests 500m CPU and 768 MiB memory and limits the pod to 4 CPUs and 3 GiB. These are starting values.

Each process supports two live sessions and two admitted uploads with separate single-worker inference queues for streaming and files. HTTP admission allows 30 uploads per rolling minute. Uploads have a 30-second transfer timeout and a 90-second inference deadline. A native inference call may continue until it exits even after timeout. Live sessions expire after 30 minutes or 30 seconds of input inactivity. Keep sending silence while listening. Overload closes the socket with 1013. Invalid frames and authentication use 1008.

Handle 401 by checking credentials, 400/413/415/422 by checking input and 429/503 with bounded backoff. For 504 reduce recording length or increase compute. Health probes cover process startup and model initialization. Use a synthetic speech probe to detect quality or latency regressions.

## GPU option

Build the CPU image first, then run

    docker build -f Dockerfile.gpu -t speech-api:0.2.0-gpu .
    kubectl kustomize deploy/gpu

The GPU Dockerfile adds CUDA 12 cuBLAS and cuDNN 9 runtime libraries. Use compatible NVIDIA host drivers and the NVIDIA container runtime or Kubernetes device plugin. Publish the GPU image to a reachable registry and update the image reference before applying. The overlay requests one GPU. Check available VRAM and compatibility before enabling FP16. No GPU hardware validation was performed.

## OpenShift

1. Build, scan and mirror the image to the approved internal registry. Replace the placeholder image in deploy/openshift/kustomization.yaml. Verify redistribution terms for bundled weights. Supply the speech-auth Secret with key token via the organization's secret manager.
2. Render with kubectl kustomize deploy/openshift. Validate with oc apply --dry-run=server -k deploy/openshift -n YOUR_PROJECT and apply after review. The arbitrary UID container smoke test ran offline with group 0, a read-only root filesystem and writable /tmp. Test the actual security context constraints, quotas and registry access in the target project.
3. Start with oc port-forward service/speech-api 18081:8080 -n YOUR_PROJECT. For broader access use an authenticated TLS route with WebSocket support, preserved Host and Origin, deliberate timeouts and ingress limits. Replace shared browser tokens with per-user authentication and apply shared quotas before multi-user use.
4. Restrict network access, disable unnecessary public docs, audit retention and keep raw audio, transcript contents and tokens out of logs. Media decoding runs in the API process. Isolate decoding and review codec security before accepting untrusted public uploads. Track errors and latency at ingress and monitor pod resources. Test restarts and rolling updates with active sessions.
