"""macOS CoreFoundation 拼音候选，仅供内容审核，不可视为定稿。"""
import ctypes
import re

class PinyinCandidates:
    def __init__(self):
        self.cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
        ptr = ctypes.c_void_p
        for name, args, result in (
            ('CFStringCreateWithCString', [ptr, ctypes.c_char_p, ctypes.c_uint32], ptr),
            ('CFStringCreateMutableCopy', [ptr, ctypes.c_long, ptr], ptr),
            ('CFStringTransform', [ptr, ptr, ptr, ctypes.c_bool], ctypes.c_bool),
            ('CFStringGetCString', [ptr, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32], ctypes.c_bool),
            ('CFRelease', [ptr], None),
        ):
            func = getattr(self.cf, name)
            func.argtypes, func.restype = args, result
        self.transform = ptr.in_dll(self.cf, 'kCFStringTransformMandarinLatin')

    def transform_run(self, text):
        source = self.cf.CFStringCreateWithCString(None, text.encode('utf-8'), 0x08000100)
        result = self.cf.CFStringCreateMutableCopy(None, 0, source)
        try:
            if not self.cf.CFStringTransform(result, None, self.transform, False):
                raise ValueError(f'拼音转换失败: {text}')
            buf = ctypes.create_string_buffer(max(256, len(text.encode('utf-8')) * 32))
            if not self.cf.CFStringGetCString(result, buf, len(buf), 0x08000100):
                raise ValueError(f'拼音转换结果过长: {text}')
            syllables = buf.value.decode('utf-8').split()
            if len(syllables) != len(text):
                raise ValueError(f'拼音数量不匹配: {text}')
            return syllables
        finally:
            self.cf.CFRelease(result)
            self.cf.CFRelease(source)

    def for_text(self, text):
        result = [None] * len(text)
        for match in re.finditer(r'[\u4e00-\u9fff]+', text):
            result[match.start():match.end()] = self.transform_run(match.group())
        return result
