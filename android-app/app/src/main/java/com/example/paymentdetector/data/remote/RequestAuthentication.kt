package com.example.paymentdetector.data.remote

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

object RequestAuthentication {
    fun signatureHex(deviceToken: String, timestamp: String, exactBody: ByteArray): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(deviceToken.toByteArray(Charsets.UTF_8), "HmacSHA256"))
        // Sign the precise UTF-8 bytes that are written to the request stream, without re-encoding JSON.
        mac.update(timestamp.toByteArray(Charsets.UTF_8))
        mac.update('.'.code.toByte())
        mac.update(exactBody)
        return mac.doFinal().joinToString("") { byte -> "%02x".format(byte.toInt() and 0xff) }
    }
}
