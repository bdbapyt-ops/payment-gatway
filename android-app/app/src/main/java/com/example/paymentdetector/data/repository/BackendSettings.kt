package com.example.paymentdetector.data.repository

import android.content.Context

class BackendSettings(context: Context) {
    private val preferences =
        context.applicationContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)

    fun saveBaseUrl(value: String) {
        preferences.edit().putString(BASE_URL, value).apply()
    }

    fun baseUrl(): String? = preferences.getString(BASE_URL, null)

    private companion object {
        const val PREFERENCES = "backend_settings"
        const val BASE_URL = "backend_base_url"
    }
}
