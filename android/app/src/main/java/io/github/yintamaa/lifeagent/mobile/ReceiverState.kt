package io.github.yintamaa.lifeagent.mobile

import org.json.JSONObject

/** /api/device/info reports the Hub's actual receiver, independently of
 * reminder delivery and local Android permission grants. */
enum class ReceiverState(val message: String) {
    ON("电脑已开启接收。要上传短信或通知，还需在下方选择来源并授权。"),
    OFF("电脑未开启接收。在电脑的「设置 → 手机消息接收」开启并保存，重启工作台后再检查。排队中的内容会在恢复后上传。"),
    REVOKED("这台手机的授权已失效，请重新配对。"),
    UNKNOWN("无法检查手机消息接收状态，请确认电脑在线后重试。");

    companion object {
        fun from(code: Int, body: String): ReceiverState {
            if (code == 401) return REVOKED
            if (code != 200) return UNKNOWN
            val ingest = runCatching { JSONObject(body).opt("ingest") }.getOrNull()
            return when (ingest) {
                true -> ON
                false -> OFF
                else -> UNKNOWN
            }
        }
    }
}
