#!/bin/bash
# Starts the vision model on http://127.0.0.1:8080. Stop it with Ctrl+C. Task T12.
set -euo pipefail

cd "$(dirname "$0")/.."
MODEL=models/Qwen3VL-2B-Instruct-Q4_K_M.gguf
EYES=models/mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf

if ! command -v llama-server > /dev/null; then
    echo "llama.cpp is missing. Install it with: brew install llama.cpp" >&2
    exit 1
fi
if [ ! -f "$MODEL" ] || [ ! -f "$EYES" ]; then
    echo "The model is missing. Download it with: scripts/get_model.sh" >&2
    exit 1
fi

# Every layer on the GPU for speed. The rest saves memory, for a Mac with 8 GB: one photo at a
# time, a short context, and no prompt cache (it could grow to 8 GB).
exec llama-server \
    --model "$MODEL" \
    --mmproj "$EYES" \
    --host 127.0.0.1 \
    --port 8080 \
    --n-gpu-layers 99 \
    --ctx-size 2048 \
    --parallel 1 \
    --cache-ram 0 \
    --no-ui
