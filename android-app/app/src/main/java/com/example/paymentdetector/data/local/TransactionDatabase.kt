package com.example.paymentdetector.data.local

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.migration.Migration
import androidx.room.Query
import androidx.room.Transaction
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.sqlite.db.SupportSQLiteDatabase

@Dao
abstract class TransactionDao {
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    abstract suspend fun insert(transaction: QueuedTransaction): Long

    @Query(
        "SELECT * FROM queued_transactions " +
            "WHERE deliveryStatus = 'PENDING' ORDER BY id ASC LIMIT 1",
    )
    abstract fun nextPending(): QueuedTransaction?

    @Query(
        "SELECT id FROM queued_transactions " +
            "WHERE deviceId = :deviceId AND provider = :provider " +
            "AND normalizedTrxId = :normalizedTrxId LIMIT 1",
    )
    abstract suspend fun findDuplicate(
        deviceId: String,
        provider: String,
        normalizedTrxId: String,
    ): Long?

    @Transaction
    open suspend fun enqueueIfNew(transaction: QueuedTransaction): Boolean {
        if (
            findDuplicate(
                transaction.deviceId,
                transaction.provider,
                transaction.normalizedTrxId,
            ) != null
        ) {
            return false
        }
        return insert(transaction) >= 0
    }

    @Query(
        "UPDATE queued_transactions SET deliveryStatus = 'DELIVERED', " +
            "deliveredAt = :deliveredAt WHERE id = :id",
    )
    abstract suspend fun markDelivered(id: Long, deliveredAt: Long)

    @Query(
        "UPDATE queued_transactions SET deliveryStatus = 'BLOCKED' WHERE id = :id",
    )
    abstract suspend fun markBlocked(id: Long)

    @Query("SELECT COUNT(*) FROM queued_transactions WHERE deliveryStatus = 'PENDING'")
    abstract suspend fun pendingCount(): Int

    @Query("SELECT COUNT(*) FROM queued_transactions WHERE deliveryStatus = 'BLOCKED'")
    abstract suspend fun blockedCount(): Int

    @Query("SELECT MAX(deliveredAt) FROM queued_transactions")
    abstract suspend fun lastSuccessfulSync(): Long?

    @Query("DELETE FROM queued_transactions WHERE deviceId != :deviceId")
    abstract suspend fun deleteForOtherDevices(deviceId: String): Int
}

@Database(entities = [QueuedTransaction::class], version = 2, exportSchema = false)
abstract class TransactionDatabase : RoomDatabase() {
    abstract fun transactionDao(): TransactionDao

    companion object {
        @Volatile
        private var instance: TransactionDatabase? = null

        private val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(database: SupportSQLiteDatabase) {
                database.execSQL(
                    "ALTER TABLE queued_transactions ADD COLUMN eventId TEXT NOT NULL DEFAULT ''",
                )
                database.execSQL(
                    "ALTER TABLE queued_transactions ADD COLUMN normalizedTrxId TEXT NOT NULL DEFAULT ''",
                )
                database.execSQL(
                    "ALTER TABLE queued_transactions ADD COLUMN deliveryStatus TEXT NOT NULL DEFAULT 'BLOCKED'",
                )
                database.execSQL(
                    "ALTER TABLE queued_transactions ADD COLUMN deliveredAt INTEGER",
                )
            }
        }

        fun get(context: Context): TransactionDatabase =
            instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    TransactionDatabase::class.java,
                    "candidate_queue.db",
                )
                    .addMigrations(MIGRATION_1_2)
                    .build().also { instance = it }
            }
    }
}
