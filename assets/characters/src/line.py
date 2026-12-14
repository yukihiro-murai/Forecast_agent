# -*- coding: utf-8 -*-
"""図鑑の体の中の線の規格・線の端の規格 (2026-12-14) の写し。正本は shared/character-library/gen.py の line_step・line_body。
面を持たない線の太さを、仕上がりで 5 段のいちばん近い段へ寄せる。gen.py の式や数字を変えたら、ここも合わせる。"""
import re
LINE_STEPS, LINE_MAX = (1.5, 2.0, 2.6, 3.4, 4.4), 5.0
def line_step(w):
    """仕上がりの太さ w を規格の段へ。LINE_MAX より太ければそのまま。"""
    if w > LINE_MAX: return w
    import math
    return min(LINE_STEPS, key=lambda t: abs(math.log(w / t)))
def line_body(body, s, s0):
    """s = 枠の拡縮率、s0 = 段を決めるときの拡縮率 (図鑑の line.json の値)"""
    def el(m):
        tag = m.group(0)
        st = re.search(r'stroke="([^"]+)"', tag); fl = re.search(r'fill="([^"]+)"', tag)
        if not st or st.group(1) == 'none' or (fl and fl.group(1) != 'none'): return tag   # 線が無い / 面がある (輪郭線か、面を太らせる線)
        wm = re.search(r'stroke-width="([^"]+)"', tag); w = float(wm.group(1)) if wm else 1.0
        t = line_step(w * s0)   # 段は line.json に控えた拡縮率で決める (線を変えると枠が少し動き、境目の線が行き来して収束しなくなるため)
        if abs(t - w * s) >= 0.05:
            v = f'{t / s:.2f}'.rstrip('0').rstrip('.')
            tag = re.sub(r'stroke-width="[^"]+"', f'stroke-width="{v}"', tag) if wm else tag.replace('stroke=', f'stroke-width="{v}" stroke=', 1)
        # 線の端の規格 (2026-12-14): 線の端と角は丸。LINE_MAX より太い線は形なので変えない。点線は変えない
        if t <= LINE_MAX and 'stroke-dasharray' not in tag:
            for a in ('stroke-linecap', 'stroke-linejoin'):
                if a in tag: tag = re.sub(a + r'="[^"]+"', a + '="round"', tag)
                else: tag = re.sub(r'\s*/?>$', lambda e: f' {a}="round"' + e.group(0).lstrip(), tag)
        return tag
    return re.sub(r'<(?:path|circle|rect|ellipse|polygon|polyline|line)\b[^>]*>', el, body)
