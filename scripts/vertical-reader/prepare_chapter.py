#!/usr/bin/env python3
"""Prepare review-only, lossless portrait pages and an explicit audio plan.

The manifest is the speaker/source authority. Exact whole clips are reused;
sub-sentences require new clips rather than guessed in-file playback times.
Never overwrites a story or an existing candidate.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

BOUNDARY = re.compile(r'[。！？!?]+[”’"」』]*\s*')


def sentences(text):
    start = 0
    for match in BOUNDARY.finditer(text):
        yield text[start:match.end()]
        start = match.end()
    if start < len(text):
        yield text[start:]


def clean(text):
    return re.sub(r'["“”「」『』]', '', re.sub(r'（[^）]*）', '', text)).strip()


def apply_aliases(text, aliases):
    for word, pronunciation in aliases.items():
        if re.fullmatch(r'[A-Za-z0-9]+', word):
            text = re.sub(r'(?<![A-Za-z0-9_])' + re.escape(word) + r'(?![A-Za-z0-9_])',
                          lambda _: pronunciation, text)
        else:
            text = text.replace(word, pronunciation)
    return text


def paragraph_source(story, scene):
    """Use the same role parser that built the legacy audio manifest."""
    pipeline = Path(__file__).resolve().parents[2] / 'packages/tts-pipeline'
    if str(pipeline) not in sys.path:
        sys.path.insert(0, str(pipeline))
    from tts_pipeline.segments import _dialog_re, parse_paragraph, parse_speaker_lines

    speakers = story['speakers']
    overrides = scene.get('voiceOverrides')
    if story.get('textFormat') == 'speaker-lines':
        return lambda paragraph: parse_speaker_lines(paragraph, speakers, overrides)
    dialog = _dialog_re(speakers)
    return lambda paragraph: parse_paragraph(paragraph, dialog, speakers, overrides)


def source_spans(paragraph, segments, speakers, label):
    """Project authored utterances onto the original Unicode code points."""
    cursor = 0
    spans = []
    for segment in segments:
        raw = segment['text'].strip()
        if not clean(raw):
            continue
        # Legacy manifests speak "塔卡说" for a bare display label "塔卡：".
        visible = raw
        if segment['who'] == 'narrator' and raw.endswith('说') and raw[:-1] in speakers:
            name = raw[:-1]
            if re.match(r'\s*' + re.escape(name) + r'[：:]', paragraph[cursor:]):
                visible = name
        start = paragraph.find(visible, cursor)
        if start < 0:
            raise ValueError(f'{label}: cannot map utterance {raw!r} onto {paragraph!r}')
        cursor = start + len(visible)
        spans.append((start, cursor, segment))
    return spans


def grouped_sentences(text):
    """Keep short exclamations with nearby words, for stable pronunciation."""
    result = []
    pending = ''
    for sentence in sentences(text):
        pending += sentence
        if sum(ch.isalnum() for ch in clean(pending)) >= 5:
            result.append(pending)
            pending = ''
    if pending:
        if result:
            result[-1] += pending
        else:
            result.append(pending)
    return result


def prepare(story, manifest, pinyin=None, render_state=None):
    aliases = story.get('ttsAliases', {})

    def normalized(text):
        return ''.join(ch for ch in apply_aliases(text, aliases) if ch.isalnum())

    output = {'story_id': story['id'], 'source_version': story['version'],
              'pages': {}, 'missing_audio': [], 'reused_audio': [],
              'source_sha256': hashlib.sha256(json.dumps(
                  story['scenes'], ensure_ascii=False, sort_keys=True).encode()).hexdigest()}
    for key, scene in story['scenes'].items():
        if scene.get('mechanic'):
            continue
        segments = manifest[key]['segments']
        cursor = 0
        pages = output['pages'][key] = []
        paragraphs = []
        leading = ''
        for line in scene['text'].splitlines(keepends=True):
            if line.strip():
                paragraphs.append(leading + line)
                leading = ''
            elif paragraphs:
                paragraphs[-1] += line
            else:
                leading += line

        parse = paragraph_source(story, scene)
        for number, paragraph in enumerate(paragraphs, 1):
            pid = f'p{number:03}'
            label = f'{key}/{pid}'
            spans = source_spans(paragraph, parse(paragraph), story['speakers'], label)
            page = {'id': pid, 'text': paragraph,
                    'pinyin': pinyin.for_text(paragraph) if pinyin else [None] * len(paragraph),
                    'reviewed': False, 'stream': []}
            lead = []
            unit_number = 0
            for index, (start, end, parsed) in enumerate(spans):
                if cursor >= len(segments):
                    raise ValueError(f'{label}: audio manifest ended before {parsed!r}')
                source = segments[cursor]
                cursor += 1
                if source['who'] != parsed['who'] or normalized(source['text']) != normalized(clean(parsed['text'])):
                    raise ValueError(f'{label}: canonical text does not match authored audio: {parsed!r} / {source!r}')

                who = source['who']
                raw = paragraph[start:end]
                next_start = spans[index+1][0] if index+1 < len(spans) else len(paragraph)
                original = {'kind': 'static', 'file': 'audio/' + source['file'],
                            'who': who, 'text': source['text']}
                if index+1 < len(spans) and who == 'narrator' and re.fullmatch(
                        r'\s*[:：]\s*["「“『]\s*', paragraph[end:next_start]):
                    # Keep the narrator's introductory clip with the first
                    # spoken unit, including scenes that change voice mid-line.
                    lead.append({**original, 'id': f'{key}-{pid}-intro-{index}'})
                    output['reused_audio'].append(original['file'])
                    continue

                if render_state is None:
                    parts = list(sentences(raw))
                else:
                    protected = (render_state.get(source['file'], {}).get('synthesis_override')
                                 or '——' in raw or who in ('rivet', 'rivet-calm', 'console')
                                 or any(sound.get('match') and normalized(sound['match']) in normalized(source['text'])
                                        for sound in scene.get('sounds', [])))
                    parts = [raw] if protected else grouped_sentences(raw)

                offset = start
                for part in parts:
                    offset += len(part)
                    spoken = clean(part)
                    if not spoken:
                        if not page['stream']:
                            raise ValueError(f'{label}: empty utterance')
                        page['stream'][-1]['end'] = offset
                        continue
                    unit_number += 1
                    cue_id = f'{key}-{pid}-s{unit_number:02}'
                    if normalized(spoken) == normalized(source['text']):
                        cue = {**original, 'id': cue_id}
                        output['reused_audio'].append(cue['file'])
                    else:
                        cue = {'id': cue_id, 'kind': 'static', 'who': who, 'text': spoken,
                               'file': f'audio/stream/{key}/{pid}-s{unit_number:02}-{who}.mp3'}
                        output['missing_audio'].append({**cue, 'scene': key, 'page': pid,
                                                        'synthesis_text': apply_aliases(spoken, aliases)})
                    page['stream'].append({'end': offset, 'cues': lead + [cue]})
                    lead = []
                page['stream'][-1]['end'] = next_start
            if not page['stream'] or lead:
                raise ValueError(f'{label}: no complete reading unit')
            pages.append(page)
        if cursor != len(segments):
            raise ValueError(f'{key}: unused manifest segments {cursor}/{len(segments)}')
        assert ''.join(page['text'] for page in pages) == scene['text'], key
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('story', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--macos-pinyin', action='store_true')
    parser.add_argument('--preserve-performance', action='store_true',
                        help='Keep existing bespoke/dash/FX/SFX recordings and group short utterances')
    args = parser.parse_args()
    if args.output.exists() or args.story.resolve() == args.output.resolve():
        parser.error('Refusing to overwrite a story or review artifact')
    generator = None
    if args.macos_pinyin:
        from pinyin_macos import PinyinCandidates
        generator = PinyinCandidates()
    story = json.loads(args.story.read_text())
    manifest = json.loads((args.story.parent / 'audio/manifest.json').read_text())
    state = None
    if args.preserve_performance:
        state_path = args.story.parent / 'audio/.render-state.json'
        state = json.loads(state_path.read_text()) if state_path.exists() else {}
    candidate = prepare(story, manifest, generator, state)
    args.output.write_text(json.dumps(candidate, ensure_ascii=False, indent=2) + '\n')
    print(f"{len(candidate['pages'])} scenes; {sum(len(p) for p in candidate['pages'].values())} pages; "
          f"{len(candidate['missing_audio'])} clips to render; {len(candidate['reused_audio'])} original clips reused; all pinyin awaits review")


if __name__ == '__main__':
    main()
