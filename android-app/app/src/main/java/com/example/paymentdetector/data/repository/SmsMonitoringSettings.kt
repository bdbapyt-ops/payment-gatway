package com.example.paymentdetector.data.repository

import android.content.Context

class SmsMonitoringSettings(context: Context) {
    private val preferences =
        context.applicationContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

    fun hasConsented(): Boolean = preferences.getBoolean(CONSENTED, false)

    fun setConsent(enabled: Boolean) {
        check(preferences.edit().putBoolean(CONSENTED, enabled).commit()) {
            "Could not save SMS monitoring consent."
        }
    }

    private companion object {
        const val PREFERENCES = "sms_monitoring_settings"
        const val CONSENTED = "user_consented"
    }
}
