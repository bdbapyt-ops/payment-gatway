package com.example.paymentdetector.data.remote

import com.example.paymentdetector.data.local.QueuedTransaction
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

class BackendApi(baseUrl: String) {
    private val baseUrl = validateBaseUrl(baseUrl)

    fun pair(pairingCode: String, deviceName: String): PairingResult {
        require(pairingCode.isNotBlank()) { "Enter a pairing code." }
        val body = """{"pairingCode":${jsonString(pairingCode)},"deviceName":${jsonString(deviceName)}}"""
            .toByteArray(Charsets.UTF_8)
        val response = request("/api/v1/mobile/pair", body, null, null)
        val json = JSONObject(response)
        val deviceId = (json.opt("deviceId") as? String)?.takeIf { it.isNotBlank() }
            ?: throw IOException("Pairing response did not include a device ID.")
        val deviceToken = (json.opt("deviceToken") as? String)?.takeIf { it.isNotBlank() }
            ?: throw IOException("Pairing response did not include a device token.")
        return PairingResult(deviceId, deviceToken)
    }

    fun heartbeat(deviceId: String, deviceToken: String) {
        val body = """{"deviceId":${jsonString(deviceId)}}""".toByteArray(Charsets.UTF_8)
        request("/api/v1/mobile/heartbeat", body, deviceToken, System.currentTimeMillis() / 1000L)
    }

    fun postTransaction(transaction: QueuedTransaction, deviceToken: String) {
        val body = TransactionJson.serialize(transaction).toByteArray(Charsets.UTF_8)
        request("/api/v1/mobile/transactions", body, deviceToken, System.currentTimeMillis() / 1000L)
    }

    private fun request(
        path: String,
        body: ByteArray,
        deviceToken: String?,
        timestampSeconds: Long?,
    ): String {
        val connection = URL("$baseUrl$path").openConnection() as HttpURLConnection
        try {
            connection.requestMethod = "POST"
            connection.connectTimeout = CONNECT_TIMEOUT_MS
            connection.readTimeout = READ_TIMEOUT_MS
            connection.doOutput = true
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
            connection.setRequestProperty("Accept", "application/json")
            if (deviceToken != null && timestampSeconds != null) {
                val timestamp = timestampSeconds.toString()
                connection.setRequestProperty("Authorization", "Bearer $deviceToken")
                connection.setRequestProperty("X-Request-Timestamp", timestamp)
                connection.setRequestProperty(
                    "X-Request-Signature",
                    RequestAuthentication.signatureHex(deviceToken, timestamp, body),
                )
            }
            connection.setFixedLengthStreamingMode(body.size)
            connection.outputStream.use { it.write(body) }
            val status = connection.responseCode
            if (status !in 200..299) {
                val errorBody = connection.errorStream
                    ?.bufferedReader(Charsets.UTF_8)
                    ?.use { it.readText() }
                    .orEmpty()
                val errorCode = try {
                    JSONObject(errorBody).optString("error").takeIf { it.isNotBlank() }
                } catch (_: JSONException) {
                    null
                }
                throw BackendApiException(status, errorCode)
            }
            return connection.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
        } finally {
            connection.disconnect()
        }
    }

    companion object {
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val READ_TIMEOUT_MS = 15_000

        fun validateBaseUrl(value: String): String {
            val trimmed = value.trim().trimEnd('/')
            val uri = try {
                URI(trimmed)
            } catch (_: Exception) {
                throw IllegalArgumentException("Enter a valid HTTPS backend URL.")
            }
            require(
                uri.scheme.equals("https", ignoreCase = true) &&
                    !uri.host.isNullOrBlank() &&
                    uri.userInfo == null &&
                    uri.query == null &&
                    uri.fragment == null,
            ) { "Backend URL must use HTTPS and cannot include credentials, a query, or a fragment." }
            return trimmed
        }
    }

    private fun jsonString(value: String): String = buildString {
        append('"')
        value.forEach { char ->
            when (char) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\b' -> append("\\b")
                '\u000C' -> append("\\f")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> if (char.code < 0x20) {
                    append("\\u%04x".format(char.code))
                } else {
                    append(char)
                }
            }
        }
        append('"')
    }

    data class PairingResult(val deviceId: String, val deviceToken: String)
}

typealias BackendApiService = BackendApi

class BackendApiException(
    val statusCode: Int,
    errorCode: String?,
) : IOException(
    buildString {
        append("Backend request failed (HTTP ")
        append(statusCode)
        val safeErrorCode = errorCode?.takeIf {
            it.length <= 64 && it.all { character ->
                character in 'a'..'z' || character in '0'..'9' || character == '_'
            }
        }
        if (safeErrorCode != null) {
            append(": ")
            append(safeErrorCode)
        }
        append(").")
    },
)

object TransactionJson {
    fun serialize(transaction: QueuedTransaction): String {
        val fields = mutableListOf(
            "eventId" to quote(transaction.eventId),
            "provider" to quote(transaction.provider),
            "senderId" to quote(transaction.senderId),
            "eventType" to quote("MONEY_RECEIVED"),
            "amountPoisha" to transaction.amountPoisha.toString(),
            "currency" to quote("BDT"),
            "trxId" to quote(transaction.trxId),
        )
        transaction.receiverAccount?.let { fields += "receiverAccount" to quote(it) }
        transaction.senderAccount?.let { fields += "senderAccount" to quote(it) }
        fields += "smsReceivedAt" to quote(transaction.smsReceivedAt)
        fields += "parserVersion" to quote(transaction.parserVersion)

        return fields.joinToString(
            separator = ",",
            prefix = "{",
            postfix = "}",
        ) { (key, value) -> "${quote(key)}:$value" }
    }

    private fun quote(value: String): String = buildString {
        append('"')
        value.forEach { char ->
            when (char) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\b' -> append("\\b")
                '\u000C' -> append("\\f")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> if (char.code < 0x20) append("\\u%04x".format(char.code)) else append(char)
            }
        }
        append('"')
    }
}
