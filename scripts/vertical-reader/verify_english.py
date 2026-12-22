#!/usr/bin/env python3
"""Offline ASR audit of newly rendered sentence clips; resumes by audio hash."""
import argparse
from difflib import SequenceMatcher
import hashlib
import json
import os
from pathlib import Path
import re
import time

ROOT = Path(__file__).resolve().parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('plans', type=Path)
    parser.add_argument('--model', type=Path, required=True)
    args = parser.parse_args()
    for key, value in [('HF_HOME', 'hf-cache'), ('XDG_CACHE_HOME', 'cache'),
                       ('TIKTOKEN_CACHE_DIR', 'token-cache'), ('TMPDIR', 'tmp')]:
        os.environ[key] = str(args.model.parent / value)
    os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1', HF_HUB_DISABLE_IMPLICIT_TOKEN='1')
    import mlx_whisper
    import mlx.core as mx
    mx.set_cache_limit(256 * 1024 * 1024)
    report = args.plans.parent / 'asr.jsonl'
    done = {row['sha256']: row for line in report.read_text().splitlines() for row in [json.loads(line)]} if report.exists() else {}
    records = []
    for path in sorted(args.plans.glob('ch0*.json')):
        plan = json.loads(path.read_text())
        story = json.loads((ROOT / 'content/stories' / plan['story'] / 'story.en.json').read_text())
        for cue in plan['new_audio'].values():
            text = cue['text']
            for word, spoken in story.get('ttsAliases', {}).items():
                text = re.sub(r'(?<!\w)' + re.escape(word) + r'(?!\w)', lambda _: spoken, text)
            records.append({'file': f'content/stories/{plan["story"]}/{cue["file"]}', 'expected': text})
    tokens = lambda text: re.findall(r'[a-z0-9]+', text.casefold().replace('’', "'"))
    pending = records[:]
    while pending:
        progressed = False
        for row in pending[:]:
            path = ROOT / row['file']
            if not path.exists():
                continue
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            if digest not in done:
                result = mlx_whisper.transcribe(str(path), path_or_hf_repo=str(args.model), language='en',
                    initial_prompt=None, condition_on_previous_text=False, verbose=None, temperature=0)
                transcript = result['text'].strip()
                expected, heard = tokens(row['expected']), tokens(transcript)
                matcher = SequenceMatcher(None, expected, heard, autojunk=False)
                coverage = sum(match.size for match in matcher.get_matching_blocks()) / max(1, len(expected))
                entry = {**row, 'sha256': digest, 'transcript': transcript, 'coverage': round(coverage, 3),
                         'different': expected != heard}
                with report.open('a') as output:
                    output.write(json.dumps(entry, ensure_ascii=False) + '\n')
                done[digest] = entry
                mx.clear_cache()
            pending.remove(row)
            progressed = True
            if (len(records) - len(pending)) % 25 == 0:
                print(f'ASR {len(records)-len(pending)}/{len(records)}', flush=True)
        if not progressed:
            time.sleep(3)
    print(f'ASR complete: {len(records)} files, {len(done)} unique recordings', flush=True)


if __name__ == '__main__':
    main()
