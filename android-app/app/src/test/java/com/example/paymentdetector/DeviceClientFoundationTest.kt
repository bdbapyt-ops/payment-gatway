package com.example.paymentdetector

import com.example.paymentdetector.data.local.QueuedTransaction
import com.example.paymentdetector.data.remote.BackendApi
import com.example.paymentdetector.data.remote.BackendApiException
import com.example.paymentdetector.data.remote.RequestAuthentication
import com.example.paymentdetector.data.remote.TransactionJson
import com.example.paymentdetector.parser.PaymentProvider
import com.example.paymentdetector.parser.SmsCandidate
import com.example.paymentdetector.parser.SmsEventType
import com.example.paymentdetector.worker.QueueUploadDrain
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceClientFoundationTest {
    @Test
    fun requestSignatureUsesTimestampSeparatorAndExactUtf8BodyBytes() {
        val body = """{"amount":1,"note":"synthetic café"}""".toByteArray(Charsets.UTF_8)

        assertEquals(
            "ae7fb623cb282e932db2ad3c5a472f3ee71721e28a4fa1c65136bcaaed369f7e",
            RequestAuthentication.signatureHex("synthetic-device-token", "1700000000", body),
        )
        assertFalse(
            RequestAuthentication.signatureHex(
                "synthetic-device-token",
                "1700000000",
                """{"amount":1,"note":"synthetic café "}""".toByteArray(Charsets.UTF_8),
            ) == RequestAuthentication.signatureHex(
                "synthetic-device-token",
                "1700000000",
                body,
            ),
        )
    }

    @Test
    fun queueSerializationIsStructuredAndContainsOnlyMoneyReceivedFields() {
        val transaction = QueuedTransaction(
            id = 4,
            deviceId = "synthetic-device",
            provider = "BKASH",
            senderId = "TEST_ONLY_SENDER",
            amountPoisha = 12500,
            trxId = "TEST_ONLY_TRX",
            receiverAccount = null,
            senderAccount = "TEST_ONLY_ACCOUNT",
            smsReceivedAt = "2026-12-18T10:30:00+06:00",
            parserVersion = "synthetic-test-v1",
            eventId = "synthetic-event-id",
            normalizedTrxId = "TEST_ONLY_TRX",
        )

        assertEquals(
            """{"eventId":"synthetic-event-id","provider":"BKASH","senderId":"TEST_ONLY_SENDER","eventType":"MONEY_RECEIVED","amountPoisha":12500,"currency":"BDT","trxId":"TEST_ONLY_TRX","senderAccount":"TEST_ONLY_ACCOUNT","smsReceivedAt":"2026-12-18T10:30:00+06:00","parserVersion":"synthetic-test-v1"}""",
            TransactionJson.serialize(transaction),
        )
        assertFalse(TransactionJson.serialize(transaction).contains("body"))
        assertFalse(TransactionJson.serialize(transaction).contains("deviceId"))
    }

    @Test
    fun queueSerializationOmitsBothOptionalAccountKeysWhenAbsent() {
        val transaction = QueuedTransaction(
            deviceId = "synthetic-device",
            provider = "BKASH",
            senderId = "TEST_ONLY_SENDER",
            amountPoisha = 12500,
            trxId = "TEST_ONLY_TRX",
            receiverAccount = null,
            senderAccount = null,
            smsReceivedAt = "2026-12-18T10:30:00+06:00",
            parserVersion = "synthetic-test-v1",
        )

        val json = TransactionJson.serialize(transaction)
        assertFalse(json.contains("receiverAccount"))
        assertFalse(json.contains("senderAccount"))
        assertTrue(json.contains(""""currency":"BDT""""))
        assertFalse(json.contains("deviceId"))
    }

    @Test
    fun queueRejectsAllParserEventsExceptMoneyReceived() {
        val candidate = SmsCandidate(
            provider = PaymentProvider.BKASH,
            senderId = "TEST_ONLY_SENDER",
            eventType = SmsEventType.MONEY_RECEIVED,
            amountPoisha = 12500,
            trxId = "TEST_ONLY_TRX",
            receiverAccount = null,
            senderAccount = null,
            smsReceivedAt = "2026-12-18T10:30:00+06:00",
            parserVersion = "synthetic-test-v1",
        )

        assertTrue(QueuedTransaction.fromCandidate("synthetic-device", candidate) != null)
        assertNull(
            QueuedTransaction.fromCandidate(
                "synthetic-device",
                candidate.copy(eventType = SmsEventType.SEND_MONEY),
            ),
        )
    }

    @Test
    fun backendUrlRequiresHttpsAndExcludesCredentialsAndQuery() {
        assertEquals(
            "https://payments.example.test/api",
            BackendApi.validateBaseUrl(" https://payments.example.test/api/ "),
        )
        listOf(
            "http://payments.example.test",
            "https://user:password@payments.example.test",
            "https://payments.example.test?token=synthetic",
        ).forEach { invalidUrl ->
            val rejected = try {
                BackendApi.validateBaseUrl(invalidUrl)
                false
            } catch (_: IllegalArgumentException) {
                true
            }
            assertTrue(rejected)
        }
    }

    @Test
    fun backendPairingErrorShowsHttpStatusAndOnlySafeErrorCodes() {
        assertEquals(
            "Backend request failed (HTTP 401: pairing_code_invalid_or_used).",
            BackendApiException(401, "pairing_code_invalid_or_used").message,
        )
        assertEquals(
            "Backend request failed (HTTP 500).",
            BackendApiException(500, "private detail").message,
        )
    }

    @Test
    fun failedUploadKeepsCandidateQueuedForWorkManagerRetry() {
        val queued = QueuedTransaction(
            id = 9,
            deviceId = "synthetic-device",
            provider = "BKASH",
            senderId = "TEST_ONLY_SENDER",
            amountPoisha = 12500,
            trxId = "TEST_ONLY_TRX",
            receiverAccount = null,
            senderAccount = null,
            smsReceivedAt = "2026-12-18T10:30:00+06:00",
            parserVersion = "synthetic-test-v1",
            eventId = "synthetic-event-id",
            normalizedTrxId = "TEST_ONLY_TRX",
        )
        var remainsQueued: QueuedTransaction? = queued
        val result = QueueUploadDrain.drain(
            currentDeviceId = "synthetic-device",
            nextPending = { remainsQueued },
            post = { throw IllegalStateException("synthetic network failure") },
            markDelivered = { remainsQueued = null },
            markBlocked = { remainsQueued = null },
        )

        assertFalse(result)
        assertEquals(queued, remainsQueued)
    }

    @Test
    fun rejectedUploadIsBlockedInsteadOfRetriedForever() {
        var remainsQueued: QueuedTransaction? = QueuedTransaction(
            id = 12,
            deviceId = "synthetic-device",
            provider = "BKASH",
            senderId = "TEST_ONLY_SENDER",
            amountPoisha = 12500,
            trxId = "TEST_ONLY_TRX",
            receiverAccount = null,
            senderAccount = null,
            smsReceivedAt = "2026-12-18T10:30:00+06:00",
            parserVersion = "synthetic-test-v1",
        )
        var blocked = false
        val result = QueueUploadDrain.drain(
            currentDeviceId = "synthetic-device",
            nextPending = { remainsQueued },
            post = { throw BackendApiException(422, "receiver_unconfigured") },
            markDelivered = { remainsQueued = null },
            markBlocked = { blocked = true; remainsQueued = null },
        )

        assertTrue(result)
        assertTrue(blocked)
        assertNull(remainsQueued)
    }

    @Test
    fun staleCandidateFromPreviousPairingIsDiscardedInsteadOfSentAsCurrentDevice() {
        val stale = QueuedTransaction(
            id = 1,
            deviceId = "old-device",
            provider = "BKASH",
            senderId = "TEST_ONLY_SENDER",
            amountPoisha = 12500,
            trxId = "OLD_TEST_TRX",
            receiverAccount = null,
            senderAccount = null,
            smsReceivedAt = "2026-12-18T10:30:00+06:00",
            parserVersion = "synthetic-test-v1",
            eventId = "stale-event-id",
            normalizedTrxId = "OLD_TEST_TRX",
        )
        val current = stale.copy(
            id = 2,
            deviceId = "current-device",
            trxId = "CURRENT_TEST_TRX",
            normalizedTrxId = "CURRENT_TEST_TRX",
            eventId = "current-event-id",
        )
        val queue = mutableListOf(stale, current)
        val posted = mutableListOf<QueuedTransaction>()

        val result = QueueUploadDrain.drain(
            currentDeviceId = "current-device",
            nextPending = { queue.firstOrNull() },
            post = { posted.add(it); queue.remove(it) },
            markDelivered = { id -> queue.removeAll { it.id == id } },
            markBlocked = { id -> queue.removeAll { it.id == id } },
        )

        assertTrue(result)
        assertEquals(listOf(current), posted)
        assertTrue(queue.isEmpty())
    }
}
