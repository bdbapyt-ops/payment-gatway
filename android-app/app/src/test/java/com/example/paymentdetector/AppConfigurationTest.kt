package com.example.paymentdetector

import org.junit.Assert.assertEquals
import org.junit.Test

class AppConfigurationTest {
    @Test
    fun applicationIdIsConfigured() {
        assertEquals("com.example.paymentdetector", BuildConfig.APPLICATION_ID)
    }
}
