"""Model check: shows car photos to the local vision model and measures it.

Task T12. Start the model with scripts/start_model.sh, then, from apps/agents:
    python -m eval.model_check photo.jpg
    python -m eval.model_check --size 512 photo1.jpg photo2.jpg photo3.jpg
Use several different photos: the first one is slower, because the model is still warming up.
"""

import argparse
import base64
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from time import perf_counter

import httpx

from app.config import LLM_BASE_URL, LLM_MODEL

QUESTION = "Describe the damage on this car in one short sentence: which part, which side, how serious."
MAX_TOKENS = 128  # the longest answer we allow, the same as in the pipeline
TIMEOUT_S = 120  # long on purpose: here we measure a slow answer instead of cutting it off

def main(args: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m eval.model_check", description="Measure the vision model.")
    parser.add_argument("photos", nargs="+", type=Path)
    parser.add_argument("--size", type=int, default=768, help="longest side of the photo, in pixels")
    options = parser.parse_args(args)
    for photo in options.photos:
        if not photo.is_file():
            parser.error(f"no such photo: {photo}")

    swap_before = swap_used_mb()
    times = []
    try:
        for photo in options.photos:
            image = shrink(photo, options.size)
            start = perf_counter()
            answer, speed = ask(image)
            times.append(perf_counter() - start)
            print(f"{photo.name}: {times[-1]:.1f} s, {speed:.0f} tokens/s\n  {answer}")
    except httpx.ConnectError:
        print("The model is not running. Start it with scripts/start_model.sh", file=sys.stderr)
        return 1

    print(f"\nPhotos at {options.size} px")
    print(f"First photo: {times[0]:.1f} s")
    if len(times) > 1:
        others = times[1:]
        print(f"The others:  {sum(others) / len(others):.1f} s on average, {max(others):.1f} s at worst")
    print(f"Memory:      {model_memory_mb()} MB used by the model")
    print(f"Swap:        {swap_before} MB before, {swap_used_mb()} MB after")
    return 0

def shrink(photo: Path, size: int) -> bytes:
    """The photo as a JPEG, at most `size` pixels on its longest side."""
    with tempfile.TemporaryDirectory() as folder:
        small = Path(folder) / "small.jpg"
        command = ["sips", "-s", "format", "jpeg", "-Z", str(size), str(photo.resolve()), "--out", str(small)]
        subprocess.run(command, check=True, capture_output=True)
        return small.read_bytes()

def ask(image: bytes) -> tuple[str, float]:
    """The model's answer, and how many tokens it wrote per second."""
    url = "data:image/jpeg;base64," + base64.b64encode(image).decode()
    response = httpx.post(
        f"{LLM_BASE_URL}/chat/completions",
        json={
            "model": LLM_MODEL,
            "temperature": 0,
            "max_tokens": MAX_TOKENS,
            "messages": [{"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": url}},
                {"type": "text", "text": QUESTION},
            ]}],
        },
        timeout=TIMEOUT_S,
    )
    response.raise_for_status()
    data = response.json()
    answer = data["choices"][0]["message"]["content"].strip()
    return answer, data.get("timings", {}).get("predicted_per_second", 0)

def model_memory_mb() -> int:
    port = httpx.URL(LLM_BASE_URL).port
    pid = run("lsof", "-t", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN").split()[0]
    return int(run("ps", "-o", "rss=", "-p", pid)) // 1024

def swap_used_mb() -> int:
    used = re.search(r"used = ([\d.]+)M", run("sysctl", "vm.swapusage"))
    return round(float(used[1]))

def run(*command: str) -> str:
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout

if __name__ == "__main__":
    sys.exit(main())
