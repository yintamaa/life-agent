package io.github.yintamaa.lifeagent.approvals

import io.github.yintamaa.lifeagent.approvals.ApprovalInbox.Reply
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.time.Instant
import java.time.format.DateTimeFormatter
import java.util.concurrent.Executor

// Offline from repository root with JDK 17, zsh and cached Android project dependencies.
// Extract the RUN lines with sed -n 's|^// RUN ||p' and pipe to zsh -f. No Gradle, Android or hub.
// RUN set -eu
// RUN d=$(mktemp -d)
// RUN m="${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2/files-2.1"
// RUN k=$(printf '%s:' "$m"/{org.jetbrains.kotlin/{kotlin-compiler-embeddable/2.0.21,kotlin-stdlib/2.0.21,kotlin-script-runtime/2.0.21,kotlin-reflect/1.6.10},org.jetbrains.intellij.deps/trove4j/1.0.20200330,org.jetbrains.kotlinx/kotlinx-coroutines-core-jvm/1.6.4,org.jetbrains/annotations/13.0}/*/*.jar)
// RUN c=$(printf '%s:' "$m"/{org.jetbrains.kotlin/kotlin-stdlib/2.0.21,org.json/json/20240303,junit/junit/4.13.2,org.hamcrest/hamcrest-core/1.3}/*/*.jar)
// RUN jvm() { "${JAVA_HOME}/bin/java" -XX:-UsePerfData -Duser.home="$d" -Djava.io.tmpdir="$d" "$@"; }
// RUN p=java/io/github/yintamaa/lifeagent/approvals
// RUN jvm -cp "$k" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -jvm-target 17 -cp "$c" android/app/src/{main/$p/ApprovalInbox,test/$p/ApprovalInboxTest}.kt -d "$d/check.jar"
// RUN jvm -cp "$d/check.jar:$c" org.junit.runner.JUnitCore io.github.yintamaa.lifeagent.approvals.ApprovalInboxTest
class ApprovalInboxTest {
    private val start = Instant.parse("2026-12-20T01:00:00Z")
    private var time = start
    private fun row(id: String = "a") = JSONObject()
        .put("id", id).put("task_id", "t1").put("task_title", "离线夹具")
        .put("tool", "Bash").put("input", "echo '一 行'\necho two").put("reason", "需要确认")
        .put("status", "pending").put("decided_by", "")
        .put("created_at", "2026-12-20T09:00:00.123+08:00").put("expires_at", start.plusSeconds(60).toString())

    private class Fake : ApprovalInbox.Client {
        var current = true
        var read: () -> Reply = { Reply(200, "[]") }
        var submit: () -> Reply = { error("Unexpected submission") }
        val gets = mutableListOf<String>()
        val posts = mutableListOf<Pair<String, String>>()
        override fun isCurrent() = current
        override fun get(path: String): Reply {
            gets += path
            return read()
        }
        override fun post(path: String, body: String): Reply {
            posts += path to body
            return submit()
        }
    }

    private val fake = Fake()
    private val work = ArrayDeque<Runnable>()
    private val inbox = ApprovalInbox(fake, Executor { work.addLast(it) }, Executor { it.run() }) { time }
    private val screen get() = inbox.screen
    private fun runNext() = work.removeFirst().run()
    private fun load(vararg items: JSONObject) {
        val response = JSONArray().apply { items.forEach { put(it) } }.toString()
        fake.read = { Reply(200, response) }
        inbox.refresh()
        runNext()
    }
    private fun decide(allow: Boolean) {
        inbox.confirm(inbox.review(screen.items.single(), allow)!!, commandChecked = allow)
        runNext()
    }

    @Test fun mapsPendingFieldsWithoutParsingOrShorteningInput() {
        val longInput = "line\n".repeat(2000) + "end"
        load(row(), row("b").put("task_title", "").put("input", longInput).put("tool", "Write"),
            row("c").apply { remove("task_title") }.put("input", "partial…"),
            row("d").put("status", "denied"), row("e").put("status", "expired"))
        assertEquals(listOf("/api/approvals?pending=1"), fake.gets)
        assertEquals(3, screen.items.size)
        assertEquals(ApprovalInbox.Item("a", "t1", "离线夹具", "Bash", "echo '一 行'\necho two",
            "需要确认", start.plusMillis(123), start.plusSeconds(60)), screen.items[0])
        assertEquals(longInput, screen.items[1].input)
        assertTrue(screen.items[1].caution.contains("路径"))
        assertEquals("", screen.items[2].taskTitle)
        assertTrue(screen.items[2].caution.contains("截断"))
    }

    @Test fun missingInputContentCannotBeApproved() {
        load(row().put("input", " "))
        assertNull(inbox.review(screen.items.single(), true))
        assertNotNull(inbox.review(screen.items.single(), false))
    }

    @Test fun malformedListsAreNotEmptySuccessAndDoNotExposeRawResponses() {
        for (body in listOf("proxy login", "{}", "[{}]", "[${row().put("input", 42)}]",
            "[${row().put("id", "..")}]", "[${row().put("expires_at", "bad")}]", "[${row()},${row()}]")) {
            fake.read = { Reply(200, body) }
            inbox.refresh()
            runNext()
            assertTrue(screen.error.isNotEmpty() && !screen.error.contains("proxy login"))
            assertTrue(screen.items.isEmpty())
        }
        load()
        assertTrue(screen.items.isEmpty() && !screen.busy && screen.error.isEmpty())
    }

    @Test fun loadingAndReadErrorsAllowRetry() {
        fake.read = { throw IOException() }
        inbox.refresh()
        inbox.refresh()
        assertTrue(screen.busy)
        assertEquals(1, work.size)
        runNext()
        assertTrue(screen.error.contains("网络"))
        fake.read = { Reply(403, "private") }
        inbox.refresh()
        runNext()
        assertTrue(screen.error.contains("403") && !screen.error.contains("private"))
        load(row())
        assertEquals("a", screen.items.single().id)
        assertEquals("", screen.error)
    }

    @Test fun cancelBothChoicesAndIgnoreOldCallbacks() {
        load(row(), row("b"))
        val item = screen.items.first()
        for (allow in listOf(true, false)) {
            val first = inbox.review(item, allow)!!
            assertEquals(if (allow) "批准" else "拒绝", first.verb)
            assertSame(item, first.item)
            assertNull(inbox.review(screen.items.last(), !allow))
            inbox.cancel(first)
            val second = inbox.review(item, allow)!!
            inbox.confirm(first, commandChecked = true)
            inbox.cancel(second)
            inbox.confirm(second, commandChecked = true)
            assertTrue(fake.posts.isEmpty() && work.isEmpty())
        }
        load(row())
        assertNull(inbox.review(item, true)) // Same ID, different list snapshot.
    }

    @Test fun confirmedApprovalIsSingleUseAndRefreshesAfterReceipt() {
        load(row("a/b +?"))
        val item = screen.items.single()
        val choice = inbox.review(item, true)!!
        assertFalse(choice.canConfirm(false))
        assertTrue(choice.canConfirm(true))
        assertTrue(work.isEmpty())
        fake.submit = { Reply(200, row(item.id).put("status", "allowed").toString()) }
        fake.read = { Reply(200, "[]") }
        inbox.confirm(choice)
        assertTrue(work.isEmpty())
        inbox.confirm(choice, commandChecked = true)
        inbox.confirm(choice, commandChecked = true)
        inbox.refresh()
        assertTrue(screen.busy)
        assertNull(inbox.review(item, false))
        assertEquals(1, work.size)
        runNext()
        assertEquals(listOf("/api/approvals/a%2Fb%20%2B%3F" to """{"allow":true}"""), fake.posts)
        assertTrue(screen.notice.contains("已批准") && screen.busy)
        runNext()
        assertEquals(2, fake.gets.size)
        assertTrue(screen.items.isEmpty() && !screen.busy && screen.notice.contains("已批准"))
    }

    @Test fun denialReceiptSurvivesRefreshFailureAndRetryOnlyReads() {
        load(row())
        fake.submit = { Reply(200, row().put("status", "denied").toString()) }
        fake.read = { throw IOException() }
        decide(false)
        runNext()
        assertTrue(screen.notice.contains("已拒绝") && screen.error.isNotEmpty())
        load(row("b"))
        assertEquals("b", screen.items.single().id)
        assertEquals(listOf("/api/approvals/a" to """{"allow":false}"""), fake.posts)
    }

    @Test fun ambiguousResponsesRequireReadAndFreshConfirmation() {
        for (reply in listOf(null, Reply(500, ""), Reply(200, "<html>"), Reply(404, "<html>"),
            Reply(200, """{"id":"a","status":"allowed"}garbage"""),
            Reply(410, """{"approval":{"id":"a","status":"allowed"}}"""),
            Reply(200, """{"id":"wrong","status":"allowed"}"""),
            Reply(200, """{"id":"a","status":"denied"}"""),
            Reply(200, """{"id":"a","status":"pending"}"""),
            Reply(409, """{"approval":{"id":"b","status":"allowed"}}"""))) {
            load(row())
            val count = fake.posts.size
            fake.submit = { reply ?: throw IOException() }
            decide(true)
            inbox.refresh(resuming = true)
            assertTrue(screen.error.contains("无法确认") && screen.items.isEmpty())
            assertTrue(work.isEmpty())
            load(row())
            assertEquals(count + 1, fake.posts.size)
            assertNotNull(inbox.review(screen.items.single(), false)?.also { inbox.cancel(it) })
        }
    }

    @Test fun conflictShowsEffectiveDecisionAndExpiredOrMissingIsNotSuccess() {
        for ((code, status, result) in listOf(
            Triple(409, "denied", "Hub 记录为已拒绝"),
            Triple(409, "allowed", "Hub 记录为已批准"),
            Triple(409, "expired", "过期"),
            Triple(404, "", "找不到"))) {
            val id = "$code-$status"
            load(row(id))
            fake.submit = {
                if (code == 404) Reply(code, """{"error":"not found"}""")
                else Reply(code, """{"approval":{"id":"$id","status":"$status"}}""")
            }
            fake.read = { Reply(200, "[]") }
            decide(true)
            runNext()
            assertTrue(screen.notice.contains(result) && screen.items.isEmpty())
            if (code == 409) {
                assertTrue(screen.notice.contains("节点执行结果未知"))
                load(row(id))
                assertTrue(screen.items.isEmpty())
            } else {
                load(row(id))
                assertEquals(id, screen.items.single().id)
            }
        }
    }

    @Test fun expiryBeforeReviewDuringPromptAndInQueueNeverPosts() {
        load(row())
        val first = screen.items.single()
        time = start.plusSeconds(60)
        assertNull(inbox.review(first, true))
        assertTrue(screen.items.isEmpty())
        time = start
        load(row())
        val choice = inbox.review(screen.items.single(), false)!!
        time = start.plusSeconds(60)
        inbox.confirm(choice)
        assertTrue(work.isEmpty())
        time = start
        load(row())
        inbox.confirm(inbox.review(screen.items.single(), true)!!, commandChecked = true)
        time = start.plusSeconds(61)
        fake.read = { Reply(200, "[]") }
        runNext()
        runNext()
        assertTrue(fake.posts.isEmpty() && screen.items.isEmpty())
    }

    @Test fun changedHubCannotUseOldDecisionOrLateRead() {
        load(row())
        inbox.confirm(inbox.review(screen.items.single(), true)!!, commandChecked = true)
        fake.current = false
        runNext()
        assertTrue(fake.posts.isEmpty() && screen.error.contains("hub"))
        fake.current = true
        fake.read = { fake.current = false; Reply(200, "[${row()}]") }
        inbox.refresh()
        runNext()
        assertTrue(screen.items.isEmpty() && screen.error.contains("hub"))
    }

    @Test fun staleReadCannotReopenFinalDecision() {
        load(row())
        fake.submit = { Reply(200, row().put("status", "allowed").toString()) }
        decide(true)
        runNext() // returns the old pending snapshot
        assertTrue(screen.items.isEmpty())
        load(row(), row("other"))
        assertEquals("other", screen.items.single().id)
    }

    @Test fun promptIdentifiesSameTitleRequestsAndUsesFullContent() {
        val command = "echo abc\n".repeat(500) + "last line"
        load(row(), row("b").put("task_id", "t2").put("input", command))
        for (allow in listOf(true, false)) {
            val choice = inbox.review(screen.items.last(), allow)!!
            val message = choice.message(DateTimeFormatter.ISO_INSTANT)
            for (field in listOf("离线夹具", "任务 t2", "Bash", command, "需要确认",
                "2026-12-20T01:01:00Z", "审批 ID  b")) assertTrue(message.contains(field))
            assertFalse(message.contains("任务 t1"))
            inbox.cancel(choice)
        }
        load(row().apply { remove("task_title") })
        assertEquals("任务 t1", screen.items.single().source)
    }

    @Test fun deadlineClosesOnlyTheExpiredPrompt() {
        load(row(), row("b").put("expires_at", start.plusSeconds(90).toString()))
        val first = inbox.review(screen.items.first(), true)!!
        time = start.plusSeconds(60)
        inbox.expire()
        inbox.confirm(first, commandChecked = true)
        assertTrue(work.isEmpty())
        assertEquals("b", screen.items.single().id)
        assertNotNull(inbox.review(screen.items.single(), true))
    }

    @Test fun opaqueIdentifierIsNotAnOperation() {
        load(row().put("input", "call_123").put("reason", "执行命令"))
        val item = screen.items.single()
        assertNull(inbox.review(item, true))
        assertTrue(item.caution.contains("调用标识"))
        assertNotNull(inbox.review(item, false))
    }

    @Test fun scopeOrSummaryIsInsufficientEvenWithAReason() {
        for ((tool, input) in listOf("Edit" to "/workspace", "Write" to "/tmp/file name",
            "MultiEdit" to "/workspace/file", "Bash" to "echo before…", "Upload" to """{"file":"abc…""")) {
            load(row().put("input", input).put("tool", tool))
            val item = screen.items.single()
            assertNull("$tool $input", inbox.review(item, true))
            val deny = inbox.review(item, false)!!
            assertTrue(item.caution.isNotEmpty())
            assertTrue(deny.message(DateTimeFormatter.ISO_INSTANT).contains(item.caution))
            inbox.cancel(deny)
        }
        assertTrue(fake.posts.isEmpty())
    }

    @Test fun deliveryFailureAfterRecordIsNotProofThatNodeStopped() {
        load(row())
        fake.submit = { Reply(410, """{"approval":{"id":"a","status":"expired"}}""") }
        decide(true)
        val feedback = screen.notice + screen.error
        assertFalse(feedback, feedback.contains("不再等待"))
        assertTrue(feedback.contains("送达结果不明") && feedback.contains("核对任务"))
        assertTrue(work.isEmpty() && screen.verifyDelivery)
        load(row())
        assertEquals("a", screen.items.single().id)
        assertTrue(screen.notice.contains("送达结果不明"))
        assertEquals(1, fake.posts.size)
    }

    @Test fun correctedClockCanRecoverUnsentApproval() {
        load(row())
        inbox.confirm(inbox.review(screen.items.single(), true)!!, commandChecked = true)
        time = start.plusSeconds(61)
        runNext()
        runNext()
        time = start.plusSeconds(10)
        inbox.refresh()
        runNext()
        assertEquals(0, fake.posts.size)
        assertEquals(3, fake.gets.size)
        assertEquals(listOf("a"), screen.items.map { it.id })
        assertNotNull(inbox.review(screen.items.single(), true))
    }

    @Test fun recoveryFlagSurvivesLostReceiptWithoutRestoringIntent() {
        load(row())
        assertFalse(screen.verifyDelivery)
        val choice = inbox.review(screen.items.single(), false)!!
        assertFalse(screen.verifyDelivery)
        fake.submit = { throw IOException() }
        inbox.confirm(choice)
        assertTrue(screen.verifyDelivery) // Activity may be stopped before the reply.
        runNext()
        assertTrue(screen.verifyDelivery)
        val replacement = ApprovalInbox(fake, Executor { work.addLast(it) }, Executor { it.run() }) { time }
        if (screen.verifyDelivery) replacement.restoreUncertainDelivery()
        replacement.refresh(resuming = true)
        replacement.confirm(choice)
        assertTrue(work.isEmpty())
        assertTrue(replacement.screen.error.contains("送达结果不明"))
        fake.read = { Reply(200, "[]") }
        replacement.refresh()
        runNext()
        assertTrue(replacement.screen.notice.contains("核对任务"))
        assertTrue(replacement.screen.verifyDelivery)
        assertEquals(1, fake.posts.size)
        assertEquals(2, fake.gets.size)
    }

    @Test fun toolContextMattersAndCompleteInputsRemainApprovable() {
        val command = "echo call_123"
        load(row("cmd").put("input", command).put("reason", ""),
            row("scope").put("input", command).put("tool", "Edit"),
            row("args").put("input", """{"path":"file","pattern":"call_123"}""").put("tool", "Grep"),
            row("opaque").put("input", "some-unfamiliar-id"),
            row("empty").put("input", "{}").put("tool", "Grep"))
        assertEquals(listOf(true, false, true, false, false), screen.items.map { it.canApprove })
        for (item in screen.items) {
            val decision = inbox.review(item, true)
            assertEquals(item.canApprove, decision != null)
            if (decision != null) inbox.cancel(decision)
        }
        val approve = inbox.review(screen.items[2], true)!!
        assertTrue(approve.canConfirm(false))
        fake.submit = { Reply(200, """{"id":"args","status":"allowed"}""") }
        inbox.confirm(approve)
        inbox.confirm(approve)
        runNext()
        runNext()
        assertEquals(listOf("/api/approvals/args" to """{"allow":true}"""), fake.posts)
        assertFalse(screen.verifyDelivery)
    }

    @Test fun missingDetailsStillAllowExplicitDenialOnce() {
        load(row().put("tool", "Edit").put("input", "call_123"))
        val item = screen.items.single()
        assertFalse(item.canApprove)
        val first = inbox.review(item, false)!!
        inbox.cancel(first)
        inbox.confirm(first)
        assertTrue(work.isEmpty())
        fake.submit = { Reply(200, """{"id":"a","status":"denied"}""") }
        val confirmed = inbox.review(item, false)!!
        assertTrue(confirmed.canConfirm(false))
        inbox.confirm(confirmed)
        inbox.confirm(confirmed)
        runNext()
        runNext()
        assertEquals(listOf("/api/approvals/a" to """{"allow":false}"""), fake.posts)
        assertTrue(screen.items.isEmpty())
    }

    @Test fun checkingOneCommandDoesNotEnableTheNextPrompt() {
        load(row().put("input", "echo call_123"))
        val item = screen.items.single()
        val first = inbox.review(item, true)!!
        assertFalse(first.canConfirm(false))
        assertTrue(first.canConfirm(true))
        inbox.cancel(first)
        val next = inbox.review(item, true)!!
        assertFalse(next.canConfirm(false))
        inbox.confirm(first, commandChecked = true)
        inbox.confirm(next, commandChecked = false)
        assertTrue(work.isEmpty())
        inbox.cancel(next)
        val deny = inbox.review(item, false)!!
        assertTrue(deny.canConfirm(false))
        inbox.cancel(deny)
        assertTrue(work.isEmpty())
    }

    // Drive both buttons through the real inbox. Record the body even if an unsafe
    // candidate incorrectly opens the allow prompt, so failures show the actual POST.
    private fun checkOperation(tool: String, input: String, approvable: Boolean) {
        val id = "item-${fake.gets.size}"
        val label = "$tool $input"
        load(row(id).put("tool", tool).put("input", input))
        val item = screen.items.single()
        val before = fake.posts.size
        val deny = requireNotNull(inbox.review(item, false)) { label }
        assertTrue(deny.canConfirm(false))
        inbox.cancel(deny)
        inbox.confirm(deny)
        assertTrue(work.isEmpty())

        val allow = inbox.review(item, true)
        if (approvable) assertNotNull(label, allow)
        val decision = allow ?: requireNotNull(inbox.review(item, false))
        if (allow != null && tool == "Bash") {
            inbox.confirm(allow, commandChecked = false)
            assertTrue(work.isEmpty())
        }
        assertEquals(before, fake.posts.size)
        fake.submit = {
            val status = if (decision.allow) "allowed" else "denied"
            Reply(200, row(id).put("status", status).toString())
        }
        fake.read = { Reply(200, "[]") }
        repeat(2) { inbox.confirm(decision, commandChecked = true) }
        runNext()
        runNext()
        assertTrue(work.isEmpty())
        assertEquals(label, listOf("/api/approvals/$id" to """{"allow":$approvable}"""), fake.posts.drop(before))
        assertEquals(label, approvable, item.canApprove)
        if (!approvable) {
            assertNull(label, allow)
            assertTrue(label, item.caution.isNotBlank())
        }
    }

    @Test fun notebookPathDoesNotDescribeTheCellChange() {
        checkOperation("NotebookEdit", """{"notebook_path":"/notes/a.ipynb"}""", false)
        checkOperation("NotebookEdit", """{"file_path":"/notes/a.ipynb","id":"i"}""", false)
        checkOperation("NotebookEdit", """{"notebook_path":"/notes/a.ipynb","description":"update"}""", false)
    }

    @Test fun missingBlankNullAndNonStringNotebookTargetsCannotBeApproved() {
        for (value in listOf("{}", """{"id":"abc"}""", """{"notebook_path":null}""",
            """{"notebook_path":""}""", """{"notebook_path":"  "}""", """{"notebook_path":12}""",
            """{"notebook_path":false}""", """{"notebook_path":["a"]}""", """{"notebook_path":{}}""")) {
            checkOperation("NotebookEdit", value, false)
        }
    }

    @Test fun pathsIdentifiersAndUnrecognizedObjectsNeverAuthorizeAnUnknownTool() {
        for (value in listOf("""{"path":"foo bar"}""", """{"file_path":"a.txt"}""",
            """{"call_id":"call 123"}""", """{"id":"x","task_id":"y"}""",
            """{"anything":true}""", """{"path":"file","text":"append"}""")) {
            checkOperation("Unknown", value, false)
        }
    }

    @Test fun customToolDoesNotInheritTheSchemaOfATestFixture() {
        checkOperation("Append", """{"path":"file","text":"call_123"}""", false)
        checkOperation("Other", """{"pattern":"needle","path":"src"}""", false)
    }

    @Test fun structuredArgumentsAreCheckedPerToolWithoutCoercion() {
        for (bad in listOf(JSONObject.NULL, "", "  ", 23, false, JSONArray(), JSONObject())) {
            checkOperation("Grep", JSONObject().put("path", "file").put("pattern", bad).toString(), false)
            checkOperation("Glob", JSONObject().put("path", bad).put("pattern", "*.kt").toString(), false)
            checkOperation("WebSearch", JSONObject().put("query", bad).toString(), false)
        }
        checkOperation("Grep", """{"path":"only a file"}""", false)
        checkOperation("Glob", """{"id":"only an ID"}""", false)
        checkOperation("Glob", """{"pattern":"*.kt","path":"src"}""", true)
        checkOperation("Grep", """{"pattern":"needle"}""", true)
        checkOperation("WebSearch", """{"path":"file","text":"abc"}""", false)
        checkOperation("WebSearch", """{"query":"offline test"}""", true)
    }

    @Test fun goPackageWildcardIsNotTruncation() {
        checkOperation("Bash", "go fmt ./...", true)
        checkOperation("Bash", "go test ./pkg/...", true)
        checkOperation("Bash", "go fmt ./…", false)
    }

    @Test fun shellTestIsNotAJsonArray() {
        checkOperation("Bash", "[ -f build.gradle ] && ./gradlew test", true)
        checkOperation("Bash", """[ "call 123", "file" ]""", false)
        checkOperation("Bash", "[ -f build.gradle", false)
        checkOperation("Bash", """{"command": "echo ok"}""", false)
    }

    @Test fun whitespaceInAPathIsNotCommandEvidence() {
        for (path in listOf("/tmp/My Project", "./my folder/script", "~/my file",
            "dir/my script.sh", "'/tmp/a b'", "C:\\Program Files\\tool.exe", "my folder/file")) {
            checkOperation("Bash", path, false)
        }
        checkOperation("Bash", """cat "/tmp/My Project/file.txt"""", true)
    }

    @Test fun whitespaceInAnIdentifierIsNotCommandEvidence() {
        for (ref in listOf("call 123", "call_123 extra", "item id 42", "toolu_abc xyz", "opaque\tvalue")) {
            checkOperation("Bash", ref, false)
        }
        checkOperation("Bash", "echo call_123", true)
    }

    @Test fun laterSuccessDoesNotErasePreviousDeliveryRisk() {
        load(row("a"))
        fake.submit = { Reply(410, "{}") }
        decide(false)
        load(row("b"))
        fake.submit = { Reply(200, """{"id":"b","status":"denied"}""") }
        decide(false)
        runNext()
        assertTrue(screen.verifyDelivery)
        assertTrue(screen.notice.contains("送达结果不明"))
        assertEquals(2, fake.posts.size)
    }
}
