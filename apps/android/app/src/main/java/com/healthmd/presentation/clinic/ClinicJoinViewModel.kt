package com.healthmd.presentation.clinic

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.healthmd.data.billing.ClinicInvitationPreview
import com.healthmd.data.billing.ClinicLicensingException
import com.healthmd.data.billing.ClinicSponsorshipManager
import com.healthmd.data.clinic.ClinicConnectionCoordinator
import com.healthmd.data.clinic.ClinicHealthPermissions
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.domain.billing.ClinicDataType
import com.healthmd.domain.billing.ClinicInvitationLinks
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** The join flow's screens (design: link_opening … link_pending, joined). */
sealed interface ClinicJoinState {
    data object Opening : ClinicJoinState
    data class Review(val preview: ClinicInvitationPreview, val joining: Boolean = false) : ClinicJoinState
    data class Permission(val clinicName: String, val types: List<ClinicDataType>) : ClinicJoinState
    /** [returnURL]: the verified policy's https link back to the clinic, if it has one. */
    data class Joined(val clinicName: String, val sendAt: String, val returnURL: String? = null) : ClinicJoinState
    data object Expired : ClinicJoinState
    data object Used : ClinicJoinState
    data object Offline : ClinicJoinState
    data class SetupIncomplete(val clinicName: String) : ClinicJoinState
    data object Pending : ClinicJoinState
}

/**
 * Link or typed code → preview → Agree → redeem → verify grant and policy → consent + managed
 * profile → Health Connect permission for only the policy's types → joined. Opening a link only
 * previews; "Not now" creates nothing.
 */
@HiltViewModel
class ClinicJoinViewModel @Inject constructor(
    savedState: SavedStateHandle,
    private val manager: ClinicSponsorshipManager,
    private val coordinator: ClinicConnectionCoordinator,
    private val healthConnect: HealthConnectManager,
) : ViewModel() {
    private val code: String? = savedState.get<String>("code")?.takeIf(ClinicInvitationLinks::isCode)
    private val mutableState = MutableStateFlow<ClinicJoinState>(ClinicJoinState.Opening)
    val state = mutableState.asStateFlow()

    init {
        if (manager.status.value.enrollmentPending) mutableState.value = ClinicJoinState.Pending else load()
    }

    fun load() {
        val code = code ?: run { mutableState.value = ClinicJoinState.Expired; return }
        mutableState.value = ClinicJoinState.Opening
        viewModelScope.launch {
            mutableState.value = try {
                val preview = manager.preview(code)
                if (preview.policy == null) ClinicJoinState.SetupIncomplete(preview.clinicName)
                else ClinicJoinState.Review(preview)
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                denial(error) ?: ClinicJoinState.Offline
            }
        }
    }

    /** Agree and continue: the only path that redeems. */
    fun agree() {
        val review = mutableState.value as? ClinicJoinState.Review ?: return
        if (review.joining) return
        mutableState.value = review.copy(joining = true)
        viewModelScope.launch {
            mutableState.value = try {
                manager.enroll(review.preview.code)
                afterRedeem()
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                denial(error) ?: if (manager.status.value.enrollmentPending) ClinicJoinState.Pending else ClinicJoinState.Offline
            }
        }
    }

    /** Almost connected → Try again: finishes the saved enrollment without a new invitation. */
    fun retryPending() {
        mutableState.value = ClinicJoinState.Opening
        viewModelScope.launch {
            mutableState.value = try {
                manager.resumeEnrollment()
                afterRedeem()
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                denial(error) ?: ClinicJoinState.Pending
            }
        }
    }

    private suspend fun afterRedeem(): ClinicJoinState {
        val status = manager.status.value
        val name = status.clinicName.orEmpty()
        val policy = status.policy
        if (!status.active) return if (status.enrollmentPending) ClinicJoinState.Pending else ClinicJoinState.Expired
        if (policy == null) return ClinicJoinState.SetupIncomplete(name)
        coordinator.agree()
        return ClinicJoinState.Permission(name, manager.status.value.effectiveTypes)
    }

    /** The permissions to ask for: only the policy's types (plus background read when offered). */
    fun requestedPermissions(): Set<String> {
        val types = (mutableState.value as? ClinicJoinState.Permission)?.types.orEmpty()
        return ClinicHealthPermissions.forTypes(types, healthConnect.isBackgroundReadFeatureAvailable())
    }

    /** Health Connect answered (or test mode skipped it): the connection is set up either way. */
    fun permissionsHandled() {
        val permission = mutableState.value as? ClinicJoinState.Permission ?: return
        val status = manager.status.value
        mutableState.value = ClinicJoinState.Joined(permission.clinicName, status.effectiveSendAt ?: "07:00",
            status.policy?.returnURL)
    }

    private fun denial(error: Exception): ClinicJoinState? = when ((error as? ClinicLicensingException)?.denial) {
        "invitation_used" -> ClinicJoinState.Used
        "invitation_unavailable", "sponsorship_inactive" -> ClinicJoinState.Expired
        else -> null
    }
}
