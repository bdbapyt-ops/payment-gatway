package com.example.paymentdetector.worker

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import com.example.paymentdetector.data.remote.BackendApi
import com.example.paymentdetector.data.remote.BackendApiException
import com.example.paymentdetector.data.repository.BackendSettings
import com.example.paymentdetector.security.DeviceAuthenticationManager
import java.util.concurrent.TimeUnit

class DeviceHeartbeatWorker(context: Context, parameters: WorkerParameters) :
    Worker(context, parameters) {
    override fun doWork(): Result {
        val auth = DeviceAuthenticationManager(applicationContext)
        val deviceId = auth.deviceId() ?: return Result.success()
        val token = auth.deviceToken() ?: return Result.success()
        val baseUrl = BackendSettings(applicationContext).baseUrl() ?: return Result.retry()

        return try {
            BackendApi(baseUrl).heartbeat(deviceId, token)
            Result.success()
        } catch (error: BackendApiException) {
            if (error.statusCode == 401 || error.statusCode == 403) {
                auth.clear()
                Result.failure()
            } else {
                Result.retry()
            }
        } catch (_: IllegalArgumentException) {
            Result.failure()
        } catch (_: Exception) {
            Result.retry()
        }
    }

    companion object {
        private const val UNIQUE_WORK_NAME = "device_heartbeat"

        fun enqueue(context: Context) {
            val request = PeriodicWorkRequestBuilder<DeviceHeartbeatWorker>(
                15,
                TimeUnit.MINUTES,
            )
                .setConstraints(
                    Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build(),
                )
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                UNIQUE_WORK_NAME,
                ExistingPeriodicWorkPolicy.UPDATE,
                request,
            )
        }
    }
}
