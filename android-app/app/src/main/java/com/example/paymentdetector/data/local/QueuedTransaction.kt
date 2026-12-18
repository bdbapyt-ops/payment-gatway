package com.example.paymentdetector.data.local

import androidx.room.Entity
import androidx.room.ColumnInfo
import androidx.room.PrimaryKey
import com.example.paymentdetector.parser.SmsCandidate
import com.example.paymentdetector.parser.SmsEventType
import java.util.Locale
import java.util.UUID

@Entity(tableName = "queued_transactions")
data class QueuedTransaction(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val deviceId: String,
    val provider: String,
    val senderId: String,
    val amountPoisha: Long,
    val trxId: String,
    val receiverAccount: String?,
    val senderAccount: String?,
    val smsReceivedAt: String,
    val parserVersion: String,
    @ColumnInfo(defaultValue = "''") val eventId: String = UUID.randomUUID().toString(),
    @ColumnInfo(defaultValue = "''") val normalizedTrxId: String = "",
    @ColumnInfo(defaultValue = "'BLOCKED'") val deliveryStatus: String = DELIVERY_PENDING,
    val deliveredAt: Long? = null,
) {
    companion object {
        fun fromCandidate(deviceId: String, candidate: SmsCandidate): QueuedTransaction? {
            if (
                deviceId.isBlank() ||
                candidate.eventType != SmsEventType.MONEY_RECEIVED ||
                candidate.amountPoisha <= 0 ||
                candidate.trxId.isBlank() ||
                candidate.senderId.isBlank() ||
                candidate.smsReceivedAt.isBlank() ||
                candidate.parserVersion.isBlank()
            ) {
                return null
            }
            return QueuedTransaction(
                deviceId = deviceId,
                provider = candidate.provider.name,
                senderId = candidate.senderId,
                amountPoisha = candidate.amountPoisha,
                trxId = candidate.trxId,
                receiverAccount = candidate.receiverAccount,
                senderAccount = candidate.senderAccount,
                smsReceivedAt = candidate.smsReceivedAt,
                parserVersion = candidate.parserVersion,
                eventId = UUID.randomUUID().toString(),
                normalizedTrxId = candidate.trxId.trim().uppercase(Locale.ROOT),
            )
        }

        const val DELIVERY_PENDING = "PENDING"
        const val DELIVERY_DELIVERED = "DELIVERED"
        const val DELIVERY_BLOCKED = "BLOCKED"
    }
}
