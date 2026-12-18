package com.example.paymentdetector

import android.os.Bundle
import android.os.Build
import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.example.paymentdetector.data.local.TransactionDatabase
import com.example.paymentdetector.data.remote.BackendApiService
import com.example.paymentdetector.data.remote.BackendApiException
import com.example.paymentdetector.data.repository.BackendSettings
import com.example.paymentdetector.data.repository.SmsRepository
import com.example.paymentdetector.data.repository.SmsMonitoringSettings
import com.example.paymentdetector.parser.ProductionSmsTemplates
import com.example.paymentdetector.security.DeviceAuthenticationManager
import com.example.paymentdetector.security.DeviceTokenStore
import com.example.paymentdetector.worker.DeviceHeartbeatWorker
import kotlinx.coroutines.runBlocking
import java.util.concurrent.Executors

class MainActivity : ComponentActivity() {
    private val networkExecutor = Executors.newSingleThreadExecutor()
    private var smsPermissionGranted by mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        updateSmsPermissionStatus()
        setContent {
            val monitoringSettings = remember { SmsMonitoringSettings(applicationContext) }
            var smsConsented by remember { mutableStateOf(monitoringSettings.hasConsented()) }
            var pendingUploadCount by remember { mutableStateOf(0) }
            var blockedUploadCount by remember { mutableStateOf(0) }
            var lastSuccessfulSync by remember { mutableStateOf<Long?>(null) }
            val smsPermissionLauncher = rememberLauncherForActivityResult(
                ActivityResultContracts.RequestPermission(),
            ) { granted ->
                this@MainActivity.smsPermissionGranted = granted
                if (granted) {
                    monitoringSettings.setConsent(true)
                    smsConsented = true
                }
            }
            LaunchedEffect(Unit) {
                val dao = TransactionDatabase.get(applicationContext).transactionDao()
                pendingUploadCount = dao.pendingCount()
                blockedUploadCount = dao.blockedCount()
                lastSuccessfulSync = dao.lastSuccessfulSync()
            }
            MaterialTheme {
                var backendUrl by remember {
                    mutableStateOf(BackendSettings(applicationContext).baseUrl().orEmpty())
                }
                var pairingCode by remember { mutableStateOf("") }
                var paired by remember {
                    val tokenStore = DeviceTokenStore(applicationContext)
                    mutableStateOf(tokenStore.deviceId() != null && tokenStore.token() != null)
                }
                LaunchedEffect(paired) {
                    if (paired) {
                        DeviceHeartbeatWorker.enqueue(applicationContext)
                        SmsRepository(applicationContext).schedulePendingUploads()
                    }
                }
                var connectionStatus by remember { mutableStateOf("Not checked") }
                var statusMessage by remember { mutableStateOf("") }
                var busy by remember { mutableStateOf(false) }

                Surface(modifier = Modifier.fillMaxSize()) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .verticalScroll(rememberScrollState())
                            .padding(24.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Text("Device setup", style = MaterialTheme.typography.headlineSmall)
                        Text("Paired: ${if (paired) "Yes" else "No"}")
                        Text("Connection: $connectionStatus")
                        Text(
                            "Background monitoring: ${
                                when {
                                    ProductionSmsTemplates.approved.isEmpty() ->
                                        if (ProductionSmsTemplates.configured.isNotEmpty()) {
                                            "Unavailable — SMS permission policy review is required"
                                        } else {
                                            "Unavailable — verified SMS templates are not configured"
                                        }
                                    !paired -> "Disabled — pair this device first"
                                    smsConsented && smsPermissionGranted -> "Enabled"
                                    else -> "Disabled"
                                }
                            }",
                        )
                        Text(
                            "SMS permission: ${
                                if (smsPermissionGranted) "Granted" else "Not granted"
                            }",
                        )
                        Text(
                            "Last successful sync: ${
                                lastSuccessfulSync?.let {
                                    java.time.Instant.ofEpochMilli(it).toString()
                                } ?: "Never"
                            }",
                        )
                        Text("Pending upload count: $pendingUploadCount")
                        Text("Blocked upload count: $blockedUploadCount")
                        Text(
                            "Only incoming bKash and Nagad Money Received messages matching " +
                                "the configured templates are examined. If a message matches, " +
                                "provider, amount, sender number, TRX ID, and timestamp are " +
                                "uploaded to the configured backend. The full SMS body is " +
                                "never stored or uploaded.",
                            style = MaterialTheme.typography.bodySmall,
                        )
                        Button(
                            onClick = {
                                if (smsConsented) {
                                    monitoringSettings.setConsent(false)
                                    smsConsented = false
                                } else if (smsPermissionGranted) {
                                    monitoringSettings.setConsent(true)
                                    smsConsented = true
                                } else {
                                    smsPermissionLauncher.launch(Manifest.permission.RECEIVE_SMS)
                                }
                            },
                            enabled =
                                smsConsented ||
                                    (paired && ProductionSmsTemplates.approved.isNotEmpty()),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                when {
                                    smsConsented && smsPermissionGranted ->
                                        "Stop SMS monitoring"
                                    smsConsented -> "Cancel SMS monitoring consent"
                                    !smsPermissionGranted -> "Grant SMS permission"
                                    else -> "Enable background SMS monitoring"
                                },
                            )
                        }
                        Button(
                            onClick = {
                                networkExecutor.execute {
                                    val dao = TransactionDatabase.get(applicationContext)
                                        .transactionDao()
                                    val (pending, blocked, lastSync) = runBlocking {
                                        Triple(
                                            dao.pendingCount(),
                                            dao.blockedCount(),
                                            dao.lastSuccessfulSync(),
                                        )
                                    }
                                    runOnUiThread {
                                        pendingUploadCount = pending
                                        blockedUploadCount = blocked
                                        lastSuccessfulSync = lastSync
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text("Refresh sync status")
                        }
                        OutlinedTextField(
                            value = backendUrl,
                            onValueChange = { backendUrl = it },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("Backend base URL (HTTPS)") },
                            singleLine = true,
                        )
                        OutlinedTextField(
                            value = pairingCode,
                            onValueChange = { pairingCode = it },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text("Device pairing code") },
                            visualTransformation = PasswordVisualTransformation(),
                            singleLine = true,
                        )
                        Button(
                            onClick = {
                                val submittedUrl = backendUrl
                                val submittedCode = pairingCode.trim()
                                busy = true
                                statusMessage = ""
                                networkExecutor.execute {
                                    try {
                                        val normalizedUrl = BackendApiService.validateBaseUrl(submittedUrl)
                                        val api = BackendApiService(normalizedUrl)
                                        val result = api.pair(
                                            submittedCode,
                                            "${Build.MANUFACTURER} ${Build.MODEL}".trim(),
                                        )
                                        val discardedCandidates = runBlocking {
                                            TransactionDatabase.get(applicationContext)
                                                .transactionDao()
                                                .deleteForOtherDevices(result.deviceId)
                                        }
                                        DeviceTokenStore(applicationContext)
                                            .save(result.deviceId, result.deviceToken)
                                        BackendSettings(applicationContext).saveBaseUrl(normalizedUrl)
                                        DeviceHeartbeatWorker.enqueue(applicationContext)
                                        runOnUiThread {
                                            backendUrl = normalizedUrl
                                            pairingCode = ""
                                            paired = true
                                            connectionStatus = "Paired; heartbeat not checked"
                                            statusMessage = if (discardedCandidates > 0) {
                                                "Device paired securely. Unsent candidates from the previous pairing were discarded."
                                            } else {
                                                "Device paired securely."
                                            }
                                            busy = false
                                        }
                                    } catch (error: Exception) {
                                        runOnUiThread {
                                            statusMessage = (error as? BackendApiException)?.message
                                                ?: "Could not pair. Check the HTTPS URL and pairing code."
                                            busy = false
                                        }
                                    }
                                }
                            },
                            enabled = !busy,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(if (busy) "Working…" else "Pair device")
                        }
                        Button(
                            onClick = {
                                val submittedUrl = backendUrl
                                busy = true
                                statusMessage = ""
                                networkExecutor.execute {
                                    try {
                                        val normalizedUrl = BackendApiService.validateBaseUrl(submittedUrl)
                                        val authManager = DeviceAuthenticationManager(applicationContext)
                                        val deviceId = authManager.deviceId()
                                            ?: error("Pair this device before checking connection.")
                                        val token = authManager.deviceToken()
                                            ?: error("Stored device credentials are unavailable; pair again.")
                                        BackendApiService(normalizedUrl).heartbeat(deviceId, token)
                                        BackendSettings(applicationContext).saveBaseUrl(normalizedUrl)
                                        runOnUiThread {
                                            backendUrl = normalizedUrl
                                            paired = true
                                            connectionStatus = "Connected"
                                            statusMessage = "Heartbeat acknowledged."
                                            busy = false
                                        }
                                    } catch (_: Exception) {
                                        runOnUiThread {
                                            connectionStatus = "Unavailable"
                                            statusMessage = "Heartbeat failed. Check the HTTPS URL and device pairing."
                                            busy = false
                                        }
                                    }
                                }
                            },
                            enabled = !busy && paired,
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text("Send heartbeat")
                        }
                        if (statusMessage.isNotBlank()) {
                            Spacer(Modifier.height(4.dp))
                            Text(statusMessage, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }

    override fun onDestroy() {
        networkExecutor.shutdown()
        super.onDestroy()
    }

    override fun onResume() {
        super.onResume()
        updateSmsPermissionStatus()
    }

    private fun updateSmsPermissionStatus() {
        smsPermissionGranted =
            ContextCompat.checkSelfPermission(
                applicationContext,
                Manifest.permission.RECEIVE_SMS,
            ) == PackageManager.PERMISSION_GRANTED
    }
}
