#!/usr/bin/env python3
"""Offline, resumable narration audit. No synthesis or remote APIs.
Run with the repository MLX environment and an OS network-deny sandbox.
"""
import argparse
import collections
import concurrent.futures
import hashlib
import html
import json
import os
from pathlib import Path
import re
import subprocess
import statistics
import sys
import time
import xml.etree.ElementTree as ET
from difflib import SequenceMatcher

ROOT = Path(__file__).resolve().parents[1]
MODEL_HOME = ROOT / 'experiments/ch01-narrator-b-20261109'
for key, rel in [('HF_HOME', 'hf-cache'), ('XDG_CACHE_HOME', 'cache'),
                 ('TIKTOKEN_CACHE_DIR', 'token-cache'), ('TMPDIR', 'tmp')]:
    os.environ[key] = str(MODEL_HOME / rel)
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1',
                  HF_HUB_DISABLE_IMPLICIT_TOKEN='1', HF_DATASETS_OFFLINE='1')
sys.path.insert(0, str(ROOT / 'packages/tts-pipeline'))
sys.path.insert(0, str(ROOT / 'experiments/ch01-niuniu-render-20261109/verify-vendor'))
from opencc import OpenCC
from tts_pipeline.segments import apply_aliases, EN_WORD_ALIASES
from tts_pipeline.speech_validation import duration_limit
CC = OpenCC('t2s')


def save(path, data):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')
    tmp.replace(path)


def inventory():
    records = []
    for pack in sorted((ROOT / 'content/stories').glob('ch*')):
        for lang, directory, story_name in [('zh', 'audio', 'story.json'), ('en', 'audio-en', 'story.en.json')]:
            statefile = pack / directory / '.render-state.json'
            if not statefile.exists():
                continue
            state = json.loads(statefile.read_text())
            story = json.loads((pack / story_name).read_text())
            mapped = set()
            for relative, entry in state.items():
                if entry['who'] != 'narrator':
                    continue
                path = pack / directory / relative
                mapped.add(path)
                text = apply_aliases(entry['text'], story.get('ttsAliases', {}))
                if lang == 'en':
                    text = apply_aliases(text, EN_WORD_ALIASES)
                inputs = (entry.get('synthesis_override') or {}).get('tts_input')
                if inputs:
                    text = ' '.join(''.join(ET.fromstring(s).itertext()) if s.startswith('<speak') else s for s in inputs)
                sha = hashlib.sha256(path.read_bytes()).hexdigest() if path.exists() else 'MISSING'
                key = hashlib.sha256(json.dumps([sha, lang, text], ensure_ascii=False).encode()).hexdigest()[:24]
                records.append(dict(file=str(path.relative_to(ROOT)), chapter=pack.name,
                                    language=lang, display_text=entry['text'], expected=text,
                                    sha256=sha, key=key))
            unmapped = [p for p in (pack / directory).rglob('*narrator.mp3') if p not in mapped and not re.search(r' [2-9](?:\.|$)', p.name)]
            if unmapped:
                raise ValueError(f'Unmapped narration: {unmapped}')
    return records


def inspect(record):
    path = ROOT / record['file']
    result = {'key': record['key'], 'health_flags': []}
    try:
        info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries',
            'format=duration', '-of', 'json', str(path)], stderr=subprocess.PIPE, text=True, timeout=30))
        seconds = float(info['format']['duration'])
        decoded = subprocess.run(['ffmpeg', '-nostdin', '-v', 'info', '-i', str(path), '-af',
            'volumedetect,silencedetect=noise=-40dB:d=0.5', '-f', 'null', '-'], capture_output=True, text=True, timeout=60)
        if decoded.returncode:
            raise ValueError('decode failure')
        peak = float(re.search(r'max_volume: ([-\d.]+) dB', decoded.stderr).group(1))
        silent = [float(v) for v in re.findall(r'silence_duration: ([\d.]+)', decoded.stderr)]
        flags = result['health_flags']
        if path.stat().st_size < 2900: flags.append('文件过小')
        if seconds < .15: flags.append('时长过短')
        if seconds > duration_limit(record['expected']): flags.append('异常拖长')
        if peak < -45: flags.append('近乎静音')
        if max(silent, default=0) > 2: flags.append('超过2秒静音')
        result.update(seconds=round(seconds, 3), peak_dbfs=peak,
                      max_silence=round(max(silent, default=0), 3), bytes=path.stat().st_size)
    except Exception as exc:
        result['health_flags'].append('无法读取或解码')
        result['error'] = str(exc)
    return result


def tokens(text, lang):
    text = CC.convert(text).casefold().replace('’', "'")
    return re.findall(r'[a-z0-9]+', text) if lang == 'en' else [c for c in text if c.isalnum()]


def compare(expected, transcript, lang):
    a, b = tokens(expected, lang), tokens(transcript, lang)
    matcher = SequenceMatcher(None, a, b, autojunk=False)
    changes = []
    join = ' ' if lang == 'en' else ''
    for op, i, j, k, l in matcher.get_opcodes():
        if op != 'equal':
            changes.append(dict(kind=op, expected=join.join(a[i:j]), heard=join.join(b[k:l])))
    matched = sum(m.size for m in matcher.get_matching_blocks())
    return dict(different=a != b, coverage=round(matched / max(1, len(a)), 4),
                extra_units=len(b)-matched, expected_units=len(a), changes=changes)


def duration_peers(records, health):
    """Conservative peer outliers; pauses/counting can legitimately be longer."""
    unique = {r['key']: r for r in records}
    items = [{**r, 'units': len(re.findall(r'[A-Za-z0-9]+|[^\W_]', r['expected'])),
              'seconds': health[r['key']]['seconds']} for r in unique.values()
             if 'seconds' in health.get(r['key'], {})]
    flagged = {}
    for row in items:
        peers = [x['seconds'] for x in items if x['language']==row['language']
                 and abs(x['units']-row['units'])<=max(1, row['units']*.08)]
        if len(peers) < 10:
            continue
        median = statistics.median(peers)
        mad = statistics.median(abs(x-median) for x in peers)
        bound = max(1.5, 4 * 1.4826 * mad)
        if abs(row['seconds']-median)>bound:
            flagged[row['key']] = dict(peer_median=round(median, 3), peer_bound=round(bound, 3),
                duration_flag='同字词数时长偏长（待复听）' if row['seconds']>median else '同字词数时长偏短（待复听）')
    return flagged


def report(out, records, health, transcriptions):
    peer_path = out/'duration-peers.json'
    peers = json.loads(peer_path.read_text()) if peer_path.exists() else {}
    rows = []
    for record in records:
        h = health.get(record['key'], {})
        t = transcriptions.get(record['key'], {})
        row = {**record, **h, **t, **peers.get(record['key'], {})}
        if 'transcript' in t:
            row.update(compare(record['expected'], t['transcript'], record['language']))
        reasons = list(h.get('health_flags', []))
        if row.get('duration_flag'): reasons.append(row['duration_flag'])
        if t.get('asr_error'): reasons.append('转写失败')
        if row.get('different'): reasons.append('转写与台词不一致')
        row['flags'] = reasons
        row['note'] = ''
        if row.get('different') and record['language'] == 'zh':
            common = str.maketrans({'他': '它', '她': '它', '妳': '你', '著': '着'})
            a = ''.join(tokens(record['expected'], 'zh')).translate(common)
            b = ''.join(tokens(t.get('transcript', ''), 'zh')).translate(common)
            if a == b:
                row['note'] = '仅代词或着/著写法差异，仍保留标记；不能据此认定咬字不清。'
            elif a.replace('757', '七五七') == b.replace('757', '七五七'):
                row['note'] = '仅七五七/757或代词书写形式不同，仍保留标记。'
        if row.get('different') and record['language'] == 'en':
            numbers = dict(zip('zero one two three four five six seven eight nine ten'.split(), map(str, range(11))))
            a = [numbers.get(w, w) for w in tokens(record['expected'], 'en')]
            b = [numbers.get(w, w) for w in tokens(t.get('transcript', ''), 'en')]
            if a == b:
                row['note'] = '仅数字与英文数词的书写形式不同，仍保留标记。'
        row['priority'] = '优先复听' if h.get('health_flags') or row.get('duration_flag') or t.get('asr_error') or row.get('coverage', 1) < .8 or row.get('extra_units', 0) >= max(2, row.get('expected_units', 0)*.25) else '差异复听' if reasons else '一致'
        if row['note'] and not h.get('health_flags') and not row.get('duration_flag'):
            row['priority'] = '差异复听'
        rows.append(row)
    unique = {r['key']: r for r in rows}
    summary = dict(files=len(rows), unique=len(unique), audio_sha_unique=len({r['sha256'] for r in rows}), transcribed=len(transcriptions),
                   flagged_files=sum(bool(r['flags']) for r in rows),
                   flagged_unique=sum(bool(r['flags']) for r in unique.values()),
                   priority_unique=sum(r['priority']=='优先复听' for r in unique.values()),
                   duration_peer_unique=sum(bool(r.get('duration_flag')) for r in unique.values()),
                   asr_diff_unique=sum(bool(r.get('different')) for r in unique.values()),
                   health_unique=sum(bool(r.get('health_flags')) for r in unique.values()),
                   errors=sum(bool(r.get('asr_error')) for r in unique.values()),
                   complete=len(transcriptions)==len(unique),
                   by_chapter={})
    for chapter, lang in sorted({(r['chapter'], r['language']) for r in rows}):
        subset = [r for r in rows if r['chapter']==chapter and r['language']==lang]
        summary['by_chapter'][chapter+' '+lang] = dict(files=len(subset), flagged=sum(bool(r['flags']) for r in subset), unique=len({r['key'] for r in subset}), flagged_unique=len({r['key'] for r in subset if r['flags']}), priority_unique=len({r['key'] for r in subset if r['priority']=='优先复听'}))
    save(out/'report.json', dict(summary=summary, records=rows))
    lines = ['# 中英文旁白本地转写核对', '',
             f"覆盖 {summary['files']} 个文件，{summary['unique']} 项独立核对；已转写 {summary['transcribed']} 个。",
             f"标记 {summary['flagged_unique']} 项独立核对，涉及 {summary['flagged_files']} 个文件；其中 {summary['priority_unique']} 个优先复听。",
             f"转写差异 {summary['asr_diff_unique']} 项；相对时长异常候选 {summary['duration_peer_unique']} 项；解码/静音/极端时长等硬异常 {summary['health_unique']} 项；转写失败 {summary['errors']} 项。", '',
             '| 章节 / 语言 | 文件数 | 独立核对 | 标记差异 | 优先复听 |',
             '| --- | ---: | ---: | ---: | ---: |']
    for label, stats in summary['by_chapter'].items():
        lines.append(f"| {label} | {stats['files']} | {stats['unique']} | {stats['flagged_unique']} | {stats['priority_unique']} |")
    lines += ['', '每章独立计数可能包含跨章节共用音频，因此不能直接相加作为总数。', '',
              f"[打开全部异常、台词对照和试听]({out / 'index.html'})", '',
              '方法：本地 MLX Whisper small，固定中英文语言，无 initial_prompt；OS 沙箱禁用网络。',
              '按音频 SHA-256、语言和期望台词去重；已应用故事读音别名与已批准的 SSML 文本。',
              '仅忽略标点、大小写和繁简差异，其他差异全部保留。优先复听表示覆盖率低于 80%、明显多词、时长离群或文件健康异常；仅同音代词、着字或数字写法差异保留在一般差异中。',
              '时长还与同语言、相近字词数的旁白比较：至少10个样本，超过中位数±max(1.5秒, 4×1.4826×MAD)即标记。数数、拟声词和停顿也会偏长，故仅作为复听线索。',
              '同音字、专名和数字格式可能来自 ASR；标记不等于已证实错音，转写一致也不能排除同音误读。',
              '未修改音频，未调用 TTS 或任何收费 API。完整记录见 report.json，原始逐条转写见 transcripts.jsonl。', '']
    (out/'README.md').write_text('\n'.join(lines))
    e = html.escape
    cards = []
    for key, row in sorted(unique.items(), key=lambda kv: (kv[1]['priority']!='优先复听', not bool(kv[1]['flags']), kv[1]['chapter'], kv[1]['language'], kv[1]['file'])):
        refs = [r for r in rows if r['key']==key]
        labels = {'replace': '转写不同', 'delete': '转写缺失', 'insert': '转写多出'}
        changes = '；'.join(f"{labels[c['kind']]}: {c['expected'] or '∅'} → {c['heard'] or '∅'}" for c in row.get('changes', []))
        chapters = ','.join(sorted({r['chapter'] for r in refs}))
        timing = (f"同字词数旁白中位数 {row['peer_median']} 秒，离群阈值 ±{row['peer_bound']} 秒。" if row.get('duration_flag') else '')
        links = ''.join(f'<li><a href="{e(os.path.relpath(ROOT/r["file"], out))}">{e(r["file"])}</a></li>' for r in refs)
        cards.append(f'<article id="clip-{key}" data-flag="{int(bool(row["flags"]))}" data-priority="{row["priority"]}" data-lang="{row["language"]}" data-chapter="{chapters}"><h3>{e(row["priority"])} · {e(chapters)} · {row["language"]} · {row.get("seconds", "?")} 秒</h3><p>台词：{e(row["expected"])}</p><p>转写：{e(row.get("transcript", "尚未完成"))}</p><p class="diff">{e(changes)}</p><p>{e(row["note"])}</p><p>{e(timing)}</p><p>{e("；".join(row["flags"]))} · 覆盖度 {row.get("coverage", "?")}</p><audio controls preload="none" src="{e(os.path.relpath(ROOT/row["file"], out))}"></audio><details><summary>全部对应文件（{len(refs)}）</summary><ul>{links}</ul></details></article>')
    page = '''<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>旁白本地 ASR 核对</title><style>[hidden]{display:none!important}body{font:16px/1.6 system-ui;max-width:1050px;margin:30px auto;padding:0 20px;background:#f7f6f2;color:#222}article{background:white;padding:18px;margin:16px 0;border:1px solid #ddd;border-radius:10px}h3{margin-top:0}.diff{color:#a23c21}audio{width:100%}select,label{margin-right:15px}li{overflow-wrap:anywhere}nav{position:sticky;top:0;background:#f7f6f2;padding:12px 0}</style><h1>中英文旁白 · 本地 ASR 核对</h1><p>本地 MLX Whisper small，无提示词，禁止网络。所有实际音频按 SHA-256 去重；每个对应文件均保留。仅忽略标点、大小写和繁简差异；其他差异全部标出，包括同音字、角色名和数字写法。ASR 差异是复听线索，不等于已证实错音；一致也不能排除同音误读。</p>'''
    page += f'<p>已转写 {summary["transcribed"]}/{summary["unique"]} 项独立核对；{summary["files"]} 个文件；{summary["flagged_unique"]} 个有差异或健康异常，影响 {summary["flagged_files"]} 个文件。</p>'
    page += '<nav><label><input id="flag" type="checkbox" checked>只看异常</label><select id="priority"><option value="">全部差异</option><option>优先复听</option><option>差异复听</option></select><select id="lang"><option value="">中英文</option><option>zh</option><option>en</option></select><select id="chapter"><option value="">所有章节</option>' + ''.join(f'<option>{e(c)}</option>' for c in sorted({r['chapter'] for r in rows})) + '</select></nav>' + ''.join(cards)
    page += '''<script>function filter(){document.querySelectorAll('article').forEach(a=>a.hidden=(document.querySelector('#priority').value&&a.dataset.priority!==document.querySelector('#priority').value)||(document.querySelector('#flag').checked&&a.dataset.flag!=='1')||(document.querySelector('#lang').value&&a.dataset.lang!==document.querySelector('#lang').value)||(document.querySelector('#chapter').value&&!a.dataset.chapter.split(',').includes(document.querySelector('#chapter').value)))}document.querySelectorAll('input,select').forEach(x=>x.onchange=filter);filter()</script></html>'''
    (out/'index.html').write_text(page)
    return summary


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--output', default='output/narration-audit-20261109')
    parser.add_argument('--report-only', action='store_true')
    args = parser.parse_args()
    out = ROOT / args.output
    out.mkdir(parents=True, exist_ok=True)
    records = inventory()
    unique = {r['key']: r for r in records}
    save(out/'inventory.json', records)
    print('INVENTORY', len(records), 'files;', len(unique), 'unique', flush=True)
    health_path = out/'health.json'
    health = json.loads(health_path.read_text()) if health_path.exists() else {}
    missing = [r for k, r in unique.items() if k not in health]
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        for result in pool.map(inspect, missing):
            health[result['key']] = result
    save(health_path, health)
    save(out/'duration-peers.json', duration_peers(records, health))
    print('HEALTH', sum(bool(v['health_flags']) for v in health.values()), 'flagged', flush=True)
    trans_path = out/'transcripts.jsonl'
    done = {x['key']: x for line in trans_path.read_text().splitlines() if line for x in [json.loads(line)]} if trans_path.exists() else {}
    done = {k: v for k, v in done.items() if k in unique}
    report(out, records, health, done)
    if args.report_only:
        return
    import mlx_whisper
    import mlx.core as mx
    mx.set_cache_limit(256 * 1024 * 1024)
    start = time.monotonic()
    for key, record in unique.items():
        if key in done:
            continue
        result = dict(key=key, model='whisper-small', prompt=None)
        try:
            decoded = mlx_whisper.transcribe(str(ROOT/record['file']), path_or_hf_repo=str(MODEL_HOME/'whisper-small'),
                language=record['language'], initial_prompt=None, condition_on_previous_text=False, verbose=None, temperature=0)
            result['transcript'] = decoded['text'].strip()
            result['segments'] = [{k: s[k] for k in ['start','end','text','avg_logprob','no_speech_prob'] if k in s} for s in decoded.get('segments', [])]
        except Exception as exc:
            result['asr_error'] = str(exc)
        with trans_path.open('a') as f:
            f.write(json.dumps(result, ensure_ascii=False)+'\n')
            f.flush()
        done[key] = result
        mx.clear_cache()
        if len(done)%10==0 or len(done)==len(unique):
            summary = report(out, records, health, done)
            print('ASR', len(done), '/', len(unique), 'flagged', summary['flagged_unique'], 'elapsed', round(time.monotonic()-start), flush=True)
    # Detect edits during the run: results only describe the inventoried bytes.
    changed = [r['file'] for r in records if r['sha256']!='MISSING' and hashlib.sha256((ROOT/r['file']).read_bytes()).hexdigest()!=r['sha256']]
    save(out/'changed-during-audit.json', changed)
    if changed:
        raise RuntimeError('Audio changed during audit; rerun to inspect updated assets')
    print('COMPLETE', json.dumps(report(out, records, health, done), ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
