from huggingface_hub import snapshot_download

for size, revision in {
    "tiny": "d90ca5fe260221311c53c58e660288d3deb8d356",
    "small": "536b0662742c02347bc0e980a01041f333bce120",
}.items():
    snapshot_download(
        f"Systran/faster-whisper-{size}", revision=revision,
        local_dir=f"models/{size}", allow_patterns=["*.json", "*.bin", "*.txt"]
    )
