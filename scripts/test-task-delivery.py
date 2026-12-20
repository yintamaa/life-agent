import runpy
import tempfile
import unittest
from pathlib import Path

audit = runpy.run_path(str(Path(__file__).with_name("check-task-history.py")))
check = audit["delivery_errors"]
coverage = audit["coverage_errors"]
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
            journey = "## 用户路径\n- 续聊 | 已有话题 | 继续交流\n## 主动复验\n- 续聊 | 重启 | 回到原话题 | 追问成功 | 通过\n"
            for text in ["", "## 正式验收\n", passed + "- 工具二 | v2 | 入口 | 失败 | 待验证 | 受阻",
                         passed + "\n## 正式验收\n- 通过", passed.replace("v1", " ")]:
                file.write_text(journey + text)
                self.assertTrue(check(row, "", root))
            file.write_text(journey + passed + "- 新建 | v1 | 工作台 | 收到回复 | 重启后恢复 | 通过")
            self.assertFalse(check(row, "", root))


class AgentCoverageTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.tools = {"codex", "new"}
        self.states = {"TASK-999": "in_progress"}
        self.features = sorted(audit["LEGACY_FEATURES"])
        self.table = """| 验收项 | 功能任务 | codex | new |
| --- | --- | --- | --- |
| 接入任务 | — | 存量 | TASK-999 |
""" + "".join(f"| {name} | 存量 | 待验 | 受阻 |\n" for name in self.features)

    def errors(self, table):
        return coverage(table, self.tools, self.states, self.root)

    def test_missing_scope(self):
        self.assertFalse(self.errors(self.table))
        for table in [self.table.replace("受阻", "", 1), self.table.replace("受阻", "跳过", 1),
                      self.table.replace("TASK-999", "存量"), self.table.replace("TASK-999", "TASK-001"),
                      self.table.replace("new", "codex"), self.table.replace("小刺新话题与追问", "普通会话"),
                      self.table + "| 新功能 | 存量 | 待验 | 待验 |"]:
            self.assertTrue(self.errors(table))
        self.tools.add("forgotten")
        self.assertTrue(self.errors(self.table))

    def test_completion_needs_matching_receipts(self):
        self.states["TASK-999"] = "completed"
        self.assertTrue(self.errors(self.table))
        table = self.table.replace("受阻", "通过 TASK-999")
        context = self.root / "TASK-999.md"
        context.write_text(passed)
        self.assertTrue(self.errors(table))
        receipts = "## 正式验收\n" + "".join(
            f"- new / {name} | v1 | 工作台 | 收到回复 | 重连成功 | 通过\n" for name in self.features)
        context.write_text(receipts)
        self.assertFalse(self.errors(table))
        for invalid in [receipts.replace("重连成功", "待验", 1), receipts.replace("new /", "codex /", 1),
                        receipts + passed, receipts + receipts.splitlines(keepends=True)[1]]:
            context.write_text(invalid)
            self.assertTrue(self.errors(table))

    def test_new_feature_must_cover_existing_agents(self):
        table = self.table + "| 新功能 | TASK-1000 | 缺口 | 部分 |"
        self.states["TASK-1000"] = "blocked"
        self.assertFalse(self.errors(table))
        self.states["TASK-1000"] = "completed"
        errors = self.errors(table)
        for name in self.tools:
            self.assertTrue(any(name + " / 新功能" in error for error in errors))


class JourneyTest(unittest.TestCase):
    plan = "## 用户路径\n- 手机配对 | 默认启动 | 手机上完成第一件事\n"
    review = "## 主动复验\n- 手机配对 | 新装连接 | 重装后连接成功 | 重开仍能使用 | 通过\n"
    receipt = passed.replace("续聊", "手机配对")

    def test_journey(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            def errors(text, current=row, old=""):
                (root / "TASK-999.md").write_text(text)
                return check(current, old, root)

            full = self.plan + self.review + self.receipt
            self.assertFalse(errors(full))
            self.assertFalse(errors("", row, row))
            self.assertFalse(errors("", row.replace("completed", "in_progress")))
            for case in (
                passed, self.plan + self.receipt, self.plan + self.review + passed,
                full.replace("默认启动", "TODO"), full.replace("重开仍能使用", "待验证"),
                full + self.review.replace("通过", "受阻") + self.receipt,
                full + self.review.replace("手机配对", "下载") + self.receipt,
                full + self.plan.replace("手机配对", "下载") + self.review + self.receipt,
                full + passed,
            ):
                with self.subTest(case=case):
                    self.assertTrue(errors(case))
            self.assertFalse(errors(full.replace("通过", "受阻") + self.review + self.receipt))


if __name__ == "__main__":
    unittest.main()
