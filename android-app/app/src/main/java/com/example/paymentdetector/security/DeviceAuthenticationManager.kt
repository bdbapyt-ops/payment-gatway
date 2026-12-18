package com.example.paymentdetector.security

import android.content.Context

class DeviceAuthenticationManager(context: Context) {
    private val tokenStore = DeviceTokenStore(context)

    fun deviceId(): String? = tokenStore.deviceId()

    fun deviceToken(): String? = tokenStore.token()

    fun clear() = tokenStore.clear()
}
