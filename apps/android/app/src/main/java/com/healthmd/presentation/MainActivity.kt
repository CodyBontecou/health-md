package com.healthmd.presentation

import com.healthmd.BuildConfig
import com.healthmd.presentation.paywall.StaticPurchasePreview
import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.healthmd.data.export.ExportAwakeCoordinator
import com.healthmd.data.scheduler.ExportScheduler
import com.healthmd.data.scheduler.ScheduledProfileScheduler
import com.healthmd.data.settings.ExportProfileCoordinator
import com.healthmd.distribution.DistributionRuntime
import com.healthmd.domain.repository.EntitlementRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.presentation.common.ProvideAppFolderName
import com.healthmd.presentation.common.ProvideHostNavigationBarInset
import com.healthmd.presentation.theme.HealthMdTheme
import com.healthmd.presentation.navigation.HealthMdNavigation
import com.healthmd.sharedsetup.SharedSetupCoordinator
import com.healthmd.sharedsetup.SharedSetupIntentExtractor
import com.healthmd.sharedsetup.SharedSetupIntentRestoreAction
import com.healthmd.testing.TestMode
import com.healthmd.testing.TestModeSeeder
import com.healthmd.widget.refresh.HealthWidgetLifecycleCoordinator
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import javax.inject.Inject

@AndroidEntryPoint
class MainActivity : ComponentActivity() {

    companion object {
        const val EXTRA_START_ROUTE = "com.healthmd.START_ROUTE"
        const val EXTRA_PROMPT_SCHEDULED_RECOVERY = "com.healthmd.PROMPT_SCHEDULED_RECOVERY"
        const val EXTRA_GOOGLE_DRIVE_OPERATION_ID = "com.healthmd.GOOGLE_DRIVE_OPERATION_ID"
        /** Wake id of a tapped clinic sync request notification. */
        const val EXTRA_CLINIC_SYNC_WAKE_ID = "com.healthmd.CLINIC_SYNC_WAKE_ID"
        /** A clinic notification (sent, failed, ended): open Clinic access. */
        const val EXTRA_OPEN_CLINIC_ACCESS = "com.healthmd.OPEN_CLINIC_ACCESS"
        /** A tapped weekly gap reminder: open the Archive with Export now over the gaps. */
        const val EXTRA_WEEKLY_GAP_BACKFILL = "com.healthmd.WEEKLY_GAP_BACKFILL"
        private const val STATE_HANDLED_MYSELF_CLAIM = "myselfClaim.handledIntent"
        private const val STATE_HANDLED_WEEKLY_GAP = "weeklyGap.handledIntent"
        private const val STATE_HANDLED_CLINIC_SYNC = "clinicSync.handledIntent"
        private const val STATE_HANDLED_EXTERNAL_INTENT = "sharedSetup.handledExternalIntent"
        private const val STATE_SHARED_SETUP_PROCESS_ID = "sharedSetup.processInstanceID"
        private const val STATE_EXTERNAL_DOCUMENT_BYTES = "sharedSetup.externalDocumentBytes"
        private const val STATE_EXTERNAL_IMPORT_FINISHED = "sharedSetup.externalImportFinished"
    }

    private var handledMyselfClaimIntent = false
    private var handledClinicSyncIntent = false
    private var myselfClaimRequestId by mutableStateOf(0L)
    private var startRoute by mutableStateOf<String?>(null)
    private var scheduledRecoveryPromptRequestId by mutableStateOf(0L)
    private var weeklyGapBackfillRequestId by mutableStateOf(0L)
    private var clinicJoinRequest by mutableStateOf<Pair<Long, String>?>(null)
    private var clinicSyncRequestId by mutableStateOf(0L)
    private var clinicAccessRequestId by mutableStateOf(0L)
    private var handledWeeklyGapIntent = false
    internal var googleDriveOperationId by mutableStateOf<String?>(null)
        private set
    private var handledExternalIntent = false

    @Inject
    lateinit var settingsRepository: SettingsRepository

    // Lazy: only a UI test launch (e2e build) resolves it here; production startup is unchanged.
    @Inject
    lateinit var entitlementRepository: dagger.Lazy<EntitlementRepository>

    @Inject
    lateinit var exportHistoryRepository: dagger.Lazy<com.healthmd.domain.repository.ExportHistoryRepository>

    @Inject
    lateinit var exportScheduler: ExportScheduler

    @Inject
    lateinit var exportProfileCoordinator: ExportProfileCoordinator

    @Inject
    lateinit var scheduledProfileScheduler: ScheduledProfileScheduler

    @Inject
    lateinit var widgetLifecycle: HealthWidgetLifecycleCoordinator

    @Inject
    lateinit var sharedSetupCoordinator: SharedSetupCoordinator

    @Inject
    lateinit var distributionRuntime: DistributionRuntime

    @Inject
    lateinit var clinicSyncDoorbell: com.healthmd.data.clinicsync.ClinicSyncDoorbellManager

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val plainQaLaunch = BuildConfig.TEST_MODE_AVAILABLE && runBlocking {
            TestMode.isPlainQaLaunch(
                intent.extras,
                onboardingCompleted = settingsRepository.hasCompletedOnboarding.first(),
                storedFolderUri = settingsRepository.exportFolderUri.first(),
            )
        }
        TestMode.configure(intent.extras, plainLaunchIsQa = plainQaLaunch)?.let { scenario ->
            // Seed before navigation resolves its start route; only the isolated e2e app gets here.
            runBlocking {
                TestModeSeeder.seed(
                    scenario,
                    settingsRepository,
                    entitlementRepository.get(),
                    exportHistoryRepository.get(),
                )
            }
            if (scenario.resetsChangelogMediaPreference) {
                com.healthmd.presentation.release.ChangelogMediaPreference.clear(this)
            }
        }
        StaticPurchasePreview.configure(
            intent.getBooleanExtra(StaticPurchasePreview.EXTRA, false) ||
                TestMode.scenario?.staticPurchasePrices == true,
            trialEligible = TestMode.scenario?.trialIneligible != true,
        )
        com.healthmd.presentation.settings.SubscriptionStatusPreview.configure(
            intent.getStringExtra(com.healthmd.presentation.settings.SubscriptionStatusPreview.EXTRA),
        )
        handledMyselfClaimIntent = savedInstanceState?.getBoolean(STATE_HANDLED_MYSELF_CLAIM) == true
        handledClinicSyncIntent = savedInstanceState?.getBoolean(STATE_HANDLED_CLINIC_SYNC) == true
        handledWeeklyGapIntent = savedInstanceState?.getBoolean(STATE_HANDLED_WEEKLY_GAP) == true
        val alreadyHandledExternalIntent =
            savedInstanceState?.getBoolean(STATE_HANDLED_EXTERNAL_INTENT) == true
        val restoredExternalBytes = savedInstanceState?.getByteArray(STATE_EXTERNAL_DOCUMENT_BYTES)
        val restoredImportFinished =
            savedInstanceState?.getBoolean(STATE_EXTERNAL_IMPORT_FINISHED) == true
        val sameProcess =
            savedInstanceState?.getString(STATE_SHARED_SETUP_PROCESS_ID) == sharedSetupCoordinator.processInstanceID
        handledExternalIntent = alreadyHandledExternalIntent
        when (
            SharedSetupIntentExtractor.restorationAction(
                wasHandled = alreadyHandledExternalIntent,
                wasFinished = restoredImportFinished,
                hasRestorableBytes = restoredExternalBytes != null,
                sameProcess = sameProcess,
            )
        ) {
            SharedSetupIntentRestoreAction.ACCEPT_SYSTEM_URI ->
                handleLaunchIntent(intent, acceptExternalDocument = true)
            SharedSetupIntentRestoreAction.RESTORE_BYTES -> {
                sharedSetupCoordinator.restoreExternalBytes(requireNotNull(restoredExternalBytes))
                handleLaunchIntent(intent, acceptExternalDocument = false)
            }
            SharedSetupIntentRestoreAction.SKIP -> {
                if (restoredImportFinished) sharedSetupCoordinator.finishExternalImport()
                handleLaunchIntent(intent, acceptExternalDocument = false)
            }
        }
        enableEdgeToEdge()
        // Editing authority (export-profile decision 1): bootstrap the Default profile,
        // apply the active profile onto live settings, and keep edits flushing back.
        exportProfileCoordinator.ensureStarted()
        observeActiveExports()
        setContent {
            HealthMdTheme {
                ProvideHostNavigationBarInset {
                    ProvideAppFolderName(settingsRepository.exportFolderUri) {
                        androidx.compose.foundation.layout.Box {
                        HealthMdNavigation(
                            settingsRepository = settingsRepository,
                            sharedSetupCoordinator = sharedSetupCoordinator,
                            initialRoute = startRoute,
                            myselfClaimRequestId = myselfClaimRequestId,
                            scheduledRecoveryPromptRequestId = scheduledRecoveryPromptRequestId,
                            weeklyGapBackfillRequestId = weeklyGapBackfillRequestId,
                            clinicJoinRequest = clinicJoinRequest,
                            clinicSyncRequestId = clinicSyncRequestId,
                            clinicAccessRequestId = clinicAccessRequestId,
                        )
                        if (BuildConfig.TEST_MODE_AVAILABLE) {
                            val probe by com.healthmd.testing.HealthSummaryProbe.line
                                .collectAsState()
                            probe?.let {
                                androidx.compose.material3.Text(
                                    it,
                                    modifier = Modifier.align(Alignment.TopStart)
                                        .background(androidx.compose.ui.graphics.Color.White)
                                        .padding(top = 48.dp),
                                    color = androidx.compose.ui.graphics.Color.Black,
                                )
                            }
                        }
                        }
                    }
                }
            }
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putBoolean(STATE_HANDLED_MYSELF_CLAIM, handledMyselfClaimIntent)
        outState.putBoolean(STATE_HANDLED_CLINIC_SYNC, handledClinicSyncIntent)
        outState.putBoolean(STATE_HANDLED_WEEKLY_GAP, handledWeeklyGapIntent)
        outState.putBoolean(STATE_HANDLED_EXTERNAL_INTENT, handledExternalIntent)
        if (handledExternalIntent) {
            outState.putString(STATE_SHARED_SETUP_PROCESS_ID, sharedSetupCoordinator.processInstanceID)
            outState.putBoolean(
                STATE_EXTERNAL_IMPORT_FINISHED,
                sharedSetupCoordinator.isExternalImportFinished(),
            )
            sharedSetupCoordinator.restorableExternalBytes()?.let {
                outState.putByteArray(STATE_EXTERNAL_DOCUMENT_BYTES, it)
            }
        }
        super.onSaveInstanceState(outState)
    }

    override fun onResume() {
        super.onResume()
        // A UI test launch must not arm alarms, refresh widgets, or reconcile distribution state.
        if (TestMode.isActive) return
        lifecycleScope.launch {
            runCatching { exportScheduler.reconcile() }
            runCatching { scheduledProfileScheduler.reconcile() }
            runCatching { widgetLifecycle.refreshFromForeground() }
            runCatching { distributionRuntime.reconcileForeground() }
        }
    }

    private fun observeActiveExports() {
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                ExportAwakeCoordinator.shared.isExportActive.collectLatest { isActive ->
                    if (isActive) {
                        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    } else {
                        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handledMyselfClaimIntent = false
        handledClinicSyncIntent = false
        handledWeeklyGapIntent = false
        handleLaunchIntent(intent, acceptExternalDocument = true)
    }

    private fun handleLaunchIntent(intent: Intent?, acceptExternalDocument: Boolean) {
        // A clinic sync tap runs once; Activity recreation restores the handled flag.
        intent?.getStringExtra(EXTRA_CLINIC_SYNC_WAKE_ID)?.takeIf { !handledClinicSyncIntent }?.let { wakeId ->
            handledClinicSyncIntent = true
            if (BuildConfig.CLINIC_ACCESS_ENABLED) clinicSyncRequestId = System.currentTimeMillis()
            lifecycleScope.launch { clinicSyncDoorbell.handleSyncRequestTap(wakeId) }
        }
        if (BuildConfig.CLINIC_ACCESS_ENABLED && intent?.getBooleanExtra(EXTRA_OPEN_CLINIC_ACCESS, false) == true) {
            intent.removeExtra(EXTRA_OPEN_CLINIC_ACCESS)
            clinicAccessRequestId = System.currentTimeMillis()
        }
        // Clinic invitation links only fill in the code and open the preview; nothing is redeemed here.
        if (BuildConfig.CLINIC_ACCESS_ENABLED && intent?.action == Intent.ACTION_VIEW) {
            com.healthmd.domain.billing.ClinicInvitationLinks.code(intent.dataString)?.let { code ->
                clinicJoinRequest = System.currentTimeMillis() to code
                // Keep the one-time code out of the retained intent once it is in navigation.
                intent.data = null
                return
            }
        }
        // A weekly gap reminder tap runs once; Activity recreation restores the handled flag.
        if (intent?.getBooleanExtra(EXTRA_WEEKLY_GAP_BACKFILL, false) == true && !handledWeeklyGapIntent) {
            handledWeeklyGapIntent = true
            weeklyGapBackfillRequestId = System.currentTimeMillis()
        }
        // Claim links must never enter Shared Setup's document importer. Reject noncanonical
        // variants here as well; presenting a disclosure never authorizes a proof upload.
        if (BuildConfig.TEST_MODE_AVAILABLE && intent?.data?.scheme == "healthmd-qa") {
            if (intent.data?.host == "health-summary") {
                // e2e build only: broadcast GET_HEALTH_SUMMARY to ourselves and show the result.
                com.healthmd.testing.HealthSummaryProbe.run(
                    this,
                    intent.data?.getQueryParameter("date"),
                    denied = intent.data?.getQueryParameter("permission") == "denied",
                    accessEnabled = intent.data?.getQueryParameter("access")?.let { it == "on" },
                )
                return
            }
            // e2e build only (declared in src/e2e/AndroidManifest.xml): seed the subscription preview.
            com.healthmd.presentation.settings.SubscriptionStatusPreview.configure(
                intent.data?.getQueryParameter("status"),
            )
            return
        }
        if (intent?.data?.scheme == "healthmd") {
            if (BuildConfig.MYSELF_CLAIM_ENABLED && !handledMyselfClaimIntent && com.healthmd.myselfclaim.MyselfClaimLinks.accepts(
                    intent.action, intent.dataString, BuildConfig.DISTRIBUTION_CHANNEL == "play",
                )) {
                handledMyselfClaimIntent = true
                myselfClaimRequestId++
            }
            return
        }
        if (acceptExternalDocument) {
            SharedSetupIntentExtractor.uri(intent)?.let { uri ->
                // Record ownership synchronously. The singleton coordinator keeps provider IO alive
                // across Activity recreation and SavedStateHandle restores Review or Success after
                // process death, so the retained system intent must not be applied twice.
                handledExternalIntent = true
                sharedSetupCoordinator.acceptExternalUriAsync(uri)
            }
        }
        startRoute = intent?.getStringExtra(EXTRA_START_ROUTE)
        intent?.getStringExtra(EXTRA_GOOGLE_DRIVE_OPERATION_ID)
            ?.takeIf { it.matches(Regex("[A-Za-z0-9._-]{1,128}")) }
            ?.let { googleDriveOperationId = it }
        if (intent?.getBooleanExtra(EXTRA_PROMPT_SCHEDULED_RECOVERY, false) == true) {
            scheduledRecoveryPromptRequestId = System.currentTimeMillis()
        }
    }

    internal fun consumeGoogleDriveOperationId(operationId: String) {
        if (googleDriveOperationId == operationId) googleDriveOperationId = null
    }
}
