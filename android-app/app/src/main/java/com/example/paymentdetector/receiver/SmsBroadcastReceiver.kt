package com.example.paymentdetector.receiver

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.Telephony
import android.util.Log
import androidx.core.content.ContextCompat
import com.example.paymentdetector.data.repository.SmsRepository
import com.example.paymentdetector.data.repository.SmsMonitoringSettings
import com.example.paymentdetector.parser.ProductionSmsTemplates
import com.example.paymentdetector.parser.SmsCandidateFilter
import com.example.paymentdetector.security.DeviceAuthenticationManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.time.Instant

class SmsBroadcastReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        if (!SmsMonitoringSettings(context).hasConsented()) return
        if (
            ContextCompat.checkSelfPermission(context, Manifest.permission.RECEIVE_SMS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }

        if (ProductionSmsTemplates.approved.isEmpty()) return
        val pendingResult = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val deviceAuth = DeviceAuthenticationManager(context)
                val deviceId = deviceAuth.deviceId() ?: return@launch
                if (deviceAuth.deviceToken() == null) return@launch
                val filter = SmsCandidateFilter(ProductionSmsTemplates.approved)
                val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent)
                    ?.filterNotNull()
                    .orEmpty()
                val groupedMessages = messages.groupBy {
                    it.displayOriginatingAddress.orEmpty() to it.timestampMillis
                }
                val candidates = groupedMessages.mapNotNull { (key, parts) ->
                    val senderId = key.first
                    val body = parts.joinToString(separator = "") {
                        it.messageBody.orEmpty()
                    }
                    if (senderId.isBlank() || body.isBlank()) return@mapNotNull null
                    filter.filter(
                        senderId = senderId,
                        body = body,
                        smsReceivedAt = Instant.ofEpochMilli(key.second).toString(),
                    )
                }
                if (candidates.isEmpty()) return@launch
                val queue = SmsRepository(context)
                candidates.forEach { candidate -> queue.enqueue(deviceId, candidate) }
            } catch (error: Exception) {
                Log.e(
                    TAG,
                    "Could not queue eligible SMS event (${error.javaClass.simpleName})",
                )
            } finally {
                pendingResult.finish()
            }
        }
    }

    private companion object {
        const val TAG = "SmsBroadcastReceiver"
    }
}
