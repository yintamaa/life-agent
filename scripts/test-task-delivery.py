import runpy
import tempfile
import unittest
from pathlib import Path

check = runpy.run_path(str(Path(__file__).with_name("check-task-history.py")))["delivery_errors"]
row = "| TASK-999 | 接入工具 | completed | P1 |"
passed = "## 正式验收\n- 续聊 | v1 | 工作台 | 同线程收到回复 | 登录后重试成功 | 通过\n"


class DeliveryTest(unittest.TestCase):
    def test_scope_and_new_results(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertFalse(check(row, row, root))
            self.assertFalse(check(row.replace("completed", "in_progress"), "", root))
            self.assertTrue(check(row, "", root))
            file = root / "TASK-999.md"
            for text in ["", "## 正式验收\n", passed + "- 工具二 | v2 | 入口 | 失败 | 待验证 | 受阻",
                         passed + "\n## 正式验收\n- 通过", passed.replace("v1", " ")]:
                file.write_text(text)
                self.assertTrue(check(row, "", root))
            file.write_text(passed + "- 新建 | v1 | 工作台 | 收到回复 | 重启后恢复 | 通过")
            self.assertFalse(check(row, "", root))


if __name__ == "__main__":
    unittest.main()
