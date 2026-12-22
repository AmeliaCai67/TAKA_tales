#!/usr/bin/env python3
"""Render only missing English sentence recordings via the local configured TTS.

Resumable, two workers, immutable existing recordings. Publish the lossless page
data only after every planned audio file exists and passes decoding checks.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import time
from urllib.parse import urlencode
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'packages/tts-pipeline'))
from tts_pipeline.segments import apply_aliases
from tts_pipeline.render import seg_hash
from tts_pipeline.voices_en import voices_for_story_en
from tts_pipeline.speech_validation import duration_limit


def render(story_id, cue, endpoint):
    folder = ROOT / 'content/stories' / story_id
    story = json.loads((folder / 'story.en.json').read_text())
    text = apply_aliases(cue['text'], story.get('ttsAliases', {}))
    target = folder / cue['file']
    if not target.exists():
        target.parent.mkdir(parents=True, exist_ok=True)
        query = urlencode({'text': text, 'who': cue['who'], 'lang': 'en', 'story': story_id})
        for attempt in range(3):
            try:
                with urlopen(endpoint + '?' + query, timeout=120) as response:
                    audio = response.read()
                if len(audio) < 950:
                    raise ValueError('Incomplete audio')
                pending = target.with_suffix('.part.mp3')
                pending.write_bytes(audio)
                pending.replace(target)
                break
            except Exception:
                if attempt == 2:
                    raise
                time.sleep(2)
    seconds = float(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration',
        '-of', 'default=nw=1:nk=1', str(target)], text=True))
    if not .15 <= seconds <= duration_limit(text):
        raise ValueError(f'Invalid duration {seconds}: {target}')
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(target), '-f', 'null', '-'],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    return {'story': story_id, **cue, 'spoken_text': text, 'seconds': seconds,
            'sha256': hashlib.sha256(target.read_bytes()).hexdigest(),
            'hash': seg_hash(cue['who'], text, voices_for_story_en(story_id))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('plans', type=Path)
    parser.add_argument('--endpoint', default='http://127.0.0.1:8000/api/tts')
    parser.add_argument('--publish', action='store_true')
    args = parser.parse_args()
    plans = [json.loads(path.read_text()) for path in sorted(args.plans.glob('ch0*.json'))]
    results, errors = [], []
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = {pool.submit(render, plan['story'], cue, args.endpoint): (plan['story'], cue['file'])
                for plan in plans for cue in plan['new_audio'].values()}
        for job in as_completed(jobs):
            try:
                row = job.result()
                results.append(row)
                print(f'{len(results)}/{len(jobs)} {row["story"]}/{row["file"]} {row["seconds"]:.2f}s', flush=True)
            except Exception as error:
                errors.append({'file': '/'.join(jobs[job]), 'error': str(error)})
                print(f'FAILED {jobs[job]}: {error}', flush=True)
            (args.plans.parent / 'render-report.json').write_text(json.dumps(
                {'records': results, 'errors': errors}, ensure_ascii=False, indent=2) + '\n')
    if errors:
        raise RuntimeError(f'{len(errors)} clips failed; story files were not changed')
    if not args.publish:
        return
    for plan in plans:
        folder = ROOT / 'content/stories' / plan['story']
        path = folder / 'story.en.json'
        story = json.loads(path.read_text())
        digest = hashlib.sha256(json.dumps({key: value['text'] for key, value in story['scenes'].items()},
                                          ensure_ascii=False, sort_keys=True).encode()).hexdigest()
        if digest != plan['source_sha256']:
            raise ValueError(f'Canonical text changed during render: {plan["story"]}')
        changed = any(story['scenes'][key].get('verticalPages') != pages
                      for key, pages in plan['pages'].items())
        for key, pages in plan['pages'].items():
            for page in pages:
                for part in page['stream']:
                    for cue in part['cues']:
                        if not (folder / cue['file']).is_file():
                            raise ValueError(f'Missing {cue["file"]}')
            story['scenes'][key]['verticalPages'] = pages
        if changed:
            story['version'] += 1
        path.write_text(json.dumps(story, ensure_ascii=False, indent=2) + '\n')
        state_path = folder / 'audio-en/.render-state.json'
        state = json.loads(state_path.read_text())
        for row in results:
            if row['story'] == plan['story']:
                state[row['file'].removeprefix('audio-en/')] = {
                    'hash': row['hash'], 'who': row['who'], 'text': row['spoken_text'],
                    'audio_sha256': row['sha256'], 'source': 'english-sentence-stream',
                    'voice_config': voices_for_story_en(plan['story'])[row['who']],
                }
        state_path.write_text(json.dumps(state, ensure_ascii=False, indent=2) + '\n')


if __name__ == '__main__':
    main()
