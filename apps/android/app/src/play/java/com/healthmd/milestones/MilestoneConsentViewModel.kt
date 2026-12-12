package com.healthmd.milestones

import androidx.lifecycle.ViewModel
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.StateFlow

/** The Welcome notice/prompt and the Settings switch for anonymous setup counts. */
@HiltViewModel
class MilestoneConsentViewModel @Inject constructor(
    private val milestones: PlayAppMilestones,
) : ViewModel() {
    /** Null until the state is loaded and the region rule is known (or could not be fetched). */
    val consent: StateFlow<MilestoneConsent?> = milestones.consent

    init {
        milestones.refresh()
    }

    fun allow() {
        milestones.allow()
    }

    fun decline() {
        milestones.decline()
    }

    fun setSharing(enabled: Boolean) {
        milestones.setSharing(enabled)
    }
}
