package com.example.paymentdetector.worker

import com.example.paymentdetector.data.remote.BackendApiException
import com.example.paymentdetector.data.local.QueuedTransaction

object QueueUploadDrain {
    fun drain(
        currentDeviceId: String,
        nextPending: () -> QueuedTransaction?,
        post: (QueuedTransaction) -> Unit,
        markDelivered: (Long) -> Unit,
        markBlocked: (Long) -> Unit,
    ): Boolean {
        return try {
            while (true) {
                val transaction = nextPending() ?: break
                if (transaction.deviceId != currentDeviceId) {
                    markBlocked(transaction.id)
                    continue
                }
                try {
                    post(transaction)
                } catch (error: BackendApiException) {
                    if (
                        error.statusCode in 400..499 &&
                        error.statusCode != 408 &&
                        error.statusCode != 429
                    ) {
                        markBlocked(transaction.id)
                        continue
                    }
                    return false
                }
                markDelivered(transaction.id)
            }
            true
        } catch (_: Exception) {
            false
        }
    }
}
