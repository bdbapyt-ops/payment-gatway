package com.example.paymentdetector

import com.example.paymentdetector.parser.ApprovedSmsTemplate
import com.example.paymentdetector.parser.PaymentProvider
import com.example.paymentdetector.parser.ParsedSms
import com.example.paymentdetector.parser.ProductionSmsTemplates
import com.example.paymentdetector.parser.SmsBodyParser
import com.example.paymentdetector.parser.SmsCandidateFilter
import com.example.paymentdetector.parser.SmsEventType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SmsCandidateFilterTest {
    private val syntheticSenderId = "TEST_ONLY_APPROVED_SENDER"
    private val syntheticReceivedMessage = "TEST_ONLY_MONEY_RECEIVED_FIXTURE"
    private val syntheticSmsTimestamp = "2026-12-18T10:30:00+06:00"

    @Test
    fun productionTemplatesAreEnabledAfterPolicyReview() {
        assertEquals(2, ProductionSmsTemplates.configured.size)
        assertEquals(2, ProductionSmsTemplates.approved.size)
        assertTrue(ProductionSmsTemplates.approved.all { it.enabled })
    }

    @Test
    fun configuredBkashMoneyReceivedFormatIsParsedStrictly() {
        val candidate = productionFilter().filter(
            senderId = "bKash",
            body = "You have received Tk 123.45 from 00000000000. " +
                "Fee Tk 0.00. Balance Tk 9,999.99. TrxID TEST_TRX_001 at 01/01/2025 12:34",
            smsReceivedAt = syntheticSmsTimestamp,
        )

        assertEquals(PaymentProvider.BKASH, candidate?.provider)
        assertEquals(12_345L, candidate?.amountPoisha)
        assertEquals("TEST_TRX_001", candidate?.trxId)
        assertEquals("00000000000", candidate?.senderAccount)
        assertEquals("bkash-money-received-v1", candidate?.parserVersion)
    }

    @Test
    fun configuredNagadMoneyReceivedFormatIsParsedStrictly() {
        val candidate = productionFilter().filter(
            senderId = "NAGAD",
            body = "Money Received.\nAmount: Tk 200.00\nSender: 00000000000\n" +
                "Ref: N/A\nTxnID: TEST_TRX_002\nBalance: Tk 301.53\n08/12/2026 16:33",
            smsReceivedAt = syntheticSmsTimestamp,
        )

        assertEquals(PaymentProvider.NAGAD, candidate?.provider)
        assertEquals(20_000L, candidate?.amountPoisha)
        assertEquals("TEST_TRX_002", candidate?.trxId)
        assertEquals("00000000000", candidate?.senderAccount)
        assertEquals("nagad-money-received-v1", candidate?.parserVersion)
    }

    @Test
    fun productionParsersRejectWrongSenderUnknownTemplateAndOutgoingMessages() {
        val filter = productionFilter()
        val bkashMessage =
            "You have received Tk 123.45 from 00000000000. " +
                "Fee Tk 0.00. Balance Tk 9,999.99. TrxID TEST_TRX_001 at 01/01/2025 12:34"
        val nagadMessage =
            "Money Received.\nAmount: Tk 200.00\nSender: 00000000000\n" +
                "Ref: N/A\nTxnID: TEST_TRX_002\nBalance: Tk 301.53\n08/12/2026 16:33"

        assertNull(filter.filter("NAGAD", bkashMessage, syntheticSmsTimestamp))
        assertNull(filter.filter("bKash", nagadMessage, syntheticSmsTimestamp))
        assertNull(filter.filter("UNKNOWN", bkashMessage, syntheticSmsTimestamp))
        assertNull(
            filter.filter(
                "bKash",
                "You sent Tk 123.45. TrxID TEST_TRX_003",
                syntheticSmsTimestamp,
            ),
        )
        assertNull(
            filter.filter(
                "NAGAD",
                "Your OTP is TEST_ONLY_OTP",
                syntheticSmsTimestamp,
            ),
        )
        assertNull(
            filter.filter(
                "NAGAD",
                "Cash Out Tk 200.00. TrxID TEST_TRX_004",
                syntheticSmsTimestamp,
            ),
        )
        assertNull(
            filter.filter(
                "bKash",
                bkashMessage.replace("Tk 123.45", "Tk 0.00"),
                syntheticSmsTimestamp,
            ),
        )
    }

    @Test
    fun approvedMoneyReceivedFixtureBecomesStructuredCandidate() {
        val candidate = filter().filter(
            senderId = syntheticSenderId,
            body = syntheticReceivedMessage,
            smsReceivedAt = "2026-12-18T10:30:00+06:00",
        )

        assertEquals(PaymentProvider.BKASH, candidate?.provider)
        assertEquals(SmsEventType.MONEY_RECEIVED, candidate?.eventType)
        assertEquals(150_000L, candidate?.amountPoisha)
        assertEquals("TESTTRX001", candidate?.trxId)
        assertEquals("TEST_RECEIVER", candidate?.receiverAccount)
        assertEquals("TEST_SENDER", candidate?.senderAccount)
        assertEquals("bkash-test-only-v1", candidate?.parserVersion)
    }

    @Test
    fun nagadMoneyReceivedFixtureIsProviderScoped() {
        val candidate = filter(provider = PaymentProvider.NAGAD).filter(
            senderId = syntheticSenderId,
            body = syntheticReceivedMessage,
            smsReceivedAt = "2026-12-18T10:30:00+06:00",
        )

        assertEquals(PaymentProvider.NAGAD, candidate?.provider)
    }

    @Test
    fun sendMoneyCashOutAndOtpAreIgnored() {
        val disallowedEvents = listOf(
            SmsEventType.SEND_MONEY,
            SmsEventType.CASH_OUT,
            SmsEventType.OTP,
        )

        disallowedEvents.forEach { eventType ->
            assertNull(
                filter(eventType).filter(
                    senderId = syntheticSenderId,
                    body = "TEST_ONLY_NEGATIVE_FIXTURE",
                    smsReceivedAt = "2026-12-18T10:30:00+06:00",
                ),
            )
        }
    }

    @Test
    fun rechargePaymentSentAndPersonalMessagesAreIgnored() {
        val disallowedEvents = listOf(
            SmsEventType.MOBILE_RECHARGE,
            SmsEventType.PAYMENT_SENT,
            SmsEventType.UNKNOWN,
        )

        disallowedEvents.forEach { eventType ->
            assertNull(
                filter(eventType).filter(
                    senderId = syntheticSenderId,
                    body = "TEST_ONLY_NEGATIVE_FIXTURE",
                    smsReceivedAt = "2026-12-18T10:30:00+06:00",
                ),
            )
        }
        assertNull(
            filter().filter(
                senderId = syntheticSenderId,
                body = "UNRECOGNIZED_TEST_ONLY_TEMPLATE",
                smsReceivedAt = "2026-12-18T10:30:00+06:00",
            ),
        )
    }

    @Test
    fun unrecognizedSenderAndEmptyRegistryAreIgnored() {
        assertNull(
            filter().filter(
                senderId = "UNRECOGNIZED_TEST_ONLY_SENDER",
                body = syntheticReceivedMessage,
                smsReceivedAt = "2026-12-18T10:30:00+06:00",
            ),
        )
        assertNull(
            SmsCandidateFilter().filter(
                senderId = syntheticSenderId,
                body = syntheticReceivedMessage,
                smsReceivedAt = "2026-12-18T10:30:00+06:00",
            ),
        )
    }

    @Test
    fun missingAmountTrxOrTimestampIsIgnored() {
        val invalidParsedMessages = listOf(
            ParsedSms(SmsEventType.SEND_MONEY, null, "TESTTRX001"),
            ParsedSms(SmsEventType.SEND_MONEY, 150_000L, " "),
            ParsedSms(SmsEventType.SEND_MONEY, 0L, "TESTTRX001"),
        )
        invalidParsedMessages.forEach { parsed ->
            assertNull(
                filter(parsed).filter(
                    senderId = syntheticSenderId,
                    body = syntheticReceivedMessage,
                    smsReceivedAt = "2026-12-18T10:30:00+06:00",
                ),
            )
        }
        assertNull(
            filter().filter(
                senderId = syntheticSenderId,
                body = syntheticReceivedMessage,
                smsReceivedAt = "",
            ),
        )
    }

    private fun filter(
        eventType: SmsEventType = SmsEventType.MONEY_RECEIVED,
    ): SmsCandidateFilter = filter(
        ParsedSms(
            eventType,
            150_000L,
            " TESTTRX001 ",
            receiverAccount = " TEST_RECEIVER ",
            senderAccount = " TEST_SENDER ",
        ),
    )

    private fun filter(parsed: ParsedSms?): SmsCandidateFilter =
        filter(parsed, PaymentProvider.BKASH)

    private fun filter(
        provider: PaymentProvider,
        eventType: SmsEventType = SmsEventType.MONEY_RECEIVED,
    ): SmsCandidateFilter = filter(
        ParsedSms(
            eventType,
            150_000L,
            " TESTTRX001 ",
            receiverAccount = " TEST_RECEIVER ",
            senderAccount = " TEST_SENDER ",
        ),
        provider,
    )

    private fun filter(
        parsed: ParsedSms?,
        provider: PaymentProvider,
    ): SmsCandidateFilter =
        SmsCandidateFilter(
            listOf(
                ApprovedSmsTemplate(
                    provider = provider,
                    senderIds = setOf(syntheticSenderId),
                    version = "${provider.name.lowercase()}-test-only-v1",
                    enabled = true,
                    parser = SmsBodyParser { body ->
                        if (
                            body == syntheticReceivedMessage ||
                            body == "TEST_ONLY_NEGATIVE_FIXTURE"
                        ) {
                            parsed
                        } else {
                            null
                        }
                    },
                ),
            ),
        )

    private fun productionFilter(): SmsCandidateFilter =
        SmsCandidateFilter(ProductionSmsTemplates.approved)
}
