"""tools/deck_text_diff.py 시험 — 원본 글자가 결과에 남았는지 대조한다."""
import os
import sys
import tempfile
import unittest

from pptx import Presentation
from pptx.util import Inches

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "tools"))
import deck_text_diff  # noqa: E402


def make(path, slides):
    prs = Presentation()
    for texts in slides:
        s = prs.slides.add_slide(prs.slide_layouts[6])
        for i, t in enumerate(texts):
            if isinstance(t, list):  # 표
                tbl = s.shapes.add_table(len(t), len(t[0]), Inches(1), Inches(3), Inches(6), Inches(1)).table
                for r, row in enumerate(t):
                    for c, v in enumerate(row):
                        tbl.cell(r, c).text = v
            else:
                s.shapes.add_textbox(Inches(1), Inches(0.5 + i), Inches(6), Inches(0.6)).text_frame.text = t
    prs.save(path)


class TextDiffTest(unittest.TestCase):
    def test_missing_and_added(self):
        d = tempfile.mkdtemp()
        a, b = os.path.join(d, "a.pptx"), os.path.join(d, "b.pptx")
        make(a, [["팀장 리더십 과정", "교육 대상: 신임 팀장 20명", [["모듈", "시간"], ["피드백", "3H"]]], ["문의: 홍길동", "3"]])
        # 띄어쓰기·장 나눔은 달라도 되고, '문의: 홍길동' 이 빠졌고 GM 한 줄이 늘었다
        make(b, [["팀장  리더십과정"], ["교육 대상:신임 팀장 20명", "모듈 시간 피드백 3H"], ["팀장의 대화가 성과를 바꿉니다"]])
        r = deck_text_diff.compare(a, b)
        self.assertEqual(r["slides"], [2, 3])
        self.assertEqual(r["missing"], ["문의: 홍길동"])
        self.assertIn("팀장의 대화가 성과를 바꿉니다", r["added"])
        self.assertNotIn("3", r["missing"], "쪽번호 같은 숫자뿐인 문단은 무시")


if __name__ == "__main__":
    unittest.main()
