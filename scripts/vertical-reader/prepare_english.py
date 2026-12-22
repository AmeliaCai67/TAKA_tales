#!/usr/bin/env python3
"""Losslessly map English reading units to current authored audio.

No timestamps or guessed audio cuts. Reuse complete matching recordings; plan
new sentence clips only where an existing recording contains several sentences.
The legacy manifest remains the authority for speaker identity and source order.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]


def normalize(text, aliases):
    return normalized_offsets(text, aliases)[0]


def normalized_offsets(text, aliases):
    """Alias expansion retains original code-point offsets (757 -> seven five seven)."""
    pattern = re.compile(r'（[^）]*）|\([^)]*\)|' + '|'.join(
        r'(?<!\w)' + re.escape(word) + r'(?!\w)' for word in sorted(aliases, key=len, reverse=True)))
    chars, spans = [], []
    pos = 0
    def append(value, start, end=None):
        for i, char in enumerate(value):
            if char.isalnum():
                for lower in char.casefold():
                    chars.append(lower)
                    spans.append((start + i, start + i + 1) if end is None else (start, end))
    for match in pattern.finditer(text):
        append(text[pos:match.start()], pos)
        if match.group() in aliases:
            append(aliases[match.group()], match.start(), match.end())
        pos = match.end()
    append(text[pos:], pos)
    return ''.join(chars), spans


def sentence_ends(text):
    """English terminals; keep decimals, abbreviations and hesitant ellipses intact."""
    ends = []
    for match in re.finditer(r'[.!?]+[”"\')]*\s*', text):
        mark = match.group().rstrip('”"\') \n\r\t')
        at = match.start()
        if mark.startswith('..'):
            continue
        if mark == '.' and ((at and text[at-1].isdigit() and at+1 < len(text) and text[at+1].isdigit())
                            or re.search(r'\b(?:Mr|Mrs|Ms|Dr|St|Prof|[A-Z])$', text[:at])):
            continue
        if any(c.isalnum() for c in text[(ends[-1] if ends else 0):match.end()]):
            ends.append(match.end())
    if not ends or ends[-1] < len(text):
        if ends and not any(c.isalnum() for c in text[ends[-1]:]):
            ends[-1] = len(text)
        else:
            ends.append(len(text))
    return ends


def clean(text):
    text = re.sub(r'（[^）]*）|\([^)]*\)', '', text)
    return re.sub(r'["“”「」『』]', '', text).strip()


def match_sources(text, segments, aliases):
    normalized, offsets = normalized_offsets(text, aliases)
    cursor = 0
    matches = []
    for source in segments:
        spoken = normalize(source['text'], aliases)
        at = normalized.find(spoken, cursor)
        if at < 0 and source['who'] == 'narrator' and spoken.endswith('says'):
            # Old manifests read a display label `TAKA:` as `Taka says`.
            spoken = spoken[:-4]
            at = normalized.find(spoken, cursor)
        if at < 0:
            raise ValueError(f'Cannot locate {source!r} after {text[offsets[cursor][0]:]!r}')
        start, end = offsets[at][0], offsets[at + len(spoken) - 1][1]
        # Keep terminal punctuation, closing quotes and whitespace with their utterance.
        while end < len(text) and not text[end].isalnum():
            end += 1
        matches.append((start, end, source))
        cursor = at + len(spoken)
    if normalized[cursor:]:
        raise ValueError(f'Unspoken source tail: {normalized[cursor:]}')
    if matches:
        start, _, source = matches[-1]
        matches[-1] = (start, len(text), source)
    return matches


def prepare(folder, preserved=None):
    preserved = preserved or set()
    story = json.loads((folder / 'story.en.json').read_text())
    manifest = json.loads((folder / 'audio-en/manifest.json').read_text())
    aliases = story.get('ttsAliases', {})
    # Reuse exact complete utterances elsewhere in this chapter, with the same voice.
    available = {}
    for entry in manifest.values():
        for cue in entry.get('segments', []):
            available.setdefault((cue['who'], normalize(cue['text'], aliases)), cue)
    result = {'story': folder.name, 'pages': {}, 'new_audio': {}, 'reused_audio': [],
              'source_sha256': hashlib.sha256(json.dumps(
                  {key: value['text'] for key, value in story['scenes'].items()},
                  ensure_ascii=False, sort_keys=True).encode()).hexdigest()}
    for key, scene in story['scenes'].items():
        if scene.get('mechanic') or scene.get('interactions'):
            continue
        text = scene['text']
        matches = match_sources(text, manifest[key]['segments'], aliases)
        pages = result['pages'][key] = []
        cursor = 0
        intro = []
        for number, (start, end, source) in enumerate(matches):
            pid = f'en-{number+1:03}'
            raw = text[start:end]
            source_file = 'audio-en/' + source['file']
            original = {'id': f'{key}-{pid}-intro', 'kind': 'static', 'file': source_file,
                        'who': source['who'], 'text': source['text']}
            # A narrator attribution belongs to the following character's first sentence.
            if source['who'] == 'narrator' and number + 1 < len(matches) and matches[number+1][2]['who'] != 'narrator' and (
                    source['text'].rstrip().endswith(('says', 'says,', 'says:', ':'))):
                intro.append(original)
                result['reused_audio'].append(source_file)
                continue
            page = {'id': pid, 'text': text[cursor:end], 'pinyin': [None] * (end-cursor),
                    'reviewed': False, 'stream': []}
            previous = 0
            # Explicitly reviewed performances stay atomic, just like Chinese
            # bespoke/counting cues; never replace a newly approved recording.
            ends = [len(raw)] if source_file in preserved else sentence_ends(raw)
            for i, stop in enumerate(ends):
                part = raw[previous:stop]
                spoken = clean(part)
                previous = stop
                if not any(char.isalnum() for char in spoken):
                    if page['stream']:
                        page['stream'][-1]['end'] = start + stop - cursor
                    continue
                identity = (source['who'], normalize(spoken, aliases))
                # Prefer this very recording over an equivalent clip elsewhere.
                reused = source if identity[1] == normalize(source['text'], aliases) else available.get(identity)
                if reused:
                    file = 'audio-en/' + reused['file']
                    result['reused_audio'].append(file)
                else:
                    digest = hashlib.sha256(f'{source["who"]}|{spoken}'.encode()).hexdigest()[:12]
                    file = f'audio-en/stream/{source["who"]}-{digest}.mp3'
                    result['new_audio'][file] = {'file': file, 'who': source['who'], 'text': spoken}
                cue = {'id': f'{key}-{pid}-s{i+1}', 'kind': 'static', 'file': file,
                       'who': source['who'], 'text': spoken}
                page['stream'].append({'end': start + stop - cursor, 'cues': intro + [cue]})
                intro = []
            if not page['stream']:
                raise ValueError(f'No reading units: {key}/{pid}')
            pages.append(page)
            cursor = end
        if intro or ''.join(page['text'] for page in pages) != text:
            raise ValueError(f'Incomplete source coverage: {key}')
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--preserve-reviewed', type=Path, action='append', default=[])
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for folder in sorted((ROOT / 'content/stories').glob('ch0*')):
        preserved = set()
        for report in args.preserve_reviewed:
            for record in json.loads(report.read_text())['records']:
                path = ROOT / record['file']
                if path.is_relative_to(folder):
                    if hashlib.sha256(path.read_bytes()).hexdigest() != record['after_sha256']:
                        raise ValueError(f'Reviewed audio has changed: {path}')
                    preserved.add(path.relative_to(folder).as_posix())
        plan = prepare(folder, preserved)
        plan['preserved_reviewed_audio'] = sorted(preserved)
        (args.output / f'{folder.name}.json').write_text(json.dumps(plan, ensure_ascii=False, indent=2) + '\n')
        units = sum(len(page['stream']) for pages in plan['pages'].values() for page in pages)
        print(f'{folder.name}: {len(plan["pages"])} scenes, {units} units, {len(plan["reused_audio"])} reused cues, {len(plan["new_audio"])} new clips')


if __name__ == '__main__':
    main()
