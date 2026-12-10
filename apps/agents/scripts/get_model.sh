#!/bin/bash
# Downloads the vision model (Qwen3-VL-2B, about 1.6 GB) into apps/agents/models.
# Run it again to resume a download that stopped. Task T12.
set -euo pipefail

cd "$(dirname "$0")/.."
mkdir -p models
URL=https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF/resolve/main

is_complete() {
    [ -f "$1" ] && echo "$2  $1" | shasum -a 256 --check --status
}

download() {
    local file=$1 sha256=$2
    local partial="models/partial-$file"

    if is_complete "models/$file" "$sha256"; then
        echo "$file: already here"
        return
    fi
    if ! is_complete "$partial" "$sha256"; then
        echo "$file: downloading"
        curl --fail --location --continue-at - --output "$partial" "$URL/$file"
    fi
    if ! is_complete "$partial" "$sha256"; then
        rm "$partial"
        echo "$file: the download is damaged, please run this again" >&2
        exit 1
    fi
    mv "$partial" "models/$file"
    echo "$file: ok"
}

# The model, then the part that turns a photo into something the model can read.
download Qwen3VL-2B-Instruct-Q4_K_M.gguf 089d75c52f4b7ffc56ba998ffc50aae89fcafc755f9e7208aacca281dca6c2ae
download mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf f9a68fabba69c3b81e153367b2c7521030b0fa8bb0de400c9599c8e6725f9c82
