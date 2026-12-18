package com.example.paymentdetector.data.repository

import android.content.Context
import androidx.work.Constraints
import androidx.work.BackoffPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import java.util.concurrent.TimeUnit
import com.example.paymentdetector.data.local.QueuedTransaction
import com.example.paymentdetector.data.local.TransactionDatabase
import com.example.paymentdetector.parser.SmsCandidate
import com.example.paymentdetector.security.DeviceTokenStore
import com.example.paymentdetector.worker.CandidateUploadWorker

class CandidateQueue(private val context: Context) {
    suspend fun enqueue(deviceId: String, candidate: SmsCandidate): Boolean {
        if (DeviceTokenStore(context).deviceId() != deviceId) return false
        val transaction = QueuedTransaction.fromCandidate(deviceId, candidate) ?: return false
        val dao = TransactionDatabase.get(context).transactionDao()
        if (!dao.enqueueIfNew(transaction)) return false

        schedulePendingUploads()
        return true
    }

    fun schedulePendingUploads() {
        val request = OneTimeWorkRequestBuilder<CandidateUploadWorker>()
            .setConstraints(
                Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build(),
            )
            .setBackoffCriteria(
                BackoffPolicy.EXPONENTIAL,
                30,
                TimeUnit.SECONDS,
            )
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(
            CandidateUploadWorker.UNIQUE_WORK_NAME,
            ExistingWorkPolicy.APPEND_OR_REPLACE,
            request,
        )
        val periodicRequest = PeriodicWorkRequestBuilder<CandidateUploadWorker>(
            15,
            TimeUnit.MINUTES,
        )
            .setConstraints(
                Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build(),
            )
            .setBackoffCriteria(
                BackoffPolicy.EXPONENTIAL,
                30,
                TimeUnit.SECONDS,
            )
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
            CandidateUploadWorker.PERIODIC_WORK_NAME,
            ExistingPeriodicWorkPolicy.UPDATE,
            periodicRequest,
        )
    }
}

typealias SmsRepository = CandidateQueue
