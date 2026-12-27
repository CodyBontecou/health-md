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
import com.healthmd.domain.billing.ClinicAlreadyConnectedException
import com.healthmd.domain.billing.ClinicDataType
import com.healthmd.domain.billing.ClinicPolicyChangedException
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
    /**
     * [changed]: the clinic's policy changed since the patient last saw it; this is the new one.
     * [redeemed]: the membership exists already; agreeing records consent to exactly this policy.
     */
    data class Review(
        val preview: ClinicInvitationPreview,
        val joining: Boolean = false,
        val changed: Boolean = false,
        val redeemed: Boolean = false,
    ) : ClinicJoinState
    /** Already a member of [clinicName]: one clinic at a time (fix spec S9). */
    data class LeaveFirst(val clinicName: String) : ClinicJoinState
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
    /** The preview the patient agreed to in this flow; a "Try again" compares against it (S5). */
    private var agreed: ClinicInvitationPreview? = null
    val state = mutableState.asStateFlow()

    init {
        if (manager.status.value.enrollmentPending) mutableState.value = ClinicJoinState.Pending else load()
    }

    private fun leaveFirst(): ClinicJoinState.LeaveFirst? = manager.status.value
        .takeIf { it.hasMembership }?.let { ClinicJoinState.LeaveFirst(it.clinicName.orEmpty()) }

    fun load() {
        // A member of one clinic cannot join another: nothing is previewed or redeemed (S9).
        leaveFirst()?.let { mutableState.value = it; return }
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
        agreed = review.preview
        mutableState.value = review.copy(joining = true)
        viewModelScope.launch {
            mutableState.value = try {
                if (review.redeemed) {
                    // The membership exists; consent binds the policy shown on this review (S5).
                    afterRedeem(review.preview)
                } else {
                    manager.enroll(review.preview.code, review.preview.policy)
                    afterRedeem(review.preview)
                }
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                changed(error, review.preview) ?: denial(error)
                    ?: if (manager.status.value.enrollmentPending) ClinicJoinState.Pending else ClinicJoinState.Offline
            }
        }
    }

    /**
     * The policy changed between the preview and agreeing (409 `policy_changed`, or the redeemed
     * policy differs): no consent was recorded; the review shows again with the new policy (S5).
     */
    private fun changed(error: Exception, previous: ClinicInvitationPreview): ClinicJoinState? = when {
        error is ClinicLicensingException && error.denial == "policy_changed" -> {
            val policy = manager.previewPolicy(error.policy)
            if (policy == null) ClinicJoinState.SetupIncomplete(previous.clinicName)
            else ClinicJoinState.Review(previous.copy(policy = policy), changed = true)
        }
        error is ClinicPolicyChangedException -> redeemedReview(previous)
        error is ClinicAlreadyConnectedException -> ClinicJoinState.LeaveFirst(error.clinicName.orEmpty())
        else -> null
    }

    /** The review of the policy that applies to the new membership. */
    private fun redeemedReview(previous: ClinicInvitationPreview?): ClinicJoinState {
        val status = manager.status.value
        val policy = status.policy ?: return ClinicJoinState.SetupIncomplete(status.clinicName.orEmpty())
        return ClinicJoinState.Review(ClinicInvitationPreview(previous?.code.orEmpty(), status.clinicName.orEmpty(),
            previous?.expiresAtMilliseconds ?: 0, policy, grantHost(status.endpoint)),
            changed = previous != null, redeemed = true)
    }

    private fun grantHost(endpoint: String?): String? =
        endpoint?.let { runCatching { java.net.URI(it).host?.lowercase() }.getOrNull() }

    /** Almost connected → Try again: finishes the saved enrollment without a new invitation. */
    fun retryPending() {
        mutableState.value = ClinicJoinState.Opening
        viewModelScope.launch {
            mutableState.value = try {
                manager.resumeEnrollment()
                // Compared with what the patient agreed to in this flow; after a restart that is
                // unknown, so the policy that applies is reviewed again before any consent.
                afterRedeem(agreed)
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                if (error is ClinicLicensingException && error.denial == "policy_changed") {
                    manager.previewPolicy(error.policy)?.let { policy ->
                        code?.let { c -> ClinicJoinState.Review(ClinicInvitationPreview(c, manager.status.value.clinicName.orEmpty(),
                            0, policy, null), changed = true) }
                    } ?: ClinicJoinState.Expired
                } else denial(error) ?: ClinicJoinState.Pending
            }
        }
    }

    /**
     * After redeem: consent is recorded only when the applied policy matches what the patient
     * reviewed ([reviewed]): data types, send time, patientMayChange, refreshRequests (the
     * content digest) and the endpoint host. Otherwise the review shows again (S5).
     */
    private suspend fun afterRedeem(reviewed: ClinicInvitationPreview?): ClinicJoinState {
        val status = manager.status.value
        val name = status.clinicName.orEmpty()
        val policy = status.policy
        if (!status.active) return if (status.enrollmentPending) ClinicJoinState.Pending else ClinicJoinState.Expired
        if (policy == null) return ClinicJoinState.SetupIncomplete(name)
        val seen = reviewed?.policy
        val host = grantHost(status.endpoint)
        if (seen == null || seen.digest != policy.digest ||
            (reviewed.endpointHost != null && reviewed.endpointHost != host)) return redeemedReview(reviewed)
        coordinator.agree(seen)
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
