# -*- coding: utf-8 -*-
"""図鑑のトーンの規格 (2026-12-14) の写し。正本は shared/character-library/gen.py の tone_color・tone_body。
色相は変えず、鮮やかさと明るさだけを図鑑と同じ幅へ寄せる。gen.py の式や数字を変えたら、ここも合わせる (build.py が図鑑の絵と照合する)。"""
import re
TONE_C_HI, TONE_C_K, TONE_C_LO, TONE_C_MIN, TONE_C_UP = 0.14, 0.3, 0.07, 0.025, 0.5
TONE_L_LO, TONE_L_K, TONE_L_DARK = 0.5, 0.5, 0.4
TONE_C_YEL, TONE_YEL_H, TONE_YEL_W = 0.035, 85, 50   # 黄の上乗せ・中心の色相 (度)・幅 (度)
def _oklch(h):
    import math
    h = h.lstrip('#'); h = ''.join(c * 2 for c in h) if len(h) == 3 else h
    r, g, b = [(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4) for v in (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))]
    l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) ** (1 / 3)
    m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) ** (1 / 3)
    s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) ** (1 / 3)
    L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
    bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    return L, math.hypot(a, bb), math.atan2(bb, a)
def _oklch_rgb(L, c, hr):
    import math
    a, b = c * math.cos(hr), c * math.sin(hr)
    l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
    lin = (4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
           -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
           -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
    return [(12.92 * v if v <= 0.0031308 else 1.055 * max(v, 0) ** (1 / 2.4) - 0.055) for v in lin]
_TONE_MEMO = {}
def tone_color(h):
    """色 1 つをトーンの規格へ寄せる。規格の中にある色はそのまま返す。"""
    key = h.lower()
    if key in _TONE_MEMO: return _TONE_MEMO[key]
    out = h
    if re.fullmatch(r'#(?:[0-9a-f]{3}|[0-9a-f]{6})', key):
        L, c, hr = _oklch(key); L2, c2 = L, c
        import math
        d = abs((math.degrees(hr) - TONE_YEL_H + 180) % 360 - 180)
        hi = TONE_C_HI + (TONE_C_YEL * math.cos(d / TONE_YEL_W * math.pi / 2) ** 2 if d < TONE_YEL_W else 0)
        if c > hi: c2 = hi + (c - hi) * TONE_C_K
        elif TONE_C_MIN <= c < TONE_C_LO and 0.4 < L < 0.9: c2 = TONE_C_LO - (TONE_C_LO - c) * TONE_C_UP
        if c >= 0.04 and L < TONE_L_LO: L2 = TONE_L_LO - (TONE_L_LO - L) * TONE_L_K
        elif c < 0.04 and L < TONE_L_DARK: L2 = TONE_L_DARK - (TONE_L_DARK - L) * TONE_L_K   # 黒に近い面は濃い灰まで
        if (L2, c2) != (L, c):
            rgb = _oklch_rgb(L2, c2, hr)
            while (min(rgb) < -0.002 or max(rgb) > 1.002) and c2 > 0.005:   # 画面に出せない色は鮮やかさを下げて収める
                c2 *= 0.98; rgb = _oklch_rgb(L2, c2, hr)
            out = '#%02x%02x%02x' % tuple(round(min(max(v, 0), 1) * 255) for v in rgb)
    _TONE_MEMO[key] = out
    return out
def tone_body(body, ink):
    keep = (ink or '').lower()
    return re.sub(r'((?:fill|stroke|stop-color)=")(#[0-9a-fA-F]{3,6})(")', lambda m: m.group(0) if m.group(2).lower() == keep else m.group(1) + tone_color(m.group(2)) + m.group(3), body)
