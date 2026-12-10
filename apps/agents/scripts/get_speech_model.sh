#!/bin/bash
# Downloads the speech model (Whisper small, 484 MB) into apps/agents/models.
# Run it again to resume a download that stopped.
set -euo pipefail

cd "$(dirname "$0")/.."
FOLDER=models/faster-whisper-small
URL=https://huggingface.co/Systran/faster-whisper-small/resolve/main
SHA256=3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671

is_complete() {
    [ -f "$1" ] && echo "$SHA256  $1" | shasum -a 256 --check --status
}

mkdir -p "$FOLDER"
for file in config.json tokenizer.json vocabulary.txt; do
    curl --fail --silent --show-error --location --output "$FOLDER/$file" "$URL/$file"
done

if is_complete "$FOLDER/model.bin"; then
    echo "model.bin: already here"
    exit
fi
curl --fail --location --continue-at - --output "$FOLDER/model.part" "$URL/model.bin"
if ! is_complete "$FOLDER/model.part"; then
    rm "$FOLDER/model.part"
    echo "model.bin: the download is damaged, please run this again" >&2
    exit 1
fi
mv "$FOLDER/model.part" "$FOLDER/model.bin"
echo "model.bin: ok"
