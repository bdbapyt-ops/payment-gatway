package com.example.paymentdetector.parser

import java.math.BigDecimal
import java.time.Instant

enum class PaymentProvider {
    BKASH,
    NAGAD,
}

enum class SmsEventType {
    MONEY_RECEIVED,
    SEND_MONEY,
    CASH_OUT,
    MOBILE_RECHARGE,
    PAYMENT_SENT,
    OTP,
    UNKNOWN,
}

data class ParsedSms(
    val eventType: SmsEventType,
    val amountPoisha: Long?,
    val trxId: String?,
    val receiverAccount: String? = null,
    val senderAccount: String? = null,
)

fun interface SmsBodyParser {
    fun parse(body: String): ParsedSms?
}

data class ApprovedSmsTemplate(
    val provider: PaymentProvider,
    val senderIds: Set<String>,
    val version: String,
    val enabled: Boolean,
    val parser: SmsBodyParser,
)

data class SmsCandidate(
    val provider: PaymentProvider,
    val senderId: String,
    val eventType: SmsEventType,
    val amountPoisha: Long,
    val trxId: String,
    val receiverAccount: String?,
    val senderAccount: String?,
    val smsReceivedAt: String,
    val parserVersion: String,
)

class SmsTemplateValidator(
    private val templates: List<ApprovedSmsTemplate> = emptyList(),
) {
    fun approvedTemplate(senderId: String): ApprovedSmsTemplate? =
        templates.singleOrNull {
            it.enabled && senderId in it.senderIds && it.version.isNotBlank()
        }
}

class SmsParser {
    fun parse(template: ApprovedSmsTemplate, body: String): ParsedSms? =
        template.parser.parse(body)
}

class SmsFilterEngine(
    templates: List<ApprovedSmsTemplate> = emptyList(),
    private val parser: SmsParser = SmsParser(),
) {
    private val validator = SmsTemplateValidator(templates)

    fun filter(senderId: String, body: String, smsReceivedAt: String): SmsCandidate? {
        val template = validator.approvedTemplate(senderId) ?: return null
        val parsed = parser.parse(template, body) ?: return null
        val amountPoisha = parsed.amountPoisha?.takeIf { it > 0 } ?: return null
        val trxId = parsed.trxId?.trim()?.takeIf {
            it.matches(Regex("^[A-Za-z0-9_-]{1,128}$"))
        } ?: return null
        val receivedTimestampIsValid = try {
            Instant.parse(smsReceivedAt)
            true
        } catch (_: Exception) {
            false
        }

        if (
            parsed.eventType != SmsEventType.MONEY_RECEIVED ||
            senderId.isBlank() ||
            senderId.length > 64 ||
            template.version.length > 64 ||
            !receivedTimestampIsValid ||
            amountPoisha > 9_007_199_254_740_991L ||
            parsed.receiverAccount?.trim()?.length?.let { it > 64 } == true ||
            parsed.senderAccount?.trim()?.length?.let { it > 64 } == true
        ) {
            return null
        }

        return SmsCandidate(
            provider = template.provider,
            senderId = senderId,
            eventType = SmsEventType.MONEY_RECEIVED,
            amountPoisha = amountPoisha,
            trxId = trxId,
            receiverAccount = parsed.receiverAccount?.trim()?.takeIf { it.isNotEmpty() },
            senderAccount = parsed.senderAccount?.trim()?.takeIf { it.isNotEmpty() },
            smsReceivedAt = smsReceivedAt,
            parserVersion = template.version,
        )
    }
}

class SmsCandidateFilter(
    templates: List<ApprovedSmsTemplate> = emptyList(),
) {
    private val engine = SmsFilterEngine(templates)

    fun filter(senderId: String, body: String, smsReceivedAt: String): SmsCandidate? =
        engine.filter(senderId, body, smsReceivedAt)
}

object ProductionSmsTemplates {
    private val bkashMoneyReceived = Regex(
        """You have received Tk ([0-9]+(?:,[0-9]{3})*\.[0-9]{2}) from ([0-9+ -]{6,32})\. Fee Tk [0-9]+(?:,[0-9]{3})*\.[0-9]{2}\. Balance Tk [0-9]+(?:,[0-9]{3})*\.[0-9]{2}\. TrxID ([A-Za-z0-9_-]{1,128}) at [0-9]{2}/[0-9]{2}/[0-9]{4} [0-9]{2}:[0-9]{2}""",
    )
    private val nagadMoneyReceived = Regex(
        """Money Received\.\s*Amount: Tk ([0-9]+(?:,[0-9]{3})*\.[0-9]{2})\s*Sender: ([0-9+ -]{6,32})\s*Ref: N/A\s*TxnID: ([A-Za-z0-9_-]{1,128})\s*Balance: Tk [0-9]+(?:,[0-9]{3})*\.[0-9]{2}\s*[0-9]{2}/[0-9]{2}/[0-9]{4} [0-9]{2}:[0-9]{2}""",
    )

    val configured: List<ApprovedSmsTemplate> = listOf(
        ApprovedSmsTemplate(
            provider = PaymentProvider.BKASH,
            senderIds = setOf("bKash"),
            version = "bkash-money-received-v1",
            enabled = true,
            parser = SmsBodyParser { body ->
                bkashMoneyReceived.matchEntire(body)?.let { match ->
                    ParsedSms(
                        eventType = SmsEventType.MONEY_RECEIVED,
                        amountPoisha = amountToPoisha(match.groupValues[1]),
                        trxId = match.groupValues[3],
                        senderAccount = match.groupValues[2].trim(),
                    )
                }
            },
        ),
        ApprovedSmsTemplate(
            provider = PaymentProvider.NAGAD,
            senderIds = setOf("NAGAD"),
            version = "nagad-money-received-v1",
            enabled = true,
            parser = SmsBodyParser { body ->
                nagadMoneyReceived.matchEntire(body)?.let { match ->
                    ParsedSms(
                        eventType = SmsEventType.MONEY_RECEIVED,
                        amountPoisha = amountToPoisha(match.groupValues[1]),
                        trxId = match.groupValues[3],
                        senderAccount = match.groupValues[2].trim(),
                    )
                }
            },
        ),
    )

    val approved: List<ApprovedSmsTemplate> = configured.filter { it.enabled }

    private fun amountToPoisha(amount: String): Long? =
        try {
            BigDecimal(amount.replace(",", ""))
                .movePointRight(2)
                .longValueExact()
                .takeIf { it > 0 }
        } catch (_: ArithmeticException) {
            null
        }
}
