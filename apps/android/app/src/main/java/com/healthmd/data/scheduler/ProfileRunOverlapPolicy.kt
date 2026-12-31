package com.healthmd.data.scheduler

import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringSetPreferencesKey
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

/**
 * What a scheduled automation does when a new occurrence fires while an earlier occurrence of the
 * same automation is unfinished (iOS `ProfileRunOverlapPolicy`). Different automations never wait
 * on each other through this policy.
 */
enum class ProfileRunOverlapPolicy {
    /** Wait for the earlier occurrence to finish, then run whatever is still due. */
    QUEUE,

    /** Drop the new occurrence; the next due evaluation picks up any days it missed. */
    SKIP,
    ;

    companion object {
        val DEFAULT = QUEUE
    }
}

/**
 * Device-local overlap choices keyed by profile ID.
 *
 * Kept outside `ExportProfile` and [ScheduledProfileEntry] so Shared Setup and the persisted
 * profile and schedule formats stay unchanged. Only non-default choices are stored; one left
 * behind by a deleted profile is inert.
 */
@Singleton
class ProfileRunOverlapPolicyStore @Inject constructor(
    private val dataStore: DataStore<Preferences>,
) {
    /** Non-default choices; a profile missing from the map uses [ProfileRunOverlapPolicy.DEFAULT]. */
    val policies: Flow<Map<String, ProfileRunOverlapPolicy>> = dataStore.data.map { prefs ->
        prefs[SKIP_PROFILE_IDS].orEmpty().associateWith { ProfileRunOverlapPolicy.SKIP }
    }

    suspend fun policy(profileId: String): ProfileRunOverlapPolicy =
        policies.first()[profileId] ?: ProfileRunOverlapPolicy.DEFAULT

    suspend fun setPolicy(profileId: String, policy: ProfileRunOverlapPolicy) {
        dataStore.edit { prefs ->
            val current = prefs[SKIP_PROFILE_IDS].orEmpty()
            prefs[SKIP_PROFILE_IDS] = when (policy) {
                ProfileRunOverlapPolicy.QUEUE -> current - profileId
                ProfileRunOverlapPolicy.SKIP -> current + profileId
            }
        }
    }

    private companion object {
        val SKIP_PROFILE_IDS = stringSetPreferencesKey("profile_run_overlap_skip_profile_ids")
    }
}
