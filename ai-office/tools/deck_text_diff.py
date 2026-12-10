"""원본 PPT 와 디자인만 바꾼 PPT 의 글자를 대조한다 (내용 보존 확인용, 읽기만 함).

사용: python deck_text_diff.py <원본.pptx> <결과.pptx>
출력(JSON 한 줄): {"original": 문단 수, "result": 문단 수, "missing": [...], "added": [...], "slides": [원본 장수, 결과 장수]}
- missing: 원본에 있었는데 결과 어디에도 없는 문단 (띄어쓰기·줄바꿈 차이는 무시)
- added  : 결과에 새로 생긴 문단 (GM 한 줄·쪽번호 등 — 사람이 확인)
"""
import json
import re
import sys

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE

SKIP = re.compile(r"^[\d\s/.\-–·|]*$")  # 쪽번호·구분 기호뿐인 짧은 문단 (긴 전화번호 등은 대조)


def _norm(s):
    return re.sub(r"\s+", "", s or "").replace("\u200b", "")


def _shape_paras(shape):
    if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
        for s in shape.shapes:
            yield from _shape_paras(s)
        return
    if getattr(shape, "has_table", False) and shape.has_table:
        for row in shape.table.rows:
            for cell in row.cells:
                for p in cell.text_frame.paragraphs:
                    yield "".join(r.text for r in p.runs)
        return
    if getattr(shape, "has_text_frame", False) and shape.has_text_frame:
        for p in shape.text_frame.paragraphs:
            yield "".join(r.text for r in p.runs)


def paragraphs(path):
    prs = Presentation(path)
    out = []
    for slide in prs.slides:
        for shape in slide.shapes:
            for t in _shape_paras(shape):
                t = t.strip()
                if t and not (len(t) <= 7 and SKIP.match(t)):
                    out.append(t)
    return out, len(prs.slides)


def compare(orig_path, new_path, limit=40):
    orig, n_orig = paragraphs(orig_path)
    new, n_new = paragraphs(new_path)
    new_blob = _norm("".join(new))
    orig_blob = _norm("".join(orig))
    missing, seen = [], set()
    for t in orig:
        k = _norm(t)
        if len(k) < 2 or k in seen:
            continue
        seen.add(k)
        if k not in new_blob:
            missing.append(t)
    added, seen = [], set()
    for t in new:
        k = _norm(t)
        if len(k) < 2 or k in seen:
            continue
        seen.add(k)
        if k not in orig_blob:
            added.append(t)
    return {
        "original": len(orig), "result": len(new), "slides": [n_orig, n_new],
        "missing_count": len(missing), "added_count": len(added),
        "missing": missing[:limit], "added": added[:limit],
    }


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    print(json.dumps(compare(sys.argv[1], sys.argv[2]), ensure_ascii=False))
