#!/usr/bin/env python3
"""Render only explicitly planned missing clips through the local TTS API.

Writes review audio under --dest; it never edits/publishes story JSON. Existing
clips are reused, so retries do not resynthesise successful work.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
from urllib.parse import urlencode
from urllib.request import Request, urlopen


def render(cue, root, endpoint, story):
    target = root / cue['file']
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        query = urlencode({'text': cue.get('synthesis_text', cue['text']),
                           'who': cue['who'], 'story': story, 'pv': '4'})
        request = Request(endpoint + '?' + query, headers={'Accept': 'audio/mpeg'})
        with urlopen(request, timeout=120) as response:
            data = response.read()
        if len(data) < 950:
            raise ValueError(f'{cue["id"]}: incomplete audio ({len(data)} bytes)')
        pending = target.with_suffix('.mp3.tmp')
        pending.write_bytes(data)
        pending.replace(target)
    duration = float(subprocess.check_output([
        'ffprobe', '-v', 'error', '-show_entries', 'format=duration',
        '-of', 'default=nw=1:nk=1', str(target)], text=True))
    if duration < .15:
        raise ValueError(f'{cue["id"]}: empty audio')
    return {**cue, 'seconds': duration, 'sha256': hashlib.sha256(target.read_bytes()).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('candidate', type=Path)
    parser.add_argument('--dest', type=Path, required=True)
    parser.add_argument('--endpoint', default='http://127.0.0.1:8000/api/tts')
    parser.add_argument('--workers', type=int, choices=(1, 2), default=2)
    args = parser.parse_args()
    candidate = json.loads(args.candidate.read_text())
    cues = candidate['missing_audio']
    results = []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        jobs = pool.map(lambda cue: render(cue, args.dest, args.endpoint, candidate['story_id']), cues)
        for result in jobs:
            results.append(result)
            print(f'{len(results)}/{len(cues)} {result["id"]} {result["seconds"]:.2f}s', flush=True)
    (args.dest / 'render-report.json').write_text(json.dumps(results, ensure_ascii=False, indent=2) + '\n')


if __name__ == '__main__':
    main()
