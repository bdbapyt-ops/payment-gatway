package com.example.paymentdetector.worker

import android.content.Context
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.example.paymentdetector.data.local.TransactionDatabase
import com.example.paymentdetector.data.remote.BackendApi
import com.example.paymentdetector.data.repository.BackendSettings
import com.example.paymentdetector.security.DeviceAuthenticationManager
import kotlinx.coroutines.runBlocking

class CandidateUploadWorker(context: Context, parameters: WorkerParameters) :
    Worker(context, parameters) {
    override fun doWork(): Result {
        val baseUrl = BackendSettings(applicationContext).baseUrl() ?: return Result.failure()
        val deviceTokenStore = DeviceAuthenticationManager(applicationContext)
        val deviceId = deviceTokenStore.deviceId() ?: return Result.failure()
        val deviceToken = deviceTokenStore.deviceToken() ?: return Result.failure()
        val api = try {
            BackendApi(baseUrl)
        } catch (_: IllegalArgumentException) {
            return Result.retry()
        }
        val dao = TransactionDatabase.get(applicationContext).transactionDao()

        return if (
            QueueUploadDrain.drain(
                currentDeviceId = deviceId,
                nextPending = dao::nextPending,
                post = { api.postTransaction(it, deviceToken) },
                markDelivered = { id ->
                    runBlocking { dao.markDelivered(id, System.currentTimeMillis()) }
                },
                markBlocked = { id -> runBlocking { dao.markBlocked(id) } },
            )
        ) {
            Result.success()
        } else {
            Result.retry()
        }
    }

    companion object {
        const val UNIQUE_WORK_NAME = "upload_money_received_candidates"
        const val PERIODIC_WORK_NAME = "periodic_money_received_queue_drain"
    }
}
