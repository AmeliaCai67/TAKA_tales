#!/usr/bin/env python3
"""TAKA 故事包结构校验器（零依赖，stdlib only）。

用法：python3 packages/story-schema/validate_story.py content/stories/ch01-wind

检查项（schema.json 管字段形状，本脚本管结构完整性）：
  1. story.json 可解析、必填字段齐全、枚举值合法
  2. 分支闭合：所有 choices[].next / scene.next 指向存在的场景
  3. 可达性：从 startScene 出发能到达所有场景；至少一条路径到达结局（setBattery 或 ending:true 场景）
  4. freeInput 场景必须有 beats（服务端按 beats 判断能否生成，ai 字段已废弃）
  5. 成就 unlockScene 指向存在的场景；speakers 非空
  6. 音频覆盖：audio/manifest.json 存在；其场景键与 story.json 场景一致；
     manifest 引用的每个 mp3 文件存在于磁盘
退出码：0 通过 / 1 有错误。
"""
import json
import os
import re
import sys

EYE_STATES = {"st-standby", "st-thinking", "st-listening", "st-low", "st-off"}
CUE_TEXT_SLACK = 8  # 单条 cue 朗读文本允许比页面字幕多出的归一化字符数（容纳 TTS 数字/符号改写）
MODES = {"swim", "land"}
KNOWN_MECHANIC_TYPES = {"collect", "otter-naming", "otter-play", "journey"}  # 与 apps/player/src/mechanics/registry.ts 注册表对齐（加玩法两处同步）


def _validate_speech_assets(pack, pack_dir, language, errors):
    from pathlib import Path
    root = Path(pack_dir).resolve()
    disabled = language in (pack.get('audioPolicy') or {}).get('disabledLanguages', [])
    def asset(path):
        resolved = (root / path).resolve()
        if not resolved.is_relative_to(root):
            raise ValueError('asset escapes story package')
        return resolved
    for source in pack.get('speechAssets', []):
        try:
            data = json.loads(asset(source).read_text())
            ids = set()
            for cues in data.get('speechCues', {}).values():
                for cue in cues:
                    if cue['id'] in ids:
                        raise ValueError('duplicate speech cue id')
                    ids.add(cue['id'])
                    if cue['kind'] != 'static' or not cue['text'].strip() or '{{' in cue['text']:
                        raise ValueError('fixed speech must have literal nonempty text')
                    if cue['who'] not in set(pack['speakers'].values()) | {'narrator', 'taka'}:
                        raise ValueError('unknown speech voice')
                    path = asset(cue['file'])
                    if not disabled and not path.is_file():
                        raise ValueError('missing static speech: ' + cue['file'])
            for rel in data.get('soundAssets', {}).values():
                if not asset(rel).is_file():
                    raise ValueError('missing sound asset: ' + rel)
        except (OSError, ValueError, KeyError, TypeError) as error:
            errors.append(f'[{language}] speechAssets {source}: {error}')


def _validate_collect_items(source: list, translated: list, label: str, errors: list[str]) -> None:
    if [item.get("id") for item in source] != [item.get("id") for item in translated]:
        errors.append(f"{label}: collect.items id 序列不一致")
        return
    for original, target in zip(source, translated):
        prefix = f"{label}: 收集物「{original.get('id')}」"
        for field in ("actor", "x", "y", "size", "codexId", "meowSfx"):
            if original.get(field) != target.get(field):
                errors.append(f"{prefix}{field} 不一致")
        observed, translated_observed = original.get("observe", []), target.get("observe", [])
        if len(observed) != len(translated_observed):
            errors.append(f"{prefix}observe 条数不一致")
        elif [part["who"] for part in observed] != [part["who"] for part in translated_observed]:
            errors.append(f"{prefix}observe 声线序列不一致")
        if len(original.get("facts", [])) != len(target.get("facts", [])):
            errors.append(f"{prefix}facts 条数不一致")
        tags, translated_tags = original.get("tags", {}), target.get("tags", {})
        if (tags.get("pick") != translated_tags.get("pick") or
                len(tags.get("pool", [])) != len(translated_tags.get("pool", [])) or
                len(tags.get("correct", [])) != len(translated_tags.get("correct", []))):
            errors.append(f"{prefix}tags 结构不一致")


def _validate_scene_collect(source, target, label: str, errors: list[str]) -> None:
    if (source is None) != (target is None):
        errors.append(f"{label}: collect 字段有无不一致")
        return
    if not source:
        return
    if any(source.get(field) != target.get(field) for field in ("required", "next", "achievement")):
        errors.append(f"{label}: collect required/next/achievement 不一致")
    _validate_collect_items(source.get("items", []), target.get("items", []), label, errors)


def _validate_pinyin_annotation(text, ann, label: str) -> list[str]:
    """拼音标注（2026-10-30 竖屏改造 Task 2）：形状、长度、reviewed、汉字覆盖。

    语义与 verticalPages 的拼音对齐规则一致：数组长度必须等于文案的 Unicode 码点数
    （无论是否 reviewed）；reviewed=true 时每个汉字都必须有音节；null 允许用于
    标点/数字/英文。译文包（en）不携带拼音标注——文案层校验只在基准包跑。
    """
    if (not isinstance(ann, dict) or set(ann) != {"pinyin", "reviewed"}
            or not isinstance(ann.get("reviewed"), bool) or not isinstance(ann.get("pinyin"), list)):
        return [f"{label}: 拼音标注必须是 {{pinyin: [string|null], reviewed: bool}} 对象"]
    errors = []
    pinyin = ann["pinyin"]
    if len(pinyin) != len(text):
        errors.append(f"{label}: 拼音数量与文案 Unicode 字符数不一致（{len(pinyin)} != {len(text)}）")
    elif any(v is not None and (not isinstance(v, str) or not v.strip()) for v in pinyin):
        errors.append(f"{label}: 拼音必须是非空字符串或 null")
    elif ann["reviewed"] and any("\u4e00" <= ch <= "\u9fff" and not py for ch, py in zip(text, pinyin)):
        errors.append(f"{label}: 已审核文案不能遗漏汉字拼音")
    return errors


def _validate_pinyin_siblings(obj: dict, label: str) -> list[str]:
    """通用约定：字符串字段 <field> 的注音放兄弟键 <field>Pinyin（mechanic 声明、listenLabel 等）。"""
    errors = []
    for key, ann in obj.items():
        if not isinstance(key, str) or not key.endswith("Pinyin"):
            continue
        base = key[:-len("Pinyin")]
        if not isinstance(obj.get(base), str) or not obj.get(base):
            errors.append(f"{label}: {key} 缺少对应的非空字符串字段 {base}")
        else:
            errors.extend(_validate_pinyin_annotation(obj[base], ann, f"{label}/{key}"))
    return errors


VALID_AGE_BANDS = {"3-4", "4-5", "5-6"}


def _validate_age_variants(c: dict, label: str) -> list[str]:
    """校验选项 ageVariants 形状：只允许 3-4/4-5，必填 label，不允许 next。"""
    errors = []
    variants = c.get("ageVariants")
    if variants is None:
        return errors
    if not isinstance(variants, dict):
        errors.append(f"{label}: ageVariants 必须是对象")
        return errors
    for band, var in variants.items():
        if band not in ("3-4", "4-5"):
            errors.append(f"{label}: ageVariants 只支持 3-4/4-5，出现 {band!r}")
            continue
        if not isinstance(var, dict):
            errors.append(f"{label}/ageVariants.{band}: 必须是对象")
            continue
        if "next" in var:
            errors.append(f"{label}/ageVariants.{band}: 不允许包含 next")
        unknown = set(var) - {"label", "spokenText", "icon"}
        if unknown:
            errors.append(f"{label}/ageVariants.{band}: 含未知字段 {sorted(unknown)}")
        if not isinstance(var.get("label"), str) or not var.get("label"):
            errors.append(f"{label}/ageVariants.{band}: label 必须是非空字符串")
        if "spokenText" in var and (not isinstance(var.get("spokenText"), str) or not var["spokenText"]):
            errors.append(f"{label}/ageVariants.{band}: spokenText 若存在必须是非空字符串")
        if "icon" in var and (not isinstance(var.get("icon"), str) or not var["icon"]):
            errors.append(f"{label}/ageVariants.{band}: icon 若存在必须是非空字符串")
    return errors


def _format_version(pack: dict, errors: list[str]) -> int:
    """返回包的数据协议版本；缺省=1；显式声明时必须为 ≥1 整数（拒绝 bool）。"""
    fv = pack.get("formatVersion")
    if fv is None:
        return 1
    if isinstance(fv, bool) or not isinstance(fv, int):
        errors.append("formatVersion 必须是整数且 ≥1")
        return 1
    if fv < 1:
        errors.append("formatVersion 必须 ≥1")
        return 1
    return fv


V2_TOP_FIELDS = {"takaRig"}
V2_SCENE_FIELDS = {"codexSpots"}
V2_PAGE_FIELDS = {"actorTweens", "actorPoses", "camera", "vfx", "lightPulse"}


def _validate_v2_gate(pack: dict, fv: int, errors: list[str]) -> None:
    """v1 包出现任何 v2 字段必须报错（而不是静默忽略）。"""
    if fv >= 2:
        return
    for field in V2_TOP_FIELDS:
        if field in pack:
            errors.append(f"formatVersion={fv} 不允许出现 v2 字段「{field}」")
    # 场景级 book.camera 也是 v2 字段
    for sid, sc in (pack.get("scenes") or {}).items():
        if isinstance(sc, dict) and isinstance(sc.get("book"), dict) and "camera" in sc["book"]:
            errors.append(f"formatVersion={fv}: scenes.{sid}.book 不允许出现 v2 字段「camera」")
    pres = pack.get("presentation")
    if not isinstance(pres, dict):
        return
    for orientation in ("portrait", "landscape"):
        track = pres.get(orientation)
        if not isinstance(track, dict):
            continue
        scenes_decl = track.get("scenes")
        if not isinstance(scenes_decl, dict):
            continue
        for sid, decl in scenes_decl.items():
            if not isinstance(decl, dict):
                continue
            for field in V2_SCENE_FIELDS:
                if field in decl:
                    errors.append(f"formatVersion={fv}: presentation.{orientation}.scenes.{sid} 不允许出现 v2 字段「{field}」")
            for pid, pd in (decl.get("pages") or {}).items():
                if not isinstance(pd, dict):
                    continue
                for field in V2_PAGE_FIELDS:
                    if field in pd:
                        errors.append(f"formatVersion={fv}: presentation.{orientation}.scenes.{sid}/pages.{pid} 不允许出现 v2 字段「{field}」")


def _is_num(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _validate_taka_rig(pack: dict, fv: int, errors: list[str]) -> None:
    rig = pack.get("takaRig")
    if rig is None:
        return
    if fv < 2:
        return  # gate 已报
    if not isinstance(rig, dict):
        errors.append("takaRig 必须是对象")
        return
    if set(rig) != {"energyLamp"}:
        errors.append(f"takaRig 含有未知键: {sorted(set(rig) - {'energyLamp'})}")
    lamp = rig.get("energyLamp")
    if not isinstance(lamp, dict):
        errors.append("takaRig.energyLamp 必须是对象")
        return
    unknown = set(lamp) - {"part", "tiers", "lowMotion"}
    if unknown:
        errors.append(f"takaRig.energyLamp 含有未知键: {sorted(unknown)}")
    part = lamp.get("part")
    if part != "eyeRing":
        errors.append(f"takaRig.energyLamp.part 必须是 eyeRing， got {part!r}")
    low_motion = lamp.get("lowMotion")
    if low_motion is not None and low_motion not in ("pulse", "pulse-tremor"):
        errors.append(f"takaRig.energyLamp.lowMotion 必须是 pulse/pulse-tremor， got {low_motion!r}")
    tiers = lamp.get("tiers")
    if tiers is not None:
        if not isinstance(tiers, dict):
            errors.append("takaRig.energyLamp.tiers 必须是对象")
        else:
            if set(tiers) != {"mid", "low"}:
                errors.append(f"takaRig.energyLamp.tiers 必须只含 mid/low， got {sorted(tiers)}")
            low = tiers.get("low")
            mid = tiers.get("mid")
            if isinstance(low, bool) or not isinstance(low, int) or not 1 <= low <= 98:
                errors.append("takaRig.energyLamp.tiers.low 必须是 1..98 的整数")
            if isinstance(mid, bool) or not isinstance(mid, int) or not 1 <= mid <= 99:
                errors.append("takaRig.energyLamp.tiers.mid 必须是 1..99 的整数")
            if isinstance(low, int) and isinstance(mid, int) and not isinstance(low, bool) and not isinstance(mid, bool) and mid <= low:
                errors.append("takaRig.energyLamp.tiers.mid 必须大于 low")


def _actor_counts_and_actors(decl: dict):
    """返回 (actor_name -> count, actor_name -> [actor_decl])，基于 portrait scene decl.actors。"""
    counts: dict[str, int] = {}
    actors: dict[str, list] = {}
    for a in decl.get("actors") or []:
        if not isinstance(a, dict):
            continue
        name = a.get("actor")
        if not isinstance(name, str):
            continue
        counts[name] = counts.get(name, 0) + 1
        actors.setdefault(name, []).append(a)
    return counts, actors


def _page_cue_ids(vertical_page: dict) -> set[str]:
    ids = set()
    for cue in vertical_page.get("cues") or []:
        if isinstance(cue, dict) and isinstance(cue.get("id"), str):
            ids.add(cue["id"])
    for part in vertical_page.get("stream") or []:
        if not isinstance(part, dict):
            continue
        for cue in part.get("cues") or []:
            if isinstance(cue, dict) and isinstance(cue.get("id"), str):
                ids.add(cue["id"])
    return ids


def _validate_at_cue(at: dict, page_cues: set[str], plabel: str, field: str, errors: list[str]) -> None:
    if at is None:
        return
    if not isinstance(at, dict):
        errors.append(f"{plabel}: {field}.at 必须是对象")
        return
    if set(at) != {"cue"}:
        errors.append(f"{plabel}: {field}.at 只能包含 cue 键")
        return
    cue = at.get("cue")
    if not isinstance(cue, str) or cue not in page_cues:
        errors.append(f"{plabel}: {field}.at.cue「{cue}」不存在于本页 cues")


def _validate_actor_tweens(pd: dict, plabel: str, actor_counts: dict[str, int],
                          actors: dict[str, list], errors: list[str]) -> None:
    tweens = pd.get("actorTweens")
    if tweens is None:
        return
    if not isinstance(tweens, dict):
        errors.append(f"{plabel}: actorTweens 必须是对象")
        return
    for key, tw in tweens.items():
        tlabel = f"{plabel}/actorTweens.{key}"
        if not isinstance(tw, dict):
            errors.append(f"{tlabel}: 必须是对象")
            continue
        if set(tw) - {"from", "to", "ease", "durationMs"}:
            errors.append(f"{tlabel}: 含有未知键")
            continue
        if "from" not in tw or "ease" not in tw or "durationMs" not in tw:
            errors.append(f"{tlabel}: 缺少 from/ease/durationMs")
            continue
        # 解析目标 actor
        base, idx = key, None
        if isinstance(key, str) and "#" in key:
            base, idx_str = key.rsplit("#", 1)
            try:
                idx = int(idx_str)
                if idx < 0:
                    raise ValueError
            except ValueError:
                errors.append(f"{tlabel}: 索引必须是 0 基非负整数")
                continue
        count = actor_counts.get(base, 0)
        if count == 0:
            errors.append(f"{tlabel}: 目标 actor「{base}」未在本场景声明")
            continue
        if "#" in key:
            if idx >= count:
                errors.append(f"{tlabel}: 索引越界（本场景「{base}」共 {count} 个）")
                continue
        else:
            if count != 1:
                errors.append(f"{tlabel}: 目标 actor「{base}」有 {count} 个重名，必须用 #index 消歧")
                continue
            idx = 0
        # from
        frm = tw.get("from")
        if not isinstance(frm, list) or len(frm) != 3 or any(not _is_num(v) for v in frm):
            errors.append(f"{tlabel}: from 必须是三数值数组")
        else:
            if not (-50 <= frm[0] <= 150 and -50 <= frm[1] <= 150 and -180 <= frm[2] <= 180):
                errors.append(f"{tlabel}: from 越界（x/y -50..150，rotate -180..180）")
        # to
        to = tw.get("to")
        if to is not None:
            if not isinstance(to, list) or len(to) != 3 or any(not _is_num(v) for v in to):
                errors.append(f"{tlabel}: to 必须是三数值数组")
            else:
                actor = actors[base][idx]
                ax, ay = actor.get("x"), actor.get("y")
                arot = actor.get("rotate", 0)
                if not _is_num(ax) or not _is_num(ay) or (actor.get("rotate") is not None and not _is_num(arot)):
                    errors.append(f"{tlabel}: 目标 actor 声明坐标不是有效数值")
                elif not (to[0] == ax and to[1] == ay and to[2] == arot):
                    errors.append(f"{tlabel}: to 必须与 actor 声明的 x/y/rotate 一致")
        # ease
        if tw.get("ease") not in ("glide", "ease-out", "soft-bounce"):
            errors.append(f"{tlabel}: ease 必须是 glide/ease-out/soft-bounce")
        # durationMs
        dm = tw.get("durationMs")
        if isinstance(dm, bool) or not isinstance(dm, int) or not 200 <= dm <= 1500:
            errors.append(f"{tlabel}: durationMs 必须是 200..1500 的整数")


def _validate_actor_poses(pd: dict, plabel: str, actor_counts: dict[str, int], errors: list[str]) -> None:
    poses = pd.get("actorPoses")
    if poses is None:
        return
    if not isinstance(poses, dict):
        errors.append(f"{plabel}: actorPoses 必须是对象")
        return
    for key, pose in poses.items():
        label = f"{plabel}/actorPoses.{key}"
        if not isinstance(pose, dict) or set(pose) - {"x", "y", "rotate"}:
            errors.append(f"{label}: 必须是只含 x/y/rotate 的对象")
            continue
        base, idx = key, None
        if isinstance(key, str) and "#" in key:
            base, idx_str = key.rsplit("#", 1)
            try:
                idx = int(idx_str)
                if idx < 0:
                    raise ValueError
            except ValueError:
                errors.append(f"{label}: 索引必须是 0 基非负整数")
                continue
        count = actor_counts.get(base, 0)
        if count == 0:
            errors.append(f"{label}: 目标 actor「{base}」未在本场景声明")
            continue
        if "#" in key and idx >= count:
            errors.append(f"{label}: 索引越界（本场景「{base}」共 {count} 个）")
            continue
        if "#" not in key and count != 1:
            errors.append(f"{label}: 目标 actor「{base}」有 {count} 个重名，必须用 #index 消歧")
            continue
        for field, lo, hi in (("x", 0, 100), ("y", 0, 100), ("rotate", -180, 180)):
            value = pose.get(field)
            if value is not None and (not _is_num(value) or not lo <= value <= hi):
                errors.append(f"{label}: {field} 必须在 {lo}..{hi}")


def _validate_camera(pd: dict, plabel: str, errors: list[str]) -> None:
    cam = pd.get("camera")
    if cam is None:
        return
    if not isinstance(cam, dict):
        errors.append(f"{plabel}: camera 必须是对象")
        return
    if set(cam) - {"zoom", "pan", "shake", "durationMs"}:
        errors.append(f"{plabel}: camera 含有未知键")
        return
    if "durationMs" not in cam:
        errors.append(f"{plabel}: camera 缺少 durationMs")
        return
    dm = cam["durationMs"]
    if isinstance(dm, bool) or not isinstance(dm, int) or not 300 <= dm <= 6000:
        errors.append(f"{plabel}: camera.durationMs 必须是 300..6000 的整数")
    zoom = cam.get("zoom")
    if zoom is not None and (not _is_num(zoom) or not 0.95 <= zoom <= 1.32):
        errors.append(f"{plabel}: camera.zoom 必须在 0.95..1.32")
    pan = cam.get("pan")
    if pan is not None:
        if not isinstance(pan, list) or len(pan) != 2 or any(not _is_num(v) for v in pan) or any(not -12 <= v <= 12 for v in pan):
            errors.append(f"{plabel}: camera.pan 必须是两数值且各在 -12..12")
    shake = cam.get("shake")
    if shake is not None:
        if not isinstance(shake, dict) or set(shake) != {"strength", "times"}:
            errors.append(f"{plabel}: camera.shake 必须是 {{strength, times}} 对象")
        else:
            if shake.get("strength") != "small":
                errors.append(f"{plabel}: camera.shake.strength 必须是 small")
            times = shake.get("times")
            if isinstance(times, bool) or not isinstance(times, int) or not 1 <= times <= 3:
                errors.append(f"{plabel}: camera.shake.times 必须是 1..3 的整数")


def _validate_vfx(pd: dict, plabel: str, page_cues: set[str], errors: list[str]) -> None:
    vfx = pd.get("vfx")
    if vfx is None:
        return
    if not isinstance(vfx, list):
        errors.append(f"{plabel}: vfx 必须是数组")
        return
    if len(vfx) > 2:
        errors.append(f"{plabel}: vfx 最多 2 条")
    for i, fx in enumerate(vfx):
        flabel = f"{plabel}/vfx[{i}]"
        if not isinstance(fx, dict):
            errors.append(f"{flabel}: 必须是对象")
            continue
        if set(fx) - {"kind", "at", "durationMs", "density"}:
            errors.append(f"{flabel}: 含有未知键")
            continue
        if fx.get("kind") not in ("wind-streaks", "bubbles", "splash-drops", "spark-low"):
            errors.append(f"{flabel}: kind 未注册")
        if fx.get("density") not in ("low", "mid"):
            errors.append(f"{flabel}: density 必须是 low/mid")
        dm = fx.get("durationMs")
        if isinstance(dm, bool) or not isinstance(dm, int) or not 400 <= dm <= 4000:
            errors.append(f"{flabel}: durationMs 必须是 400..4000 的整数")
        _validate_at_cue(fx.get("at"), page_cues, flabel, "vfx", errors)


def _validate_light_pulse(pd: dict, plabel: str, page_cues: set[str], errors: list[str]) -> None:
    lp = pd.get("lightPulse")
    if lp is None:
        return
    if not isinstance(lp, dict):
        errors.append(f"{plabel}: lightPulse 必须是对象")
        return
    if set(lp) - {"target", "count", "intervalMs", "color", "at"}:
        errors.append(f"{plabel}: lightPulse 含有未知键")
        return
    req = {"target", "count", "intervalMs", "color"}
    missing = req - set(lp)
    if missing:
        errors.append(f"{plabel}: lightPulse 缺少 {sorted(missing)}")
        return
    if lp.get("target") != "eye":
        errors.append(f"{plabel}: lightPulse.target 必须是 eye")
    count = lp.get("count")
    if isinstance(count, bool) or not isinstance(count, int) or not 1 <= count <= 3:
        errors.append(f"{plabel}: lightPulse.count 必须是 1..3 的整数")
    interval = lp.get("intervalMs")
    if isinstance(interval, bool) or not isinstance(interval, int) or interval < 350:
        errors.append(f"{plabel}: lightPulse.intervalMs 必须是 ≥350 的整数")
    if lp.get("color") not in ("warm", "amber", "warn"):
        errors.append(f"{plabel}: lightPulse.color 必须是 warm/amber/warn")
    _validate_at_cue(lp.get("at"), page_cues, plabel, "lightPulse", errors)


def _validate_page_v2(pd: dict, plabel: str, scene_page: dict,
                      actor_counts: dict[str, int], actors: dict[str, list],
                      errors: list[str]) -> None:
    """校验单个 portrait/landscape page 的 v2 字段（actorTweens/actorPoses/camera/vfx/lightPulse）。

    scene_page 为对应场景 verticalPages 中的真实页面对象，用于 cue 引用校验。
    """
    page_cues = _page_cue_ids(scene_page) if isinstance(scene_page, dict) else set()
    _validate_actor_tweens(pd, plabel, actor_counts, actors, errors)
    _validate_actor_poses(pd, plabel, actor_counts, errors)
    _validate_camera(pd, plabel, errors)
    _validate_vfx(pd, plabel, page_cues, errors)
    _validate_light_pulse(pd, plabel, page_cues, errors)


def _validate_codex_spots(pack: dict, sid: str, decl: dict, scenes: dict,
                          actor_names: set[str], errors: list[str]) -> None:
    spots = decl.get("codexSpots")
    if spots is None:
        return
    if not isinstance(spots, list):
        errors.append(f"presentation.portrait.scenes.{sid}: codexSpots 必须是数组")
        return
    entry_ids = {e.get("id") for e in (pack.get("codex") or {}).get("entries", []) if isinstance(e, dict)}
    page_ids = {p.get("id") for p in scenes.get(sid, {}).get("verticalPages") or [] if isinstance(p, dict)}
    for i, spot in enumerate(spots):
        slabel = f"presentation.portrait.scenes.{sid}/codexSpots[{i}]"
        if not isinstance(spot, dict):
            errors.append(f"{slabel}: 必须是对象")
            continue
        if set(spot) - {"entry", "actor", "pages"}:
            errors.append(f"{slabel}: 含有未知键")
            continue
        entry = spot.get("entry")
        if entry not in entry_ids:
            errors.append(f"{slabel}: entry「{entry}」不在 codex.entries")
        actor = spot.get("actor")
        if isinstance(actor, str):
            if actor not in actor_names:
                errors.append(f"{slabel}: actor「{actor}」未在本场景 actors 声明")
        elif isinstance(actor, dict):
            if set(actor) != {"x", "y", "size"}:
                errors.append(f"{slabel}: actor 对象只能含 x/y/size")
            else:
                for k in ("x", "y"):
                    v = actor.get(k)
                    if not _is_num(v) or not 0 <= v <= 100:
                        errors.append(f"{slabel}: actor.{k} 必须在 0..100")
                size = actor.get("size")
                if not _is_num(size) or not 0 < size <= 100:
                    errors.append(f"{slabel}: actor.size 必须在 (0,100]")
        else:
            errors.append(f"{slabel}: actor 必须是字符串或 {{x,y,size}} 对象")
        pages = spot.get("pages")
        if pages is not None:
            if not isinstance(pages, list) or not pages:
                errors.append(f"{slabel}: pages 必须是非空数组")
            else:
                for pid in pages:
                    if pid not in page_ids:
                        errors.append(f"{slabel}: pages 包含不存在页 id「{pid}」")
                    elif isinstance(actor, str) and decl.get("pages"):
                        # 热点跟 actor 走：本页没有 show 这个 actor 时，按钮会悬在空画面上。
                        page_decl = (decl.get("pages") or {}).get(pid) or {}
                        shown = page_decl.get("show") if isinstance(page_decl, dict) else None
                        if not isinstance(shown, list) or actor not in shown:
                            errors.append(f"{slabel}: pages「{pid}」未 show actor「{actor}」，热点会悬空")


def _merge_actor_overrides(base: list, overrides: list) -> list:
    """按同名 actor 的出现序号合并横屏坐标；新增 actor 追加到角色池。"""
    merged = [dict(actor) for actor in base if isinstance(actor, dict)]
    indexes: dict[str, int] = {}
    for override in overrides:
        if not isinstance(override, dict) or not isinstance(override.get("actor"), str):
            continue
        name = override["actor"]
        index = indexes.get(name, 0)
        indexes[name] = index + 1
        same_name = [actor for actor in merged if actor.get("actor") == name]
        if index < len(same_name):
            target = same_name[index]
            target.update(override)
        else:
            merged.append(dict(override))
    return merged


def _validate_presentation(pack, scenes: dict, characters, builtin_actors, errors: list[str]) -> None:
    """校验 portrait 与 landscape 导演轨；横屏页面可引用继承的角色池。"""
    fv = _format_version(pack, errors)
    _validate_v2_gate(pack, fv, errors)
    _validate_taka_rig(pack, fv, errors)
    pres = pack.get("presentation")
    if pres is None:
        return
    if not isinstance(pres, dict):
        errors.append("presentation 必须是对象")
        return
    tracks = [(orientation, pres.get(orientation)) for orientation in ("portrait", "landscape")
              if orientation in pres]
    if not tracks:
        errors.append("presentation 必须包含 portrait 或 landscape")
        return
    for orientation, track in tracks:
        if not isinstance(track, dict) or not isinstance(track.get("scenes"), dict) or not track["scenes"]:
            errors.append(f"presentation.{orientation}.scenes 必须是非空对象映射")
            continue
        for sid, decl in track["scenes"].items():
            label = f"presentation.{orientation}.scenes.{sid}"
            if sid not in scenes:
                errors.append(f"{label}: 指向不存在的场景")
                continue
            if not isinstance(decl, dict):
                errors.append(f"{label}: 必须是对象")
                continue
            actor_names = set()
            for a in decl.get("actors") or []:
                if not isinstance(a, dict):
                    errors.append(f"{label}: actors 条目必须是对象")
                    continue
                name = a.get("actor")
                if name not in characters and name not in builtin_actors:
                    errors.append(f"{label}: actor「{name}」未在 characters 注册，也不是内置件 {sorted(builtin_actors)}")
                if isinstance(name, str):
                    actor_names.add(name)
                for k in ("x", "y"):
                    if not isinstance(a.get(k), (int, float)) or isinstance(a.get(k), bool) or not 0 <= a[k] <= 100:
                        errors.append(f"{label}: actor「{name}」的 {k} 必须在 0..100")
                size, rot = a.get("size"), a.get("rotate")
                if size is not None and (isinstance(size, bool) or not isinstance(size, (int, float)) or not 0 < size <= 100):
                    errors.append(f"{label}: actor「{name}」的 size 必须在 (0..100]")
                if rot is not None and (isinstance(rot, bool) or not isinstance(rot, (int, float)) or not -180 <= rot <= 180):
                    errors.append(f"{label}: actor「{name}」的 rotate 必须在 -180..180")

            effective_decl = decl
            if orientation == "landscape":
                portrait = pres.get("portrait")
                portrait_scenes = portrait.get("scenes") if isinstance(portrait, dict) else {}
                portrait_decl = portrait_scenes.get(sid) if isinstance(portrait_scenes, dict) else {}
                if not isinstance(portrait_decl, dict):
                    portrait_decl = {}
                base_actors = portrait_decl.get("actors")
                if base_actors is None:
                    base_actors = (scenes[sid].get("book") or {}).get("actors") or []
                effective_decl = {**decl, "actors": _merge_actor_overrides(base_actors, decl.get("actors") or [])}
                actor_names = {a.get("actor") for a in effective_decl["actors"] if isinstance(a.get("actor"), str)}

            page_ids = {p.get("id") for p in scenes[sid].get("verticalPages") or [] if isinstance(p, dict)}
            actor_counts, actors_by_name = _actor_counts_and_actors(effective_decl)
            vertical_pages_by_id = {p.get("id"): p for p in scenes[sid].get("verticalPages") or [] if isinstance(p, dict)}
            for pid, pd in (decl.get("pages") or {}).items():
                plabel = f"{label}/pages.{pid}"
                if not isinstance(pd, dict):
                    errors.append(f"{plabel}: 必须是对象")
                    continue
                if pid not in page_ids:
                    errors.append(f"{plabel}: 页面 ID 不在场景 {sid} 的 verticalPages 中")
                taka = pd.get("taka")
                if taka is not None:
                    if (not isinstance(taka, list) or len(taka) != 3
                            or any(isinstance(v, bool) or not isinstance(v, (int, float)) for v in taka)):
                        errors.append(f"{plabel}: taka 必须是 [x, y, tilt] 三个数值")
                    elif not (0 <= taka[0] <= 100 and 0 <= taka[1] <= 100 and -180 <= taka[2] <= 180):
                        errors.append(f"{plabel}: taka 越界（x/y 0..100，tilt -180..180）")
                effect = pd.get("effect")
                if effect is not None and effect not in ("sleeping", "cleaning", "greeting"):
                    errors.append(f"{plabel}: effect 未注册「{effect}」（仅 sleeping/cleaning/greeting）")
                taka_size = pd.get("takaSize")
                if taka_size is not None and (isinstance(taka_size, bool) or not isinstance(taka_size, (int, float))
                                              or not 0 < taka_size <= 100):
                    errors.append(f"{plabel}: takaSize 必须是 (0,100] 内的数值")
                show = pd.get("show")
                if show is not None:
                    if not isinstance(show, list):
                        errors.append(f"{plabel}: show 必须是数组")
                    else:
                        unknown = sorted({s for s in show if s not in actor_names})
                        if unknown:
                            errors.append(f"{plabel}: show 引用了本场景 actors 未声明的名字 {unknown}")
                _validate_page_v2(pd, plabel, vertical_pages_by_id.get(pid), actor_counts, actors_by_name, errors)
                _validate_stage_cue(pd, plabel, errors)
            _validate_codex_spots(pack, sid, effective_decl, scenes, actor_names, errors)


def validate_interaction_policy(it: dict, label: str, characters=(), builtin_actors=()) -> list[str]:
    """Backward-compatible gesture policy; task state never performs arbitrary navigation."""
    errors = []
    gesture = it.get("gesture")
    if gesture is not None and gesture not in ("tap", "drag", "wipe"):
        errors.append(f"{label}: gesture 必须为 tap/drag/wipe")
    if it.get("advance", "explore") not in ("explore", "task"):
        errors.append(f"{label}: advance 必须为 explore/task")
    target = it.get("target")
    if target is not None:
        name = target[6:] if isinstance(target, str) and target.startswith("actor:") else ""
        if not name or (name != "taka" and name not in characters and name not in builtin_actors):
            errors.append(f"{label}: target 必须引用已注册角色 actor:<name>")
    if it.get("kind") == "taka" and target not in (None, "actor:taka"):
        errors.append(f"{label}: taka 触点必须指向 actor:taka")
    arm = it.get("armContact")
    if arm is not None:
        required = {"actor", "target", "sourcePart", "shoulder", "tip", "response"}
        if it.get("kind") != "arms" or not isinstance(arm, dict) or set(arm) != required:
            errors.append(f"{label}: armContact 必须为 arms 的完整接触声明")
        else:
            for field in ("target", "shoulder", "tip"):
                point = arm[field]
                if not isinstance(point, list) or len(point) != 2 or any(not isinstance(n, (float, int)) or isinstance(n, bool) for n in point):
                    errors.append(f"{label}: armContact.{field} 必须是两个坐标")
            if not isinstance(arm["response"], int) or isinstance(arm["response"], bool) or arm["response"] < 0:
                errors.append(f"{label}: armContact.response 必须是非负拍序号")
            if not all(isinstance(arm[k], str) and arm[k] for k in ("actor", "sourcePart")):
                errors.append(f"{label}: armContact 角色与手臂选择器不可为空")
            if not isinstance(arm["actor"], str) or (arm["actor"] not in characters and arm["actor"] not in builtin_actors):
                errors.append(f"{label}: armContact.actor 必须引用已注册角色")
            if arm["shoulder"] == arm["tip"]:
                errors.append(f"{label}: armContact 手臂长度必须大于零")
    completion = it.get("completion")
    if completion is not None:
        if not isinstance(completion, dict) or set(completion) - {"coverage", "radius"}:
            errors.append(f"{label}: completion 只支持 coverage/radius")
        else:
            if it.get("kind") != "clean" and gesture != "wipe":
                errors.append(f"{label}: completion 擦除参数只适用于清理/wipe")
            for key, lo, hi in (("coverage", .1, 1), ("radius", 4, 64)):
                value = completion.get(key)
                if value is not None and (isinstance(value, bool) or not isinstance(value, (float, int)) or not lo <= value <= hi):
                    errors.append(f"{label}: completion.{key} 必须在 {lo}..{hi}")
    if gesture == "wipe" and it.get("kind") not in ("clean", "mist"):
        errors.append(f"{label}: wipe 仅支持 clean/mist")
    if it.get("advance") == "task" and it.get("kind") in ("wave", "mist"):
        errors.append(f"{label}: wave/mist 尚无任务完成条件，必须使用 explore")
    return errors


def _normalized_text(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def _validate_page_cue_text(page: dict, label: str, errors: list[str]) -> None:
    """页面 cue 的朗读文本不得显著长于页面字幕。

    防止「字幕已截短、音频仍是旧长句」：页面/cue 各自归一化后，单条 cue 最多
    允许比整页字幕多 CUE_TEXT_SLACK 个字符（TTS 会把数字/符号读成更多字）。
    """
    if not isinstance(page, dict):
        return
    page_text = page.get("text")
    if not isinstance(page_text, str) or not page_text:
        return
    cues = list(page.get("cues") or [])
    for part in page.get("stream") or []:
        if isinstance(part, dict) and isinstance(part.get("cues"), list):
            cues.extend(part["cues"])
    seen: dict[str, str] = {}
    for cue in cues:
        if not isinstance(cue, dict):
            continue
        text = cue.get("text")
        if not isinstance(text, str) or not text.strip() or "{{" in text:
            continue
        key = cue.get("id") or cue.get("file")
        if isinstance(key, str) and key not in seen:
            seen[key] = text
    page_len = len(_normalized_text(page_text))
    for key, text in seen.items():
        cue_len = len(_normalized_text(text))
        if cue_len > page_len + CUE_TEXT_SLACK:
            errors.append(
                f"{label}: 音频 cue「{key}」朗读文本长于页面字幕 {CUE_TEXT_SLACK} 字以上"
                f"（cue {cue_len} 字 / 页面 {page_len} 字）；请补齐字幕或重渲染该句")


def _is_pure_narration(scene: dict) -> bool:
    return not (scene.get("choices") or scene.get("interactions") or scene.get("mechanic")
                or scene.get("freeInput") or scene.get("isSpecialListen"))


def _lineage_edges(pack: dict, scene: dict) -> list[str]:
    edges = [c.get("next") for c in scene.get("choices", []) if isinstance(c, dict) and c.get("next")]
    if scene.get("next"):
        edges.append(scene["next"])
    if scene.get("freeInputNext"):
        edges.append(scene["freeInputNext"])
    intents = scene.get("intentNext")
    if isinstance(intents, dict) and intents.get("go"):
        edges.append(intents["go"])
    decl = (pack.get("mechanics") or {}).get(scene.get("mechanic") or "")
    if isinstance(decl, dict):
        if decl.get("next"):
            edges.append(decl["next"])
        edges.extend(c.get("next") for c in decl.get("choices", []) if isinstance(c, dict) and c.get("next"))
        if decl.get("freeInputNext"):
            edges.append(decl["freeInputNext"])
    return edges


def _low_age_narration_runs(pack: dict, scenes: dict) -> list[tuple[str, ...]]:
    """从 startScene 遍历可达路径，收集连续纯旁白超过 2 个的场景链。"""
    start = pack.get("startScene")
    if start not in scenes:
        return []
    runs: list[tuple[str, ...]] = []
    best: dict[str, int] = {}
    queue: list[tuple[str, int, tuple[str, ...]]] = [(start, 0, ())]
    while queue:
        sid, trailing, tail = queue.pop()
        scene = scenes.get(sid)
        if not isinstance(scene, dict):
            continue
        trailing = min(trailing + 1, 3) if _is_pure_narration(scene) else 0
        tail = (tail + (sid,))[-3:] if trailing else ()
        if trailing > 2 and tail not in runs:
            runs.append(tail)
        if best.get(sid, -1) >= trailing:
            continue
        best[sid] = trailing
        for nxt in _lineage_edges(pack, scene):
            if nxt in scenes:
                queue.append((nxt, trailing, tail))
    return runs


def validate_vertical_pages(scene: dict, label: str, audio_dir: str = "audio") -> list[str]:
    """Validate optional portrait pages without changing the AI beats contract."""
    pages = scene.get("verticalPages")
    if pages is None:
        return []
    if not isinstance(pages, list) or not pages:
        return [f"{label}: verticalPages 必须是非空数组"]
    errors = []
    ids = set()
    texts = []
    for page in pages:
        if not isinstance(page, dict):
            errors.append(f"{label}: 页面必须是对象")
            continue
        pid, text, pinyin = page.get("id"), page.get("text"), page.get("pinyin")
        if not isinstance(pid, str) or not pid or len(pid) > 64 or pid in ids:
            errors.append(f"{label}: 页面 id 缺失、过长或重复")
        else:
            ids.add(pid)
        if not isinstance(text, str) or not text:
            errors.append(f"{label}: 页面 text 必须为非空字符串")
            continue
        texts.append(text)
        if not isinstance(pinyin, list) or len(pinyin) != len(text):
            errors.append(f"{label}/{pid}: 拼音与 Unicode 字符数量不一致")
        elif any(v is not None and (not isinstance(v, str) or not v.strip()) for v in pinyin):
            errors.append(f"{label}/{pid}: 拼音必须是非空字符串或 null")
        cues = page.get("cues")
        if cues is not None:
            if not isinstance(cues, list) or not cues:
                errors.append(f"{label}/{pid}: cues 必须是非空数组")
            else:
                cue_ids = set()
                for cue in cues:
                    if not isinstance(cue, dict):
                        errors.append(f"{label}/{pid}: 音频 cue 必须是对象")
                        continue
                    cid, file = cue.get("id"), cue.get("file")
                    if (not isinstance(cid, str) or not cid or cid in cue_ids or cue.get("kind") != "static"
                        or not isinstance(cue.get("who"), str) or not cue.get("who")
                        or not isinstance(cue.get("text"), str) or not cue.get("text")
                        or not isinstance(file, str) or not file.startswith(audio_dir + "/")
                        or ".." in file.split("/") or "\\" in file):
                        errors.append(f"{label}/{pid}: 音频 cue 格式或路径非法")
                    else:
                        cue_ids.add(cid)
        if page.get("silent") and cues:
            errors.append(f"{label}/{pid}: 静音页不能同时有音频")
        stream = page.get("stream")
        if stream is not None:
            if not isinstance(stream, list) or not stream:
                errors.append(f"{label}/{pid}: stream 必须是非空数组")
            else:
                start = 0
                for i, part in enumerate(stream):
                    end = part.get("end") if isinstance(part, dict) else None
                    if type(end) is not int or not start < end <= len(text):
                        errors.append(f"{label}/{pid}: stream[{i}].end 必须递增且在正文范围内")
                        break
                    child = {"id": f"s{i}", "text": text[start:end], "pinyin": pinyin[start:end] if isinstance(pinyin, list) else [],
                             "reviewed": page.get("reviewed", False), "cues": part.get("cues"), "silent": part.get("silent", False)}
                    if not child["silent"] and not child["cues"]:
                        errors.append(f"{label}/{pid}: stream[{i}] 缺少已审核音频或 silent")
                    errors.extend(validate_vertical_pages({"text": child["text"], "verticalPages": [child]}, f"{label}/{pid}/stream[{i}]", audio_dir))
                    start = end
                if start != len(text):
                    errors.append(f"{label}/{pid}: stream 未覆盖整页正文")
        dm = page.get("dwellMs")
        if dm is not None and (isinstance(dm, bool) or not isinstance(dm, int) or not 0 <= dm <= 10000):
            errors.append(f"{label}/{pid}: dwellMs 必须是 0..10000 的整数毫秒")
        if not isinstance(page.get("reviewed"), bool):
            errors.append(f"{label}/{pid}: 必须标明 reviewed 状态")
        elif page["reviewed"] and isinstance(pinyin, list) and len(pinyin) == len(text):
            if any("\u4e00" <= ch <= "\u9fff" and not py for ch, py in zip(text, pinyin)):
                errors.append(f"{label}/{pid}: 已审核页面不能遗漏汉字拼音")
    if "".join(texts) != scene.get("text"):
        errors.append(f"{label}: 页面拼接必须与原文完全一致")
    return errors


_STAGE_CUE_KEYS = {"bgPreset", "activeProps", "camera", "allowedActs"}
_STAGE_CUE_ACTS = {"nod", "blink_warm", "prop_wiggle"}


def _validate_stage_cue(pd: dict, plabel: str, errors: list[str]) -> None:
    """页面可选 stageCue。缺席等于今天的页；不进 v2 字段门。"""
    if "stageCue" not in pd:
        return
    cue = pd.get("stageCue")
    label = f"{plabel}: stageCue"
    if not isinstance(cue, dict):
        errors.append(f"{label} 必须是对象")
        return
    _reject_unknown_keys(cue, _STAGE_CUE_KEYS, label, errors)
    if "bgPreset" in cue and cue.get("bgPreset") != "undersea_collage_v1":
        errors.append(f"{label}.bgPreset 只允许 undersea_collage_v1")
    if "camera" in cue and cue.get("camera") != "zoom_in_soft":
        errors.append(f"{label}.camera 只允许 zoom_in_soft")
    props = cue.get("activeProps")
    if "activeProps" in cue and (
        not isinstance(props, list) or any(not isinstance(item, str) or not item for item in props)
    ):
        errors.append(f"{label}.activeProps 必须是非空字符串数组")
    acts = cue.get("allowedActs")
    if "allowedActs" in cue and (
        not isinstance(acts, list) or any(act not in _STAGE_CUE_ACTS for act in acts)
    ):
        errors.append(f"{label}.allowedActs 只允许 nod、blink_warm、prop_wiggle")


_PRE_SEQUENCE_ACTS = {"shrink", "bubbles", "peek"}
_PRE_SEQUENCE_LIGHT_KEYS = {"type", "preset", "targets"}
_PRE_SEQUENCE_TARGET_KEYS = {"id", "x", "y", "act"}
_PRE_SEQUENCE_COMIC_KEYS = {"type", "sequence", "count"}


def _pre_sequence_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _reject_unknown_keys(obj: dict, allowed: set[str], label: str, errors: list[str]) -> None:
    unknown = sorted(set(obj) - allowed)
    if unknown:
        errors.append(f"{label} 含未知键: {', '.join(unknown)}")


def _validate_pre_sequence(sc: dict, sid: str, errors: list[str]) -> None:
    """场景可选 preSequence。缺席等于没有前奏。

    两种合法写法：
      - `[]`：只声明「这个场景有前奏」。播放器用默认开场 CG + 拖拽塔卡，不需要额外数据；
      - 旧的固定两项（interactive_light_up → comic_panels）：已发布包还在用，继续校验形状，
        但播放器只把它当开关，不再渲染三点点亮与四格。
    """
    if "preSequence" not in sc:
        return
    seq = sc.get("preSequence")
    if not isinstance(seq, list):
        errors.append(f"{sid}: preSequence 必须是数组")
        return
    if not seq:
        return
    if len(seq) != 2:
        errors.append(f"{sid}: preSequence 要么为空数组，要么是旧的两项（interactive_light_up → comic_panels）")
        return
    light, comic = seq
    if isinstance(light, dict):
        _reject_unknown_keys(light, _PRE_SEQUENCE_LIGHT_KEYS, f"{sid}: preSequence[0]", errors)
    if not isinstance(light, dict) or light.get("type") != "interactive_light_up":
        errors.append(f"{sid}: preSequence[0] 必须是 interactive_light_up")
        light = {}
    if light.get("preset") != "undersea_dark_v1":
        errors.append(f"{sid}: preSequence preset 只允许 undersea_dark_v1")
    targets = light.get("targets")
    if not isinstance(targets, list) or len(targets) != 3:
        errors.append(f"{sid}: preSequence targets 必须恰好 3 个")
        targets = []
    seen: set[str] = set()
    for i, target in enumerate(targets):
        label = f"{sid}: preSequence targets[{i}]"
        if not isinstance(target, dict):
            errors.append(f"{label} 必须是对象")
            continue
        _reject_unknown_keys(target, _PRE_SEQUENCE_TARGET_KEYS, label, errors)
        tid = target.get("id")
        if not isinstance(tid, str) or not tid:
            errors.append(f"{label}.id 必须是非空字符串")
        elif tid in seen:
            errors.append(f"{label}.id 重复: {tid}")
        else:
            seen.add(tid)
        for axis in ("x", "y"):
            number = target.get(axis)
            if not _pre_sequence_number(number) or not 0 <= number <= 100:
                errors.append(f"{label}.{axis} 必须是 0–100 的数值")
        if target.get("act") not in _PRE_SEQUENCE_ACTS:
            errors.append(f"{label}.act 只允许 shrink、bubbles、peek")
    if isinstance(comic, dict):
        _reject_unknown_keys(comic, _PRE_SEQUENCE_COMIC_KEYS, f"{sid}: preSequence comic_panels", errors)
    if not isinstance(comic, dict) or comic.get("type") != "comic_panels":
        errors.append(f"{sid}: preSequence 缺少 comic_panels")
        return
    if comic.get("sequence") != "cg_stars_and_old_bot":
        errors.append(f"{sid}: preSequence sequence 只允许 cg_stars_and_old_bot")
    count = comic.get("count")
    if isinstance(count, bool) or not isinstance(count, int) or count != 4:
        errors.append(f"{sid}: preSequence count 必须是整数 4")


def validate(pack_dir: str) -> list[str]:
    errors: list[str] = []
    warn: list[str] = []

    story_path = os.path.join(pack_dir, "story.json")
    try:
        with open(story_path, encoding="utf-8") as f:
            pack = json.load(f)
    except Exception as e:
        return [f"story.json 解析失败: {e}"]

    # --- 1. 顶层必填 ---
    for field in ["id", "title", "version", "startScene", "restartScene", "speakers", "achievements", "scenes"]:
        if field not in pack:
            errors.append(f"缺少顶层字段: {field}")
    if errors:
        return errors
    fv = _format_version(pack, errors)
    _validate_v2_gate(pack, fv, errors)
    top_env = pack.get("environment")
    if top_env is not None and top_env not in ("underwater", "surface"):
        errors.append(f"顶层 environment 非法: {top_env}")
    scenes = pack["scenes"]
    _validate_speech_assets(pack, pack_dir, 'zh', errors)
    for old, new in (pack.get("sceneAliases") or {}).items():
        if old in scenes or new not in scenes:
            errors.append(f"sceneAliases.{old}: 必须从旧场景指向现有场景")
    characters = pack.get("characters", {})  # 绘本模式角色 SVG 注册表（第 8/9 节共用）

    # --- 2/3. 场景字段 + 分支闭合 + 可达性 ---
    for sid, sc in scenes.items():
        errors.extend(validate_vertical_pages(sc, sid))
        _validate_pre_sequence(sc, sid, errors)
        for page in sc.get("verticalPages", []):
            if not isinstance(page, dict):
                continue
            _validate_page_cue_text(page, f"{sid}/{page.get('id')}", errors)
            parts = page.get("stream") if isinstance(page.get("stream"), list) else []
            stream_cues = [cue for part in parts if isinstance(part, dict) and isinstance(part.get("cues"), list) for cue in part["cues"]]
            for cue in list(page.get("cues") or []) + stream_cues:
                if not isinstance(cue, dict) or not isinstance(cue.get("file"), str):
                    continue
                file = cue["file"]
                if file.startswith("audio/") and ".." not in file.split("/") and "\\" not in file:
                    if not os.path.isfile(os.path.join(pack_dir, file)):
                        errors.append(f"{sid}/{page.get('id')}: 页面音频不存在: {file}")
        if not sc.get("text"):
            errors.append(f"{sid}: 缺少 text")
        if "environment" in sc and sc["environment"] not in ("underwater", "surface"):
            errors.append(f"{sid}: environment 非法: {sc['environment']}")
        if "mode" in sc and sc["mode"] not in MODES:
            errors.append(f"{sid}: mode 非法: {sc['mode']}")
        if "eyeState" in sc and sc["eyeState"] not in EYE_STATES:
            errors.append(f"{sid}: eyeState 非法: {sc['eyeState']}")
        if "endState" in sc and sc["endState"] not in EYE_STATES:
            errors.append(f"{sid}: endState 非法: {sc['endState']}")
        if "restPoint" in sc and not isinstance(sc["restPoint"], bool):
            errors.append(f"{sid}: restPoint 必须是布尔值")
        if sc.get("freeInput") and not sc.get("beats"):
            errors.append(f"{sid}: freeInput=true 但缺少 beats（选项 C 会被服务端 400）")
        for ov in (sc.get("voiceOverrides") or {}):
            if ov not in pack.get("speakers", {}):
                warn.append(f"{sid}: voiceOverrides 的角色「{ov}」不在 speakers 表（不会生效）")
        if sc.get("ai") is not None:
            warn.append(f"{sid}: ai 字段已废弃（无任何代码读取），请删除；选项 C 由 freeInput+beats 决定")
        if sc.get("isSpecialListen"):
            if not sc.get("next"):
                errors.append(f"{sid}: isSpecialListen 场景缺少 next")
            if sc.get("choices"):
                errors.append(f"{sid}: isSpecialListen 场景不应有 choices（聆听条结束后走 next）")
            if not sc.get("listenLabel"):
                warn.append(f"{sid}: isSpecialListen 场景缺少 listenLabel（聆听条按钮将用引擎默认文案且无预渲染语音）")
        for c in sc.get("choices", []):
            if c.get("next") not in scenes:
                errors.append(f"{sid}: 选项「{c.get('text')}」指向不存在的场景 {c.get('next')}")
        if sc.get("next") and sc["next"] not in scenes:
            errors.append(f"{sid}: next 指向不存在的场景 {sc['next']}")
        if sc.get("freeInputNext") and sc["freeInputNext"] not in scenes:
            errors.append(f"{sid}: freeInputNext 指向不存在的场景 {sc['freeInputNext']}")
        # 意图路由（阻塞-1）：stay/back 只能是哨兵值，go 必须指向存在的场景
        intents = sc.get("intentNext")
        if intents is not None:
            if not isinstance(intents, dict) or not intents:
                errors.append(f"{sid}: intentNext 必须是非空对象")
            else:
                unknown = sorted(set(intents) - {"stay", "go", "back"})
                if unknown:
                    errors.append(f"{sid}: intentNext 只支持 stay/go/back，多出 {unknown}")
                if intents.get("stay") not in (None, "@stay"):
                    errors.append(f"{sid}: intentNext.stay 只能是 @stay（孩子叫停时永远留在本场景）")
                if intents.get("back") not in (None, "@exit"):
                    errors.append(f"{sid}: intentNext.back 只能是 @exit（退出走 P0-1 链路）")
                go = intents.get("go")
                if go is not None and go not in scenes:
                    errors.append(f"{sid}: intentNext.go 指向不存在的场景 {go}")
        # 拼音标注（2026-10-30 Task 2）：choices[].pinyin + listenLabelPinyin 等 <field>Pinyin 兄弟键
        for i, c in enumerate(sc.get("choices", [])):
            if isinstance(c, dict) and "pinyin" in c:
                errors.extend(_validate_pinyin_annotation(c.get("text", ""), c["pinyin"], f"{sid}/choices[{i}].pinyin"))
            if isinstance(c, dict):
                errors.extend(_validate_age_variants(c, f"{sid}/choices[{i}]"))
        errors.extend(_validate_pinyin_siblings(sc, sid))

    # 分龄选项声明（2026-12-04 Task 4）：3-4 每组最多 2 个；未声明仅 warn
    choice_age_bands = set(pack.get("choiceAgeBands") or [])
    invalid_bands = choice_age_bands - VALID_AGE_BANDS
    if invalid_bands:
        errors.append(f"choiceAgeBands 含非法年龄段: {sorted(invalid_bands)}")
    for sid, sc in scenes.items():
        n = len(sc.get("choices", []))
        if n > 2:
            if "3-4" in choice_age_bands:
                errors.append(f"{sid}: 声明 3-4 完整差分的包每组最多 2 个选项（当前 {n} 个）")
            else:
                warn.append(f"{sid}: 选项超过 2 个；若要为 3-4 完整差分需拆分组或声明不含 3-4")

    # 分龄旁白节奏声明（2026-12-04 Task 12）：声明完整低龄叙事后，路径不得连续超过 2 个纯旁白场景
    narrative_age_bands = set(pack.get("narrativeAgeBands") or [])
    invalid_narrative = narrative_age_bands - VALID_AGE_BANDS
    if invalid_narrative:
        errors.append(f"narrativeAgeBands 含非法年龄段: {sorted(invalid_narrative)}")
    low_age_bands = narrative_age_bands & {"3-4", "4-5"}
    for chain in _low_age_narration_runs(pack, scenes):
        message = f"低龄路径连续纯旁白超过 2 个：{' → '.join(chain)}（需插入选择/互动/聆听）"
        if low_age_bands:
            errors.append(message)
        else:
            warn.append(message)

    # 可达性（BFS）
    start = pack["startScene"]
    if start not in scenes:
        errors.append(f"startScene 不存在: {start}")
    else:
        seen, queue = set(), [start]
        while queue:
            cur = queue.pop()
            if cur in seen:
                continue
            seen.add(cur)
            sc = scenes.get(cur, {})
            queue.extend(c["next"] for c in sc.get("choices", []) if c.get("next") in scenes)
            if sc.get("next") in scenes:
                queue.append(sc["next"])
            if sc.get("freeInputNext") in scenes:
                queue.append(sc["freeInputNext"])
            intents = sc.get("intentNext")
            if isinstance(intents, dict) and intents.get("go") in scenes:
                queue.append(intents["go"])  # 意图路由的 go 目标也构成剧情边（阻塞-1）
            md = (pack.get("mechanics") or {}).get(sc.get("mechanic") or "")  # 玩法声明（2026-10-03 组件化）：集满后跳转也构成边
            if isinstance(md, dict) and md.get("next") in scenes:
                queue.append(md["next"])
                queue.extend(c["next"] for c in md.get("choices",[]) if c.get("next") in scenes)
                if md.get("freeInputNext") in scenes:queue.append(md["freeInputNext"])
        depleted = pack.get("depletedScene")
        for sid in scenes:
            if sid not in seen and sid != depleted:  # depletedScene 由引擎电量机制跳入，无需剧情边
                errors.append(f"场景不可达: {sid}")
        if not any(scenes[s].get("setBattery") is not None or scenes[s].get("ending") for s in seen):
            errors.append("从 startScene 出发无法到达任何结局场景（setBattery 或 ending:true）")

    if pack["restartScene"] not in scenes:
        errors.append(f"restartScene 不存在: {pack['restartScene']}")
    if pack.get("depletedScene") not in scenes:
        errors.append(f"depletedScene 不存在: {pack.get('depletedScene')}")
    elif scenes[pack["depletedScene"]].get("setBattery") != 0:
        warn.append(f"depletedScene 的 setBattery 应为 0: {pack['depletedScene']}")

    # --- 5. 成就 / 角色表 ---
    for a in pack["achievements"]:
        for f in ["id", "name", "icon", "desc", "unlockScene"]:
            if f not in a:
                errors.append(f"成就缺少字段 {f}: {a}")
        ic = a.get("icon", "")
        if not (ic.startswith("<svg") or len(ic) <= 4):
            errors.append(f"成就 {a.get('id')}: icon 应为内联 SVG（<svg 开头）或单个 emoji: {ic[:40]}")
        if a.get("unlockScene") is None and a.get("unlockEvent") in ("naming-success", "free-input-success"):
            if a["unlockEvent"] == "naming-success":
                wired = any(d.get("type") == "otter-naming" and d.get("achievement") == a["id"]
                            for d in (pack.get("mechanics") or {}).values())
            else:
                wired = any(s.get("freeInput") and s.get("freeInputAchievement") == a["id"] for s in scenes.values())
            if not wired:
                errors.append(f"成就 {a['id']} 的 unlockEvent 没有对应事件接线")
            continue
        if a.get("unlockScene") not in scenes:
            errors.append(f"成就 {a.get('id')} 的 unlockScene 不存在: {a.get('unlockScene')}")
    if not pack["speakers"]:
        errors.append("speakers 为空（台词归属表至少要叙述者外的角色）")

    # --- 6. 音频覆盖 ---
    manifest_path = os.path.join(pack_dir, "audio", "manifest.json")
    if not os.path.exists(manifest_path):
        warn.append("audio/manifest.json 不存在（该故事包将全程回退浏览器 TTS）")
    else:
        with open(manifest_path, encoding="utf-8") as f:
            manifest = json.load(f)
        for sid in scenes:
            if sid not in manifest and not scenes[sid].get("mechanic"):
                errors.append(f"manifest 缺少场景: {sid}")
        for sid in manifest:
            if sid not in scenes:
                errors.append(f"manifest 多出未知场景: {sid}")
        for sid, entry in manifest.items():
            files = [s["file"] for s in entry.get("segments", [])]
            if entry.get("choices"):
                files.append(entry["choices"]["file"])
            if not files:
                errors.append(f"manifest {sid}: 没有任何音频段")
            for rel in files:
                if not os.path.exists(os.path.join(pack_dir, "audio", rel)):
                    errors.append(f"manifest {sid}: 音频文件缺失 {rel}")
        # 有 choices 的场景应有 choices 音频（否则家长开了「朗读选项」会静默）
        for sid, sc in scenes.items():
            if sc.get("choices") and sid in manifest and not manifest[sid].get("choices"):
                warn.append(f"manifest {sid}: 场景有选项但无 choices 音频（将走浏览器 TTS 兜底）")

    # --- 7. 记忆库（codex，2026-08-25）---
    entries = pack.get("codex", {}).get("entries", [])
    entry_ids = set()
    portrait_scenes = (((pack.get("presentation") or {}).get("portrait") or {}).get("scenes") or {})
    for e in entries:
        for f in ["id", "name", "image", "science", "takaSays", "source"]:
            if f not in e:
                errors.append(f"词条缺少字段 {f}: {e.get('id', e)}")
        eid = e.get("id")
        if eid in entry_ids:
            errors.append(f"词条 id 重复: {eid}")
        entry_ids.add(eid)
        if e.get("image") and not os.path.exists(os.path.join(pack_dir, e["image"])):
            errors.append(f"词条 {eid}: 图片不存在 {e.get('image')}")
        src = e.get("source", {})
        for f in ["title", "author", "license", "url"]:
            if not src.get(f):
                errors.append(f"词条 {eid}: source 缺 {f}（图片许可四元组必须齐全）")
        if not e.get("science") or not e.get("takaSays"):
            errors.append(f"词条 {eid}: science/takaSays 不能为空")
        science_pinyin = e.get("sciencePinyin")
        if science_pinyin is not None:
            science = e.get("science") or []
            if not isinstance(science_pinyin, list) or len(science_pinyin) != len(science):
                errors.append(f"词条 {eid}: sciencePinyin 条数必须与 science 一致")
            else:
                for i, ann in enumerate(science_pinyin):
                    errors.extend(_validate_pinyin_annotation(science[i], ann,
                                                              f"词条 {eid}/sciencePinyin[{i}]"))
    for sid, sc in scenes.items():
        for link in sc.get("codex", []):
            if link.get("entry") not in entry_ids:
                errors.append(f"场景 {sid}: codex 引用了不存在的词条 {link.get('entry')}")
            elif link.get("word") not in sc.get("text", ""):
                errors.append(f"场景 {sid}: 关键词「{link.get('word')}」不在场景文本里")
    for e in entries:
        linked = any(l.get("entry") == e["id"] for sc in scenes.values() for l in sc.get("codex", []))
        # 收集闭环 codexId 也是发现路径（2026-09-07 海底农场：录入即解锁，不走场景关键词标注；2026-10-03 改读 mechanics 声明）
        collected = any(it.get("codexId") == e["id"] for d in (pack.get("mechanics") or {}).values()
                        if d.get("type") == "collect" for it in d.get("items", []))
        spotted = any(isinstance(decl, dict) and any(
            isinstance(spot, dict) and spot.get("entry") == e["id"]
            for spot in (decl.get("codexSpots") or [])
        ) for decl in portrait_scenes.values())
        if not linked and not collected and not spotted:
            warn.append(f"词条 {e['id']} 没有被任何场景标注（永远不会被发现）")

    # --- 7.5 记忆库词条音频覆盖（2026-08-28）：词条卡「听一听」预渲染进包 ---
    for e in entries:
        for suffix in ("science", "taka"):
            rel = f"codex/{e['id']}.{suffix}.mp3"
            for adir in ["audio", "audio-en"]:
                aroot = os.path.join(pack_dir, adir)
                if os.path.isdir(aroot) and not os.path.exists(os.path.join(aroot, rel)):
                    warn.append(f"{adir}/{rel} 缺失（词条卡将回退实时 TTS）")

    # --- 8. 译文包 parity（2026-08-28 i18n spec §7）：story.<lang>.json 必须与基准包同骨架 ---
    # lang 只认字母/连字符（与 sync-content.mjs 同一正则）——天然排除「story.en 2.json」之类 iCloud 副本
    import glob, re
    for tp in sorted(glob.glob(os.path.join(pack_dir, "story.*.json"))):
        m = re.match(r"^story\.([a-z-]+)\.json$", os.path.basename(tp))
        if not m:
            continue
        lang = m.group(1)
        try:
            with open(tp, encoding="utf-8") as f:
                tr = json.load(f)
        except Exception as e:
            errors.append(f"{os.path.basename(tp)} 解析失败: {e}")
            continue
        tscenes = tr.get("scenes", {})
        _validate_speech_assets(tr, pack_dir, lang, errors)
        for sid, scene in tscenes.items():
            audio_dir = f"audio-{lang}"
            errors.extend(validate_vertical_pages(scene, f"[{lang}] {sid}", audio_dir))
            for page in scene.get("verticalPages", []):
                if not isinstance(page, dict):
                    continue
                _validate_page_cue_text(page, f"[{lang}] {sid}/{page.get('id')}", errors)
                parts = page.get("stream") if isinstance(page.get("stream"), list) else []
                cues = list(page.get("cues") or []) + [cue for part in parts if isinstance(part, dict)
                    and isinstance(part.get("cues"), list) for cue in part["cues"]]
                for cue in cues:
                    file = cue.get("file") if isinstance(cue, dict) else None
                    if isinstance(file, str) and file.startswith(audio_dir + "/") and ".." not in file.split("/") and "\\" not in file:
                        if not os.path.isfile(os.path.join(pack_dir, file)):
                            errors.append(f"[{lang}] {sid}/{page.get('id')}: 页面音频不存在: {file}")
        if tr.get("sceneAliases") != pack.get("sceneAliases"):
            errors.append(f"[{lang}] sceneAliases 不一致")
        # choiceAgeBands 声明一致（不比较文案，只比较声明的年龄段集合）
        if set(tr.get("choiceAgeBands") or []) != set(pack.get("choiceAgeBands") or []):
            errors.append(f"[{lang}] choiceAgeBands 不一致 zh={sorted(pack.get('choiceAgeBands') or [])} {lang}={sorted(tr.get('choiceAgeBands') or [])}")
        # narrativeAgeBands 声明一致
        if set(tr.get("narrativeAgeBands") or []) != set(pack.get("narrativeAgeBands") or []):
            errors.append(f"[{lang}] narrativeAgeBands 不一致 zh={sorted(pack.get('narrativeAgeBands') or [])} {lang}={sorted(tr.get('narrativeAgeBands') or [])}")
        if tr.get("environment") != pack.get("environment"):
            errors.append(f"[{lang}] 顶层 environment 不一致（zh={pack.get('environment')} {lang}={tr.get('environment')}）")
        # 场景键一致
        if set(tscenes) != set(scenes):
            errors.append(f"[{lang}] 场景键不一致：多 {sorted(set(tscenes)-set(scenes))} / 缺 {sorted(set(scenes)-set(tscenes))}")
        for sid, sc in scenes.items():
            ts = tscenes.get(sid)
            if not ts:
                continue
            # 选项图一致（数量 + next 目标）
            zc, tc = sc.get("choices", []), ts.get("choices", [])
            if len(zc) != len(tc):
                errors.append(f"[{lang}] {sid}: choices 数量不一致 zh={len(zc)} {lang}={len(tc)}")
            elif [c.get("next") for c in zc] != [c.get("next") for c in tc]:
                errors.append(f"[{lang}] {sid}: choices.next 序列不一致")
            else:
                # ageVariants icon parity：同选项同年龄段图标名必须一致（文案可本地化）
                for i, (z, t) in enumerate(zip(zc, tc)):
                    if not isinstance(z, dict) or not isinstance(t, dict):
                        continue
                    zv = z.get("ageVariants") or {}
                    tv = t.get("ageVariants") or {}
                    for band in ("3-4", "4-5"):
                        zi = (zv.get(band) or {}).get("icon")
                        ti = (tv.get(band) or {}).get("icon")
                        if zi != ti:
                            errors.append(f"[{lang}] {sid}/choices[{i}]/ageVariants.{band}: icon 不一致（zh={zi} {lang}={ti}）")
            if sc.get("next") != ts.get("next"):
                errors.append(f"[{lang}] {sid}: next 不一致")
            # 结构标记一致
            for flag in ["freeInput", "freeInputNext", "intentNext", "freeInputAchievement", "isSpecialListen", "setBattery", "ending", "restPoint", "mode", "outputMaxLength", "environment", "background", "mechanic", "interactions"]:
                if sc.get(flag) != ts.get(flag):
                    errors.append(f"[{lang}] {sid}: 结构标记 {flag} 不一致（zh={sc.get(flag)} {lang}={ts.get(flag)}）")
            if [(c.get("id"),c.get("kind")) for c in sc.get("sounds",[])] != [(c.get("id"),c.get("kind")) for c in ts.get("sounds",[])]:
                errors.append(f"[{lang}] {sid}: sounds id/kind 不一致")
            # codex 标注：entry 引用一致，word 必须真的出现在译文文本里
            zlinks = {l["entry"]: l for l in sc.get("codex", [])}
            tlinks = {l["entry"]: l for l in ts.get("codex", [])}
            if set(zlinks) != set(tlinks):
                errors.append(f"[{lang}] {sid}: codex 标注不一致 zh={sorted(zlinks)} {lang}={sorted(tlinks)}")
            for l in ts.get("codex", []):
                if l.get("word") not in ts.get("text", ""):
                    errors.append(f"[{lang}] {sid}: 关键词「{l.get('word')}」不在译文文本里")
            # book 构图无本地化文案（label 取自 choices），要求与基准包深一致
            if sc.get("book") != ts.get("book"):
                errors.append(f"[{lang}] {sid}: book 构图不一致（book 字段不含文案，译文包应原样复制）")
            # preSequence 只有几何、没有文案，中英必须整段一致
            if sc.get("preSequence") != ts.get("preSequence"):
                errors.append(f"[{lang}] {sid}: preSequence 不一致")
            # collect 闭环字段 parity（2026-09-07）：几何/机制一致，文案条数一致
            _validate_scene_collect(sc.get("collect"), ts.get("collect"), f"[{lang}] {sid}", errors)
        if tr.get("characters", {}) != characters:
            errors.append(f"[{lang}] characters 注册表不一致")
        # 玩法声明 parity（2026-10-03 组件化）：机制/几何一致，文案条数一致（场景级 mechanic 引用已入 flags 对比）
        zm, tm = pack.get("mechanics") or {}, tr.get("mechanics") or {}
        if set(zm) != set(tm):
            errors.append(f"[{lang}] mechanics 声明键不一致：多 {sorted(set(zm)-set(tm))} / 缺 {sorted(set(tm)-set(zm))}")
        for mid, zd in zm.items():
            td = tm.get(mid)
            if not td:
                continue
            if zd.get("type") != td.get("type"):
                errors.append(f"[{lang}] mechanics.{mid}: type 不一致")
                continue
            if zd.get("type") == "journey":
                # journey 的定稿文案（title/instruction/… 及其 *Pinyin 标注）是各语言自己的内容：
                # 中文文案与拼音不进译文包，英文包也不必复制中文——只比机制字段
                for k in ("kind", "next"):
                    if zd.get(k) != td.get(k):errors.append(f"[{lang}] mechanics.{mid}: journey {k} 不一致")
                continue
            if zd.get("type") in ("otter-naming", "otter-play"):
                for k in ("kind", "next", "achievement", "mapFile", "assetBase", "freeInputNext"):
                    if zd.get(k) != td.get(k):errors.append(f"[{lang}] mechanics.{mid}: {k} 不一致")
                if [c.get("next") for c in zd.get("choices",[])] != [c.get("next") for c in td.get("choices",[])]:
                    errors.append(f"[{lang}] mechanics.{mid}: choices.next 不一致")
                continue
            if zd.get("type") != "collect":
                continue
            for k in ("required", "next", "achievement", "takaSkin", "bounds", "bypass", "glass", "station"):
                if zd.get(k) != td.get(k):
                    errors.append(f"[{lang}] mechanics.{mid}: {k} 不一致")
            _validate_collect_items(zd.get("items", []), td.get("items", []),
                                    f"[{lang}] mechanics.{mid}", errors)
        # 成就/词条 id 集合一致
        if {a["id"] for a in tr.get("achievements", [])} != {a["id"] for a in pack["achievements"]}:
            errors.append(f"[{lang}] 成就 id 集合不一致")
        for a in tr.get("achievements",[]):
            original = next((z for z in pack["achievements"] if z["id"] == a["id"]),None)
            if original and any(original.get(k) != a.get(k) for k in ("unlockScene","unlockEvent")):
                errors.append(f"[{lang}] 成就 {a['id']} 解锁条件不一致")
        zids = {e["id"] for e in pack.get("codex", {}).get("entries", [])}
        tids = {e["id"] for e in tr.get("codex", {}).get("entries", [])}
        if zids != tids:
            errors.append(f"[{lang}] codex 词条 id 不一致 zh={sorted(zids)} {lang}={sorted(tids)}")
        else:
            for te in tr.get("codex", {}).get("entries", []):
                ze = next(e for e in pack["codex"]["entries"] if e["id"] == te["id"])
                if te.get("image") != ze.get("image"):
                    errors.append(f"[{lang}] 词条 {te['id']} 图片路径不一致")
        # 声线 id 值集合一致（键是角色显示名，允许不同语言）
        if set(tr.get("speakers", {}).values()) != set(pack["speakers"].values()):
            errors.append(f"[{lang}] speakers 声线值集合不一致")
        # 长文本软告警：译文超中文 2.5 倍（打字机/排版风险）
        for sid, ts in tscenes.items():
            zl = len(scenes.get(sid, {}).get("text", ""))
            if zl and len(ts.get("text", "")) > zl * 2.5:
                warn.append(f"[{lang}] {sid}: 译文长度 {len(ts['text'])} 超中文 {zl} 的 2.5 倍")

    # --- 9. 绘本模式 book 字段（2026-08-31）---
    BUILTIN_ACTORS = {"light", "coral", "deep", "shell", "sun", "waves", "screen", "green", "door",
                      "mic", "pixel-taka",
                      "grass", "cat", "bee", "butterfly"}  # 引擎内置 hotspot/收集件（2026-09 第四章收集物；2026-10-03 补 mic/pixel-taka 与 PIECES 表对齐）
    for actor, rel in characters.items():
        if not rel.endswith(".svg"):
            errors.append(f"characters.{actor}: 只支持 .svg（{rel}）")
        elif not os.path.exists(os.path.join(pack_dir, rel)):
            errors.append(f"characters.{actor}: 文件不存在 {rel}")
    for sid, sc in scenes.items():
        book = sc.get("book")
        if not book:
            continue
        n_choices = len(sc.get("choices", []))
        art = book.get("art")
        if art and not os.path.exists(os.path.join(pack_dir, art)):
            errors.append(f"{sid}: book.art 文件不存在 {art}")
        seen_choice = set()
        for h in book.get("hotspots", []):
            region = h.get("artTarget")
            if region is not None:
                if not isinstance(region, dict) or set(region) != {"x", "y", "width", "height"}:
                    errors.append(f"{sid}: artTarget 必须声明 x/y/width/height")
                elif any(isinstance(v, bool) or not isinstance(v, (int, float)) or not 0 <= v <= 100 for v in region.values()):
                    errors.append(f"{sid}: artTarget 必须使用 0..100 原画坐标")
                elif region["width"] <= 0 or region["height"] <= 0:
                    errors.append(f"{sid}: artTarget 宽高必须大于零")
            ci = h.get("choice")
            if ci is None or not isinstance(ci, int) or ci < 0 or ci >= n_choices:
                errors.append(f"{sid}: hotspot.choice={ci} 越界（本场景只有 {n_choices} 个选项）")
            elif ci in seen_choice:
                errors.append(f"{sid}: hotspot.choice={ci} 重复")
            else:
                seen_choice.add(ci)
            actor = h.get("actor", "")
            if actor not in characters and actor not in BUILTIN_ACTORS:
                errors.append(f"{sid}: hotspot actor「{actor}」未在 characters 注册，也不是内置件 {sorted(BUILTIN_ACTORS)}")
        # 常驻角色（非交互演出件）：actor 注册检查，与 hotspot 同一套规则
        for a in book.get("actors", []):
            actor = a.get("actor", "")
            if actor not in characters and actor not in BUILTIN_ACTORS:
                errors.append(f"{sid}: 常驻角色 actor「{actor}」未在 characters 注册，也不是内置件 {sorted(BUILTIN_ACTORS)}")
            for k in ("x", "y"):
                if not isinstance(a.get(k), (int, float)):
                    errors.append(f"{sid}: 常驻角色「{actor}」缺 {k} 坐标")
        # v2 横屏绘本显式镜头（book.camera）
        if fv >= 2:
            _validate_camera(book, f"{sid}: book", errors)

    # Optional picture interactions preserve original choices and have no energy cost.
    touch_kinds={"taka","clean","wave","recording","seaweed","call","mist","room","replay","magnet","bell","boat","torch","arms","wire"}
    for sid, sc in scenes.items():
        touch_ids=set()
        for it in sc.get("interactions",[]):
            if not isinstance(it,dict):errors.append(f"{sid}: interaction 必须是对象");continue
            if not it.get("id") or it["id"] in touch_ids:errors.append(f"{sid}: interaction id 缺失/重复")
            touch_ids.add(it.get("id"))
            if it.get("kind") not in touch_kinds:errors.append(f"{sid}: interaction kind 未注册")
            for k in ("x","y"):
                if k in it and (not isinstance(it[k],(int,float)) or not 0<=it[k]<=100):errors.append(f"{sid}: interaction {k} 必须在 0..100")
            if it.get("actor") and it["actor"] not in characters and it["actor"] not in BUILTIN_ACTORS:errors.append(f"{sid}: interaction actor 未注册")
            errors.extend(validate_interaction_policy(it, f"{sid}/{it.get('id')}", characters, BUILTIN_ACTORS))
            arm = it.get("armContact")
            if isinstance(arm, dict):
                if arm.get("actor") not in [a.get("actor") for a in sc.get("book", {}).get("actors", [])]:
                    errors.append(f"{sid}: armContact.actor 必须在本场景 book.actors 中呈现")
                pages = sc.get("verticalPages") or [{"text": line} for line in sc.get("text", "").splitlines() if line.strip()]
                beat_count = sum(len(p.get("stream") or [None]) for p in pages)
                if isinstance(arm.get("response"), int) and arm["response"] >= beat_count:
                    errors.append(f"{sid}: armContact.response 超出叙事拍范围")

    sound_kinds={"water","wipe","wind","propeller","splash","whale","bell","magnet","metal","arm","connect","scan","recorder","screen","door"}
    for sid,sc in scenes.items():
        cue_ids=set()
        for cue in sc.get("sounds",[]):
            if not isinstance(cue,dict):errors.append(f"{sid}: sound 必须是对象");continue
            if not isinstance(cue.get("id"),str) or not cue["id"] or cue["id"] in cue_ids:errors.append(f"{sid}: sound id 缺失/重复")
            cue_ids.add(cue.get("id"))
            if cue.get("kind") not in sound_kinds:errors.append(f"{sid}: sound kind 未注册")
            if not isinstance(cue.get("match"),str) or not cue["match"].strip():errors.append(f"{sid}: sound match 必须为非空的朗读片段文本")

    # --- 9.4 可选呈现协议 presentation.portrait/landscape：只在基准包跑，译文包无 parity ---
    _validate_presentation(pack, scenes, characters, BUILTIN_ACTORS, errors)

    # --- 9.5 玩法声明（mechanics，2026-10-03 组件化；原 collect 节点检查平移至此）---
    ach_ids = {a["id"] for a in pack["achievements"]}
    codex_entry_ids = {e["id"] for e in (pack.get("codex") or {}).get("entries", [])}
    voice_ids = set(pack.get("speakers", {}).values())
    mechanics = pack.get("mechanics") or {}
    for mid, decl in mechanics.items():
        dtype = decl.get("type")
        if dtype not in KNOWN_MECHANIC_TYPES:
            errors.append(f"mechanics.{mid}: 未注册的玩法类型「{dtype}」（校验器/播放器 registry 均不认识）")
            continue
        # 拼音标注（2026-10-30 Task 2）：<field>Pinyin 兄弟键（如 journey 的 title/instruction/continue）+ items[].labelPinyin
        errors.extend(_validate_pinyin_siblings(decl, f"mechanics.{mid}"))
        for item in decl.get("items") or []:
            if isinstance(item, dict) and "labelPinyin" in item:
                errors.extend(_validate_pinyin_annotation(item.get("label", ""), item["labelPinyin"],
                                                          f"mechanics.{mid}/items[{item.get('id')}].labelPinyin"))
        if dtype == "journey":
            if decl.get("kind") not in ("ascent", "whale-ride"):errors.append(f"mechanics.{mid}: journey kind 未注册")
            if decl.get("next") not in scenes:errors.append(f"mechanics.{mid}: journey next 不存在")
            continue
        if dtype in ("otter-naming", "otter-play"):
            if dtype == "otter-play" and decl.get("kind") not in ("lamp","maze","material","g","h","ripple"):
                errors.append(f"mechanics.{mid}: kind 未注册")
            if decl.get("next") not in scenes:
                errors.append(f"mechanics.{mid}: next 不存在")
            if decl.get("freeInputNext") and decl["freeInputNext"] not in scenes:
                errors.append(f"mechanics.{mid}: freeInputNext 不存在")
            for file_key in ("dataFile", "mapFile"):
                rel=decl.get(file_key, "")
                if not isinstance(rel,str) or not rel or os.path.isabs(rel) or ".." in rel.split("/") or not os.path.isfile(os.path.join(pack_dir,rel)):
                    errors.append(f"mechanics.{mid}: {file_key} 无效或文件缺失")
            if decl.get("achievement") and decl["achievement"] not in ach_ids:
                errors.append(f"mechanics.{mid}: achievement 不存在")
            for choice in decl.get("choices",[]):
                if choice.get("next") not in scenes: errors.append(f"mechanics.{mid}: choices.next 不存在")
            continue
        if dtype != "collect":
            continue
        items = decl.get("items") or []
        if not items:
            errors.append(f"mechanics.{mid}: collect 缺少 items")
        if not isinstance(decl.get("required", 0), int) or decl["required"] < 1:
            errors.append(f"mechanics.{mid}: collect.required 必须 >=1")
        if decl.get("next") not in scenes:
            errors.append(f"mechanics.{mid}: collect.next 指向不存在的场景 {decl.get('next')}")
        ach = decl.get("achievement")
        if ach and ach not in ach_ids:
            errors.append(f"mechanics.{mid}: collect.achievement「{ach}」不在成就表")
        skin = decl.get("takaSkin")
        if skin and skin not in characters and skin not in BUILTIN_ACTORS:
            errors.append(f"mechanics.{mid}: takaSkin「{skin}」未在 characters 注册，也不是内置件 {sorted(BUILTIN_ACTORS)}")
        b = decl.get("bounds")
        if b is not None and (not isinstance(b, dict) or any(not isinstance(b.get(k), (int, float)) for k in ("cx", "cy", "rx", "ry"))):
            errors.append(f"mechanics.{mid}: bounds 必须是含 cx/cy/rx/ry 数值的椭圆（禁入区）")
        bp = decl.get("bypass")
        if bp is not None and (not isinstance(bp, list) or not all(
                isinstance(p, (list, tuple)) and len(p) == 2 and all(isinstance(v, (int, float)) for v in p) for p in bp)):
            errors.append(f"mechanics.{mid}: bypass 必须是 [x,y] 点列表（绕行点）")
        col_ids: set[str] = set()
        for it in items:
            if not it.get("id") or it.get("id") in col_ids:
                errors.append(f"mechanics.{mid}: 收集物 id 缺失或重复: {it.get('id')}")
            col_ids.add(it.get("id"))
            actor = it.get("actor", "")
            if actor not in characters and actor not in BUILTIN_ACTORS:
                errors.append(f"mechanics.{mid}: 收集物 actor「{actor}」未在 characters 注册，也不是内置件 {sorted(BUILTIN_ACTORS)}")
            for k in ("x", "y"):
                if not isinstance(it.get(k), (int, float)):
                    errors.append(f"mechanics.{mid}: 收集物「{it.get('id')}」缺 {k} 坐标")
            # --- 海底农场闭环字段（2026-09-07 spec）---
            obs = it.get("observe") or []
            if not obs or any(not o.get("who") or not o.get("line") for o in obs):
                errors.append(f"mechanics.{mid}: 收集物「{it.get('id')}」observe 缺失或缺 who/line")
            else:
                for o in obs:
                    if o["who"] not in voice_ids and o["who"] not in BUILTIN_ACTORS:
                        errors.append(f"mechanics.{mid}: 收集物「{it.get('id')}」observe.who「{o['who']}」不在 speakers 声线表/内置件")
            if not it.get("facts") or any(not f.strip() for f in it["facts"]):
                errors.append(f"mechanics.{mid}: 收集物「{it.get('id')}」facts 缺失或为空")
            tags = it.get("tags") or {}
            pool, correct, pick = tags.get("pool") or [], tags.get("correct") or [], tags.get("pick", 0)
            if len(pool) < 3:
                errors.append(f"mechanics.{mid}: 收集物「{it.get('id')}」tags.pool 至少 3 枚")
            if not correct or not set(correct) <= set(pool):
                errors.append(f"mechanics.{mid}: 收集物「{it.get('id')}」tags.correct 必须非空且 ⊆ pool")
            if not isinstance(pick, int) or pick < 1 or pick > len(correct):
                errors.append(f"mechanics.{mid}: 收集物「{it.get('id')}」tags.pick 必须在 1..len(correct) 内")
            cxid = it.get("codexId")
            if not cxid or cxid not in codex_entry_ids:
                errors.append(f"mechanics.{mid}: 收集物「{it.get('id')}」codexId「{cxid}」不在 codex.entries")
    for sid, sc in scenes.items():
        if not sc.get("mechanic"):
            continue
        if sc["mechanic"] not in mechanics:
            errors.append(f"{sid}: mechanic 引用了不存在的声明 {sc['mechanic']}")
        if sc.get("choices"):
            errors.append(f"{sid}: mechanic 场景不应有普通 choices（玩法是唯一推进）")

    for w in warn:
        print("WARN:", w)
    return errors


def main():
    pack_dir = sys.argv[1] if len(sys.argv) > 1 else "content/stories/ch01-wind"
    errors = validate(pack_dir)
    if errors:
        for e in errors:
            print("ERR :", e)
        print(f"✗ {len(errors)} 个错误")
        sys.exit(1)
    print(f"✓ 故事包校验通过: {pack_dir}")


if __name__ == "__main__":
    main()
